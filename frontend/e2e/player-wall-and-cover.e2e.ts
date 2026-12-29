/**
 * Flow — **a player is blocked by a wall and gets cover from a crate.**
 * `packages/rules/src/encounter/wallOccupancyProjection.test.ts` is the headless half — it drives the
 * real `projectEncounterFor`/`spawnObject` and asserts the WIRE carries a wall's `objectProfile`
 * intact; THIS flow proves the *player's own client, in a real browser*, genuinely ACTS on that data
 * rather than merely receiving it.
 *
 * The trap it guards: a GM-placed wall/crate defaults to `allegiance: "npc"` + `disclosureOf` →
 * `"class"`, and a class-masked `base` that strips `objectProfile` breaks two things silently on
 * every player's wire —
 *
 *   - **Walls stop blocking movement locally** — `movement.ts` gates on
 *     `c.base.objectProfile?.blocksMovement !== true`, which falls through to `undefined !== true`
 *     and excludes the wall from occupancy, so the reachability overlay paths straight through it.
 *   - **No object grants cover** — `objectContributions()` filters on `contributesToTerrain`, which
 *     reads `objectProfile`; a stripped profile drops every object out of the cover/LoS query, so
 *     the player's own pre-shot cover advisory disagrees with what the server would actually roll.
 *
 * Both failure modes are silent — no crash, no type error, since `objectProfile` is optional — which
 * is why this needs a real-browser positive-witness proof and a green `bun run typecheck` is zero
 * evidence.
 *
 * **The board** (12×12, `resize_grid`): a player-owned Everest ("Recon One", one Assault Rifle, Range
 * 10, Speed 4) placed at the corner cell (0,0). Two `blocksMovement`-only walls at (1,0) and (0,1) —
 * together with the grid boundary on the other two sides — seal the mech into its own cell: verified
 * independently via the real `reachableCells` domain function against the SAME fixture below,
 * `reachableCells(...) === {"0,0"}` (a fully open board of the same size/speed reaches 25 cells, so
 * this is a large, unambiguous, hand-verifiable difference, not a one-cell edge case). A separate
 * `cover: "hard"`-only crate at (3,0) — no `blocksMovement`, so it can't be confused with the wall
 * proof — puts a `"hard"` cover advisory on cell (4,0) (RAW: hard cover only when the covered cell is
 * adjacent to the cover object) with (2,0)/(3,0) staying `"none"`, independently confirmed via the
 * real `armedCellSightlines` domain function against the same fixture. An unrelated concealed,
 * unplaced decoy NPC is seeded purely to keep `projectEncounterFor`'s per-combatant loop from being
 * skipped by its own no-concealment identity short-circuit — the same trap
 * `wallOccupancyProjection.test.ts` documents; without it a corruption drill against this fixture
 * would go green for the wrong reason.
 *
 * **Positive witnesses before every negative-shaped read** (the "hollow negative" trap `CLAUDE.md`
 * names): the move-range wash's presence (`getMoveRangeCount() > 0`) is confirmed before reading its
 * exact key set, and the attack overlay's presence (`getAttackOverlayCount() > 0`) is confirmed
 * before reading the cover advisory — so a blank/inert board can never read as "correctly walled
 * off" or "correctly covered."
 *
 * Two TEST-ONLY debug reads on `window.__combatBoardDebug` (`CombatStage.tsx`'s sanctioned extension
 * point) serve this flow: `getMoveRangeKeys()` (the movement wash's exact cell-key set —
 * `getMoveRangeCount()` alone can't tell "walled off" reach from "pathed through the wall" reach when
 * both happen to total the same count) and `getCoverAt(key)` (the live per-cell cover advisory
 * `pixiCombatBoard.ts` paints as a hatch, keyed the same way the wash is).
 *
 * On-canvas clicks are computed from the one-time centred view, exactly as `overlay-modes.e2e.ts` /
 * `brace-reaction.e2e.ts`. The Skirmish is armed from the mech's command menu (`menuAction`), and a
 * wide viewport keeps the corner token clear of the menu's docked top-left placement.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  attackReachCellList,
  emptyEncounter,
  gridExtent,
  reachableCells,
  squareCell,
  type Combatant,
  type EncounterState,
  type PilotData,
  type WeaponRange,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { spawnObject } from "@lancer-vtt/rules";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { armedCellSightlines } from "../src/lib/encounter/combatInspector";
import { firePanel, joinLiveCombat, loginAsPlayer, menuAction, targetingBanner } from "./steps";
import { seedRoster } from "./seed";

const chrome = resolveChrome();
const ENCOUNTER_ID = "wall-and-cover";
const MECH_ID = "player-mech";
const MECH_NAME = "Recon One";
const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle";
const CELL = 40;

/** A pilot OWNED BY THE PLAYER SLOT (matching `seedRoster()`'s picker pilot), flying an Everest with
 *  one frozen Assault Rifle — the same "Recon"/"Recon One" identity `player-end-turn-masked.e2e.ts`
 *  uses, so the pilot picker's "Select pilot Recon" button and this flow's deployed combatant agree. */
