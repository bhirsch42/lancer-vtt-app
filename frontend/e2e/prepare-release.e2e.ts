/**
 * Flow — the **PREPARED telegraph + release surface**. The engine + CLI tiers (arm/lockout/drop/
 * release) are proven below the browser (`cli/proofs/prepare-held-actions.test.ts` + `-release.test.ts`);
 * this flow proves the three things only a real browser can:
 *
 *   1. **The PREPARED badge telegraphs table-wide** — a held action is synced top-level
 *      `ActivationState`, so BOTH a GM client and an unrelated player client that open the SAME
 *      unit's inspector see the "PREPARED" badge + the freeform trigger text, with no ownership
 *      requirement — the same visible-stance rule that makes the mid-Barrage lock visible to
 *      everyone.
 *   2. **RELEASE NOW / DROP are owner-or-GM gated affordances** — the GM (who controls the
 *      preparer here) sees the controls; the unrelated player (who owns neither the preparer nor
 *      is GM) sees the badge but NOT the controls, mirroring the rest of the surface's
 *      owner-or-GM gate (`canControl`).
 *   3. **RELEASE NOW resolves the held action out of turn and clears the badge everywhere** —
 *      arming RELEASE NOW + clicking the target token on the board fires `buildReleaseIntent`
 *      (`releasedBy` set), the server resolves it through the ordinary attack ladder, the target
 *      takes damage, and the PREPARED panel disappears on BOTH clients (the synced clear).
 *
 * The encounter seeds a rifle-armed mech ("Prepper One", `deployMech`/Everest, owner "gm" so a
 * player client controls neither it) with a Skirmish hold ALREADY ARMED via a direct `prepare`
 * command — a deliberate shortcut past the in-panel composer, which `prepare-arm.e2e.ts` drives end
 * to end, so this flow's subject stays the release — against an NPC target ("Hostile Two",
 * deliberately NOT a mech, so the release resolves with no Brace prompt round-trip and this flow's
 * assertions stay simple; Brace's cross-actor prompt composition is proven end-to-end in
 * `brace-reaction.e2e.ts`). Determinism rides a scripted dice source (`diceFor`): the release draws
 * [15, 5] → a d20 15 (hit vs evasion 5, attackBonus 0) then a d6 5 kinetic (NPC armor 0, so the
 * full 5 lands).
 *
 * The GM page uses a WIDE viewport (2400px) so the fixed top-left mech sheet can't
 * occlude the target token it clicks. SKIPs cleanly on a browserless machine
 * (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { loginAsGm, loginAsPlayer, openCombat, openUnitSheet } from "./steps";

const chrome = resolveChrome();

const ENCOUNTER_ID = "prepare-release-arena";
const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle";
const CELL = 40;

const ATTACKER_NAME = "Prepper One";
const TARGET_NAME = "Hostile Two";
const TRIGGER_TEXT = "When Hostile Two attacks, retaliate with the rifle.";

/** A level-2 Everest pilot, owned by "gm" (so no player slot controls the preparer). */
function preparerPilot(): PilotData {
  return {
    id: "p-atk",
    callsign: "RAVEN",
    name: "Test Pilot",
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
        id: "m-atk",
        name: ATTACKER_NAME,
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }] }],
      },
    ],
    owner: "gm",
  };
}

/** A raw NPC combatant (deliberately not a mech, so its resolution never raises a Brace prompt). */
function hostileNpc(): Combatant {
  return {
    id: "foe",
    kind: "npc",
    name: TARGET_NAME,
    base: { maxHp: 10, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, saveTarget: 10, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 10 },
    statuses: [],
    pos: squareCell(5, 4),
  };
}

/**
 * A 12×12 square encounter: the rifle-armed preparer at (4,4), the NPC target at (5,4), the
 * preparer ACTIVATED and already holding a Skirmish (Rifle) — armed via a direct `prepare`
 * command, mirroring the CLI's own `prepare` verb. That seeding is a SHORTCUT, not a statement
 * about the browser: `prepare-arm.e2e.ts` arms the identical hold through the PREPARE row's
 * composer. Keeping it here leaves this flow's assertions about the release alone.
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Prepare Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const atk = deployMech({ actorId: "gm", pilot: preparerPilot(), mechIdx: 0, compendium, combatantId: "atk" });
  if (!atk.ok) throw new Error(atk.error);
  s = unwrap(applyEncounter(s, atk.value)).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: hostileNpc() })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  s = unwrap(
    applyEncounter(s, {
      type: "prepare",
      actorId: "gm",
      combatantId: "atk",
      held: { readiedActionId: "skirmish", weapon: "0:0", triggerText: TRIGGER_TEXT },
    }),
  ).state;
  return s;
}

/** A page bound to one client driving the one seeded encounter — the context the pixel helper threads. */
type Driver = { page: Page; stack: Stack };

