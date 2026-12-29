/**
 * Flow — the **player-UI hard-disable of LoS-blocked targets**. `range-enforcement.e2e.ts` proves the
 * out-of-range twin; this proves COMBAT.app's PLAY surface mirrors the server's LoS wall
 * (`checkAttackLoS`) the SAME way — a target with no line of sight joins the existing
 * `outOfRangeTargetIds` dim/un-targetable set, so the player never even sends the doomed shot.
 *
 * It boots ONE stack seeding a single encounter in SETUP phase on a wide board:
 *   - `atk` at (2,2) — a real deployed Everest armed with an Assault Rifle (Range 10), the attacker.
 *   - `walled` at (8,2) — a hand-built NPC-kind target, Chebyshev distance 6, INSIDE the rifle's
 *     reach, but a `blocksSight` terrain wall at (5,2) sits on the straight line between them — in
 *     range, but LoS-blocked.
 *
 * The target is `kind: "npc"`, not a mech (`main-e2e-standing-reds-2026-09` item 2, measured
 * 2026-09-03): `pre-activation-affordances` now folds a real `activate_unit` in front of the
 * shot that fires (the second, post-wall-clear click — the first click is withheld and never
 * reaches the room at all), and an ACTIVATED mech target would open a Brace round-trip, putting a
 * reaction prompt in a flow whose subject is LoS targeting, not reactions. Brace is offered only
 * to `kind: "mech"` targets (`BRACE_OFFER.eligible`), so an NPC-kind target sidesteps the
 * round-trip entirely — `outOfRangeTargetIds` (`useTargetingWashes.ts`) is kind-agnostic (its
 * Skirmish/Barrage branch walks every `state.combatants` by reach/LoS/Hidden alone; confirmed by
 * reading the source, not assumed — see `range-enforcement.e2e.ts`'s twin note). The one economy
 * consequence worth naming: after the shot lands the attacker is mid-turn and Skirmish's own
 * once-per-turn cap is now armed — irrelevant here since exactly one shot ever fires.
 *
 * Driven as the GM (whose surface defaults to PLAY), exactly like `range-enforcement.e2e.ts` — the
 * hard-disable is mode-gated (`viewMode === "play"`), not role-gated.
 *
 *   1. Arm the attacker's Skirmish from its command menu (Attack → Skirmish → the rifle's mount, which
 *      arms the rifle at once: targeting mode). Click the WALLED token → the press is swallowed (`handleSelect` keeps the attacker selected) and NEVER
 *      fires (no resolution log entry, `walled`'s HP untouched) — the wall.
 *   2. Clear the wall MID-TEST via a direct `set_terrain` command against the SAME live encounter room
 *      the open page's ws is subscribed to (no navigation/reload), and wait for the server's
 *      authoritative terrain to reflect it.
 *   3. Click the now-LoS-clear `walled` token again → the shot IS sent and resolved (exactly one new
 *      resolution log entry) — the affordance still works once the wall is gone.
 *
 * The observable is the SERVER's tier-tagged retained log (`resolveEncounter(id).retainedLog()`),
 * deterministic regardless of the (random) to-hit roll: a resolved attack always records a `to_hit`
 * step (hit OR miss), so a sent shot logs a `resolution` entry and a blocked one logs nothing — no
 * scripted dice needed. A screenshot of the armed, walled board is captured for a human eyeball on the
 * cosmetic dim (Pixi container alpha isn't DOM-readable, so the behavior below is what's guarded).
 *
 * On-canvas pixi clicks are computed from the one-time centred view; the menu is opened by clicking
 * the attacker's token (`menuAction`) before anything is armed. SKIPs cleanly on a
 * browserless machine.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { propertiesAtKey, customTerrainCell, applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { squareSpace } from "@lancer-vtt/space";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { firePanel, gotoStage, loginAsGm, menuAction, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENC = "los-attack";
const SHOT = `${shotDir()}/los-attack-hard-disable.png`;

const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle"; // Assault Rifle — Range 10, no Seeking/Arcing tag.
const ATK_NAME = "Gunner";

const CELL = 40;
/** Anchors on the seeded board: attacker, in-range-but-LoS-blocked target, the wall cell between them. */
const ATK = { x: 2, y: 2 };
const WALLED = { x: 8, y: 2 };
const WALL = { x: 5, y: 2 };
const WALL_KEY = squareSpace.key(squareCell(WALL.x, WALL.y));

/** A level-2 Everest pilot; `mounts` decides whether the deployed mech freezes a weapon. */
function everestPilot(id: string, mechName: string, mounts: { type: string; slots: { weaponId: string }[] }[]): PilotData {
  return {
    id,
    callsign: id.toUpperCase(),
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts }] }],
    owner: "gm",
  };
}

/** Deploy the real armed Everest attacker into the encounter at `pos` (place_token: setup placement). */
function deployAttacker(s: EncounterState, compendium: ReturnType<typeof loadCoreCompendium>, args: { id: string; name: string; pos: { x: number; y: number } }): EncounterState {
  const mounts = [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }];
  const d = deployMech({ actorId: "gm", pilot: everestPilot(args.id, args.name, mounts), mechIdx: 0, compendium, combatantId: args.id });
  if (!d.ok) throw new Error(d.error);
  let next = unwrap(applyEncounter(s, d.value)).state;
  next = unwrap(applyEncounter(next, { type: "place_token", actorId: "gm", combatantId: args.id, to: { grid: "square", x: args.pos.x, y: args.pos.y } })).state;
  return next;
}