function playerPilot(): PilotData {
  return {
    id: "seed-pilot-1",
    callsign: "Recon",
    name: "Ada Vasquez",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "seed-mech-1",
        name: MECH_NAME,
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }] }],
      },
    ],
    owner: PLAYER_SLOT,
  };
}

/** A GM-placed movement wall through the real `spawnObject` adapter (`allegiance`/`disclosure` never
 *  overridden — the same genuine defaults `wallOccupancyProjection.test.ts` drives). `blocksMovement`
 *  ONLY, deliberately no `cover`/`blocksSight`, so this object can't be mistaken for the cover proof
 *  below — the two halves stay separably testable. */
function wallAt(id: string, x: number, y: number): Combatant {
  const spawned = unwrap(spawnObject({ combatantId: id, name: "Wall", size: 1, objectProfile: { blocksMovement: true } }));
  return { ...spawned, pos: squareCell(x, y) };
}

/** A GM-placed crate — `cover: "hard"` ONLY, deliberately no `blocksMovement`/`blocksSight`, so the
 *  cover proof can't be satisfied by accident via the movement wall's own occupancy. */
function crateAt(x: number, y: number): Combatant {
  const spawned = unwrap(spawnObject({ combatantId: "crate1", name: "Crate", size: 1, objectProfile: { cover: "hard" } }));
  return { ...spawned, pos: squareCell(x, y) };
}

/** An unrelated concealed, unplaced NPC — its only job is keeping `concealedIds.size > 0` so a
 *  corruption drill against `projectEncounterFor` can't be silently swallowed by its own
 *  no-concealment identity short-circuit (see the file header). `pos: null` keeps it off the board
 *  entirely; it never touches any assertion below. */
function concealedDecoy(): Combatant {
  return {
    id: "decoy1",
    kind: "npc",
    name: "Unrelated Concealed Scout",
    base: {
      maxHp: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2,
      weapons: [], allegiance: "npc",
    },
    current: { hp: 6 },
    statuses: [],
    concealed: true,
    pos: null,
    controllerSlotId: null,
  };
}

function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Wall And Cover", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployMech({ actorId: PLAYER_SLOT, pilot: playerPilot(), mechIdx: 0, compendium, combatantId: MECH_ID });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: MECH_ID, to: squareCell(0, 0) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: wallAt("wall0", 1, 0) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: wallAt("wall1", 0, 1) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: crateAt(3, 0) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: concealedDecoy() })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: PLAYER_SLOT, combatantId: MECH_ID })).state;
  return s;
}

