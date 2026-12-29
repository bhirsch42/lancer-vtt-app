/**
 * Flow — the **player-UI hard-disable of out-of-range targets**. The engine/server/CLI tiers
 * already reject an out-of-range attack; this proves the
 * COMBAT.app PLAY surface mirrors that gate as an affordance — an out-of-range target is
 * un-targetable, so the player never even sends the doomed shot, while an in-range one fires normally.
 *
 * It boots ONE stack seeding a single encounter in SETUP phase on a wide board:
 *   - `atk` at (2,2) — a real deployed Everest armed with an Assault Rifle (Range 10), the attacker.
 *   - `near` at (8,2) — a hand-built NPC-kind target, Chebyshev distance 6, INSIDE the rifle's reach.
 *   - `far`  at (14,2) — a hand-built NPC-kind target, distance 12, OUTSIDE the reach.
 *
 * The targets are `kind: "npc"`, not mechs (`main-e2e-standing-reds-2026-09` item 2, measured
 * 2026-09-03): `pre-activation-affordances` now folds a real `activate_unit` in front of the
 * shot that fires (the near click — the far click is withheld and never reaches the room at
 * all), and an ACTIVATED mech target would open a Brace round-trip, putting a reaction prompt in
 * a flow whose subject is range/LoS targeting, not reactions. Brace is offered only to
 * `kind: "mech"` targets (`BRACE_OFFER.eligible`), so an NPC-kind target sidesteps the round-trip
 * entirely and keeps the RANGE gate the only thing this flow measures. `outOfRangeTargetIds`
 * (`useTargetingWashes.ts`) is kind-agnostic — its Skirmish/Barrage branch walks every
 * `state.combatants` by reach/LoS/Hidden alone, confirmed by reading the source before this
 * change, not assumed. The one economy consequence worth naming: after the in-range shot the
 * attacker is mid-turn and Skirmish's own once-per-turn cap is now armed — irrelevant here since
 * exactly one shot ever fires in this flow.
 *
 * Driven as the GM (whose surface defaults to PLAY, `editPlayMode = "play"`), because the hard-disable
 * is **mode-gated** (`viewMode === "play"`), not role-gated — GM-in-PLAY runs the identical code path
 * the PLAY-locked player surface uses. It arms the attacker's Skirmish from its command menu (Attack →
 * Skirmish → the rifle's mount, which arms the rifle at once: targeting mode), then:
 *   - clicks the OUT-OF-RANGE `far` token → the press is swallowed (the attacker stays selected) and NEVER fires (the
 *     authoritative resolution log gains NO entry, far's HP is untouched) — the wall;
 *   - clicks the IN-RANGE `near` token → the shot IS sent and resolved (the resolution log gains
 *     exactly one entry) — the affordance still works for a reachable target.
 *
 * The observable is the SERVER's tier-tagged retained log (`resolveEncounter(id).retainedLog()`),
 * deterministic regardless of the (random) to-hit roll: a resolved attack always records a `to_hit`
 * step (hit OR miss), so a sent shot logs a `resolution` entry and a blocked one logs nothing — no
 * scripted dice needed. A screenshot of the armed board is captured for a human eyeball on the
 * cosmetic dim (the dimmed out-of-range silhouette is not asserted in code — konva node opacity isn't
 * DOM-readable; the behavior is what's guarded).
 *
 * On-canvas clicks are computed from the one-time centred view; the menu is opened by clicking the
 * attacker's token (`menuAction`) before anything is armed. SKIPs cleanly on a
 * browserless machine.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { firePanel, gotoStage, loginAsGm, menuAction, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENC = "range";
const SHOT = `${shotDir()}/range-enforcement-hard-disable.png`;

const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle"; // Assault Rifle — Range 10.
const ATK_NAME = "Gunner";

const CELL = 40;
/** Anchors on the seeded board: attacker, an in-range target (dist 6), an out-of-range target (dist 12). */
const ATK = { x: 2, y: 2 };
const NEAR = { x: 8, y: 2 };
const FAR = { x: 14, y: 2 };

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
 * target keeps this flow's subject the RANGE gate rather than a reaction round-trip. Mirrors
 * `save-attribution.e2e.ts`'s `target()`. Evasion is irrelevant here — the observable is a
 * `resolution` log entry, hit or miss, never the roll's outcome.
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

/** A 18×6 square encounter, in SETUP phase (no activation), with the attacker + the two targets placed. */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, "Range", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 18, height: 6 })).state;
  s = deployAttacker(s, compendium, { id: "atk", name: ATK_NAME, pos: ATK });
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcTarget({ id: "near", name: "Near", x: NEAR.x, y: NEAR.y }) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcTarget({ id: "far", name: "Far", x: FAR.x, y: FAR.y }) })).state;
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

describe.skipIf(chrome === null)("COMBAT.app PLAY hard-disables out-of-range targets (range-enforcement Phase 4)", () => {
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

  test("an out-of-range target can't be fired at; an in-range one can", async () => {
    const page = await stack.newPage();
    // A WIDE viewport on purpose: the command menu docks at the canvas's top-left (~280x500px), so a
    // wide stage centres the board entirely to its RIGHT, leaving every token clear for an
    // unobstructed canvas click.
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

    // The reach wash must actually RENDER onto the Pixi board now that the aim is armed — the
    // regression guard for the attack-range overlay itself. A non-empty reach wash adds ≥1 child to
    // the attack overlay container; read it off the non-visual `__combatBoardDebug` hook.
    await page.waitForFunction(() => (window.__combatBoardDebug?.getAttackOverlayCount() ?? 0) > 0, { timeout: 5000 });
    expect(await page.evaluate(() => window.__combatBoardDebug!.getAttackOverlayCount())).toBeGreaterThan(0);

    // The aim is now armed; the reach wash + out-of-range dim are live. Screenshot the armed board for a
    // human eyeball on the cosmetic dim — the in-range Near token reads bright, the out-of-range Far
    // token is faded (Pixi container alpha isn't DOM-readable, so the behavior below is what's guarded).
    await page.screenshot({ path: SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[range-enforcement] armed board (out-of-range dim) screenshot → ${SHOT}`);

    // Baseline: nothing resolved yet.
    expect(resolutionCount(stack)).toBe(0);
    const farHpBefore = hpOf(stack, "far");

    // Click the OUT-OF-RANGE target. The press is swallowed (`handleSelect` keeps the attacker
    // selected, so its menu and aim stay) and the shot is withheld — the authoritative resolution
    // log stays empty, far's HP is untouched.
    const far = px(FAR);
    await page.mouse.click(far.x, far.y);
    await page.waitForTimeout(700); // give any (erroneous) intent time to round-trip + resolve
    expect(resolutionCount(stack)).toBe(0);
    expect(hpOf(stack, "far")).toBe(farHpBefore);
    // The withheld click left the aim armed (targeting mode still on).
    expect(await targetingBanner(page).count()).toBe(1);

    // The aim is still armed (the out-of-range click was swallowed, not a fire). Click the
    // IN-RANGE target → the shot IS sent and resolved (exactly one resolution entry appears). That this
    // click — computed identically to the far one — DOES fire proves the far click landed on its token
    // and was withheld by the gate, not merely missed.
    const near = px(NEAR);
    await page.mouse.click(near.x, near.y);
    expect(await waitForResolutions(stack, 1)).toBe(1);

    await page.close();
  }, 45000);
});