/** The screen pixel of a combatant's token cell on a freshly-centred 12×12 board. */
async function tokenPixel(d: Driver, cell: [number, number]): Promise<{ x: number; y: number }> {
  const wrap = await d.page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(d.stack.world.resolveEncounter(ENCOUNTER_ID).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  return { x: wrap.x + view.x + cell[0] * CELL + CELL / 2, y: wrap.y + view.y + cell[1] * CELL + CELL / 2 };
}

/** Double-click the preparer's token to open its mech sheet, and return that panel. */
async function openPreparerPanel(d: Driver) {
  const atkPx = await tokenPixel(d, [4, 4]);
  const panel = await openUnitSheet(d.page, "atk", { at: atkPx });
  await panel.locator(".unit-sheet-control").first().waitFor({ timeout: 15000 });
  return panel;
}

describe.skipIf(chrome === null)("PREPARED telegraph + release surface (prepare-held-actions Phase 3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      // The release draws [d20=15, d6=5] → hit (15 ≥ evasion 5), 5 kinetic damage (NPC armor 0).
      diceFor: () => scriptedDiceSource([15, 5]),
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENCOUNTER_ID } }, "gm");
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("badge is visible table-wide (GM + an unrelated player); only the GM sees RELEASE/DROP; releasing resolves + clears the badge on both clients", async () => {
    const gm = await stack.newPage();
    const player = await stack.newPage();
    // WIDE: clicks the board AFTER opening the panel. The panel first opens in the free lane right of
    // the command menu (`windowLane.ts`, `decisions/0191`), about x 578-1258; at 3200 the centred
    // board starts right of it (at 2400 the foe at (5,4) sat under it).
    await gm.setViewportSize({ width: 3200, height: 1100 });
    await player.setViewportSize({ width: 1440, height: 900 });

    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, ENCOUNTER_ID);
    await loginAsPlayer(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, ENCOUNTER_ID);

    const gmDriver: Driver = { page: gm, stack };
    const playerDriver: Driver = { page: player, stack };

    // 1. Both clients open the preparer's inspector and see the PREPARED badge + trigger text —
    // the badge is synced state, visible to every client regardless of ownership.
    const gmPanel = await openPreparerPanel(gmDriver);
    const playerPanel = await openPreparerPanel(playerDriver);
    await gmPanel.locator(".unit-sheet-hold-badge", { hasText: "PREPARED" }).waitFor({ timeout: 15000 });
    await playerPanel.locator(".unit-sheet-hold-badge", { hasText: "PREPARED" }).waitFor({ timeout: 15000 });
    expect(await gmPanel.locator(".unit-sheet-hold-trigger").getAttribute("title")).toBe(TRIGGER_TEXT);
    expect(await playerPanel.locator(".unit-sheet-hold-trigger").getAttribute("title")).toBe(TRIGGER_TEXT);

    // 2. Owner-or-GM gate: the GM (who controls this "gm"-owned mech) sees RELEASE NOW / DROP; the
    // unrelated player (neither GM nor the controller) sees the badge but NOT the controls.
    await gmPanel.getByRole("button", { name: "RELEASE NOW" }).waitFor({ timeout: 5000 });
    await gmPanel.getByRole("button", { name: "DROP" }).waitFor({ timeout: 5000 });
    expect(await playerPanel.getByRole("button", { name: "RELEASE NOW" }).count()).toBe(0);
    expect(await playerPanel.getByRole("button", { name: "DROP" }).count()).toBe(0);

    const foeHp0 = stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["foe"]!.current.hp;

    // 3. RELEASE NOW arms the board-wide release aim (no in-panel chooser — the held record already
    // pins the readied verb + weapon); clicking the target token on the board fires the release.
    await gmPanel.getByRole("button", { name: "RELEASE NOW" }).click();
    await gmPanel.getByRole("button", { name: "PICK TARGET…" }).waitFor({ timeout: 5000 });
    const foePx = await tokenPixel(gmDriver, [5, 4]);
    await gm.mouse.click(foePx.x, foePx.y);

    // 4. The release resolves (server-authoritative outcome: 5 kinetic landed) and the PREPARED
    // panel disappears — on BOTH the GM's own client and the unrelated player's (the synced clear).
    await gmPanel.locator(".unit-sheet-hold").waitFor({ state: "detached", timeout: 15000 });
    await playerPanel.locator(".unit-sheet-hold").waitFor({ state: "detached", timeout: 15000 });

    const after = stack.world.resolveEncounter(ENCOUNTER_ID).state;
    expect(after.combatants["foe"]!.current.hp).toBe(foeHp0 - 5);
    expect(after.activation.heldActions["atk"]).toBeUndefined();

    await Promise.all([gm.close(), player.close()]);
  }, 60000);
});