describe.skipIf(chrome === null)("A player is blocked by a wall and gets cover from a crate (masking-display-only Phase 3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
    await stack.world.game.applyGameCommand(
      { type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENCOUNTER_ID } },
      "gm",
    );
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the player's own reachability overlay stops at the wall, and their cover advisory reads the crate", async () => {
    // Ground truth, independently derived from the SAME real domain functions the server itself
    // runs, against the server's OWN authoritative (never-masked) state — never re-derived from
    // whatever the browser happens to observe, so this can't be a tautology against the client's own
    // (possibly corrupted) computation.
    const serverState = stack.world.resolveEncounter(ENCOUNTER_ID).state;
    const serverMech = serverState.combatants[MECH_ID]!;
    const expectedReachable = Array.from(reachableCells(serverState, serverMech) ?? []).sort();
    // A large, unambiguous witness set (not a one-cell edge case): the two `blocksMovement` walls
    // plus the grid boundary seal the corner mech into its own cell.
    expect(expectedReachable).toEqual(["0,0"]);
    // The SAME weapon the browser leg arms below (the Skirmish mount's first fireable weapon). `weapon` is a
    // REQUIRED argument of `armedCellSightlines` and was simply missing here until 2026-09-01,
    // which is real drift that went unseen while this directory was outside the type gate.
    //
    // But be precise about what supplying it does and does not buy, because the obvious reading is
    // wrong: `armedCellSightlines` reads only `tg_arcing`/`tg_seeking` off the weapon, via
    // `losExemptionFor` (`combatInspector.ts:750`), and this flow's weapon is `mw_assault_rifle`,
    // whose lancer-data tags are `[tg_reliable]` alone. `losExemptionFor` is written with optional
    // chaining, so it returned `null` when the argument was absent and returns `null` now. **The
    // runtime delta of passing it is exactly zero, and the three cover assertions below cannot
    // distinguish the two cases.** (`range` was never affected — it is read off the same weapon on
    // the next line and always was.)
    //
    // So what the cover assertions actually prove is that the crate's `objectProfile` survives the
    // wire to the player's client — NOT that the tag exemptions work. A flow that proves the
    // exemption path needs a weapon carrying `tg_arcing` or `tg_seeking`; that is new coverage,
    // deliberately not added here, and is referred to `projects/proof-suite-audit.md`.
    const groundTruthWeapon = serverMech.base.weapons?.[0] ?? null;
    const range: WeaponRange[] = groundTruthWeapon?.range ?? [];
    const reachCells = attackReachCellList(serverState, serverMech, range);
    const groundTruthSightlines = armedCellSightlines({ state: serverState, attacker: serverMech, reachCells, weapon: groundTruthWeapon });
    const coverAt = (key: string) => groundTruthSightlines.find((sl) => sl.key === key)?.cover;
    // RAW: hard cover only when the covered cell is adjacent to the cover object — (4,0) sits
    // adjacent to the crate at (3,0); (2,0)/(3,0) (before/on the crate itself) read "none".
    expect(coverAt("4,0")).toBe("hard");
    expect(coverAt("2,0")).toBe("none");
    expect(coverAt("3,0")).toBe("none");

    const page = await stack.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    // Wide viewport: the command menu docks at the canvas's top-left; a wide stage keeps the corner
    // token clear of it (the same reason `overlay-modes.e2e.ts` uses 2400px).
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(page);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // The one-time board centring (CombatStage computes it once in this PLAY layout).
    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(serverState);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const cellCenter = (cell: { x: number; y: number }) => ({
      x: wrap.x + view.x + cell.x * CELL + CELL / 2,
      y: wrap.y + view.y + cell.y * CELL + CELL / 2,
    });
    const mechPx = cellCenter({ x: 0, y: 0 });

    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });

    // ── Wall proof: select the mech (a bare click, which also shows its command menu), read the
    // movement-range wash ────────────────────────────────────────────────────────────────────────
    await page.mouse.click(mechPx.x, mechPx.y);
    // Positive witness FIRST — the wash rendered SOMETHING — before trusting the exact key set.
    await page.waitForFunction(() => (window.__combatBoardDebug?.getMoveRangeCount() ?? 0) > 0, { timeout: 5000 });
    const moveRangeKeys = (await page.evaluate(() => window.__combatBoardDebug!.getMoveRangeKeys())).sort();
    // The direct browser twin of the server-side ground truth above: if the player's client received
    // a wire with the wall's `objectProfile` stripped, its LOCAL `reachableCells` computation over
    // that impoverished wire would path straight through the wall and this would come back much
    // larger than `["0,0"]`.
    expect(moveRangeKeys).toEqual(expectedReachable);

    // ── Cover proof: arm Skirmish from the command menu (the rifle's mount arms the rifle at once),
    // read the cover advisory ──────────────────────────────────────────────────────────────────────
    await menuAction(page, MECH_ID, ["Attack", "Skirmish", "mount:0"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    await firePanel(page).locator(".tcm-row.is-weapon.is-selected").waitFor({ timeout: 8000 });

    // Positive witness FIRST — the attack reach wash rendered SOMETHING — before trusting the
    // per-cell cover advisory it carries.
    await page.waitForFunction(() => (window.__combatBoardDebug?.getAttackOverlayCount() ?? 0) > 0, { timeout: 5000 });
    // If the crate's `objectProfile` never reached this wire, `contributesToTerrain` would drop it
    // out of `objectContributions()` entirely and this would silently read "none" — the cover
    // advisory disagreeing with the server's own roll.
    const coverAtWall = await page.evaluate(() => window.__combatBoardDebug!.getCoverAt("4,0"));
    const coverBeforeCrate = await page.evaluate(() => window.__combatBoardDebug!.getCoverAt("2,0"));
    expect(coverAtWall).toBe("hard");
    expect(coverBeforeCrate).toBe("none");

    expect(pageErrors).toEqual([]);
  }, 45000);
});