/**
 * A hand-built NPC-kind, weaponless target — Brace is offered only to `kind: "mech"` targets
 * (`BRACE_OFFER.eligible`, `packages/rules/src/encounter/reactionRegistry.ts`), so an NPC-kind
 * target keeps this flow's subject the LoS gate rather than a reaction round-trip. Mirrors
 * `save-attribution.e2e.ts`'s `target()` (and `range-enforcement.e2e.ts`'s twin). Evasion is
 * irrelevant here — the observable is a `resolution` log entry, hit or miss, never the roll.
 */
function npcTarget(args: { id: string; name: string; x: number; y: number }): Combatant {
  const { id, name, x, y } = args;
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: 10, maxHeat: 0, armor: 0, evasion: 5, edef: 5, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, maxStructure: 1, maxStress: 1, weapons: [], allegiance: "npc" },
    current: { hp: 10, heat: 0, structure: 1, stress: 1 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/**
 * A 18×6 square encounter, in SETUP phase (no activation), with the attacker + the walled target
 * placed, and a `blocksSight` wall cell sitting on the line between them.
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, "LoS Attack", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 18, height: 6 })).state;
  s = deployAttacker(s, compendium, { id: "atk", name: ATK_NAME, pos: ATK });
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcTarget({ id: "walled", name: "Walled", x: WALLED.x, y: WALLED.y }) })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(WALL.x, WALL.y), terrain: customTerrainCell({ blocksSight: true }) })).state;
  return s;
}

const resolutionCount = (stack: Stack): number =>
  stack.world.resolveEncounter(ENC).retainedLog().filter((e) => e.tier === "resolution").length;

const hpOf = (stack: Stack, id: string): number => stack.world.resolveEncounter(ENC).state.combatants[id]!.current.hp;

async function waitForResolutions(stack: Stack, want: number, timeoutMs = 5000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let n = resolutionCount(stack);
  while (n < want && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    n = resolutionCount(stack);
  }
  return n;
}

/** Poll a synchronous predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("COMBAT.app PLAY hard-disables LoS-blocked targets (los-attack-hard-enforcement Phase 3, decisions/0103)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("a LoS-blocked target can't be fired at; clearing the wall lets the same click land", async () => {
    const page = await stack.newPage();
    // A WIDE viewport on purpose: the command menu docks at the canvas's top-left (~280x500px), so
    // the centred board must clear it or the target click lands on the menu.
    await page.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENC);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // The one-time board centring (CombatStage computes it once in this PLAY layout).
    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENC).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const px = (a: { x: number; y: number }) => ({ x: wrap.x + view.x + a.x * CELL + CELL / 2, y: wrap.y + view.y + a.y * CELL + CELL / 2 });

    // Arm the attacker's Skirmish from its command menu (sets the board-wide aim): the rifle's mount
    // arms the rifle at once, and the menu's fire card lists it selected.
    await menuAction(page, "atk", ["Attack", "Skirmish", "mount:0"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const panel = firePanel(page);
    await panel.waitFor({ timeout: 8000 });
    await panel.locator(".tcm-row.is-weapon.is-selected").waitFor({ timeout: 5000 });

    // The reach wash must actually render onto the Pixi board now that the aim is armed.
    await page.waitForFunction(() => (window.__combatBoardDebug?.getAttackOverlayCount() ?? 0) > 0, { timeout: 5000 });
    expect(await page.evaluate(() => window.__combatBoardDebug!.getAttackOverlayCount())).toBeGreaterThan(0);

    // The aim is now armed; the reach wash + LoS-blocked dim are live. Screenshot the armed, walled
    // board for a human eyeball on the cosmetic dim — the walled token reads faded even though it's
    // WITHIN the rifle's reach (Pixi container alpha isn't DOM-readable, so the behavior below is
    // what's guarded).
    await page.screenshot({ path: SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[los-attack] armed, walled board screenshot → ${SHOT}`);

    // Baseline: nothing resolved yet.
    expect(resolutionCount(stack)).toBe(0);
    const walledHpBefore = hpOf(stack, "walled");

    // Click the LoS-BLOCKED target — in range, but the wall sits on the line. The press is
    // swallowed (the selection stays on the attacker, so its menu and aim stay) and the shot is withheld — the resolution log stays empty, HP
    // untouched.
    const walled = px(WALLED);
    await page.mouse.click(walled.x, walled.y);
    await page.waitForTimeout(700); // give any (erroneous) intent time to round-trip + resolve
    expect(resolutionCount(stack)).toBe(0);
    expect(hpOf(stack, "walled")).toBe(walledHpBefore);
    // The withheld click left the aim armed (targeting mode still on).
    expect(await targetingBanner(page).count()).toBe(1);

    // Clear the wall MID-TEST — a direct `set_terrain` command against the SAME live encounter room
    // the open page's ws is subscribed to, so the broadcast lands on THIS page with no
    // navigation/reload.
    stack.world.resolveEncounter(ENC).handle("gm", {
      type: "encounter_command", seq: 1,
      command: { type: "set_terrain", actorId: "gm", cell: squareCell(WALL.x, WALL.y), terrain: { tile: "open-ground" } },
    });
    await waitFor(() => propertiesAtKey(stack.world.resolveEncounter(ENC).state.terrain, WALL_KEY)?.blocksSight !== true);
    // The server-side check above is synchronous (same process) — give the BROWSER's own ws client
    // time to receive the broadcast, apply it, and re-render (recomputing `outOfRangeTargetIds`)
    // before the next click.
    await page.waitForTimeout(500);

    // The aim is still armed (the blocked click was swallowed, not a fire). Click the SAME
    // token — now LoS-clear — and the shot IS sent and resolved (exactly one resolution entry appears).
    // That this click, computed identically to the first one, DOES fire proves the first click landed
    // on the token and was withheld by the LoS gate, not merely missed.
    await page.mouse.click(walled.x, walled.y);
    expect(await waitForResolutions(stack, 1)).toBe(1);

    await page.close();
  }, 45000);
});
