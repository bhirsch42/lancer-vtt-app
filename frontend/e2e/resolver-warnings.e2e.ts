/**
 * Flow — an attack that produces an advisory resolver warning (`Resolved.warnings`) shows the
 * warning text in the COMMS.app result card, off the durable feed bridge.
 *
 * The carrier is Stay of Execution (`ms_stay_of_execution`, HORUS Lich LL3) damage-scope Immunity —
 * the same deterministic, no-area-geometry fixture the engine/wire unit tests
 * (`backend/src/encounterRoom.test.ts`) and the CLI proof (`cli/proofs/resolver-warnings.test.ts`) use.
 * Only the STATUS MARKER entry (`packs/core-rulebook/sidecar/overlay/stay-of-execution.json`) is
 * needed, and the flow applies the status directly in the seed (no
 * delivery-action activation required), so this is a genuine core-rulebook overlay entry injected
 * as a world-level fixture sidecar — never a hand-rolled mirror, never editing
 * `packs/core-rulebook` itself.
 *
 * A literal (non-`deployMech`) attacker mech with one frozen Main kinetic weapon, pre-activated,
 * faces an adjacent **NPC** target — deliberately not `kind: "mech"`, which sidesteps the unrelated
 * Brace reactive-defense round-trip — carrying the Stay of Execution status from the moment the
 * encounter is seeded. Combat resolves with scripted dice (a guaranteed hit, total 17 < 20 so never
 * a crit); never a real-dice hit/miss assertion (house rule).
 *
 * Arms the weapon from the attacker's command menu (Attack → Skirmish → the weapon's row: a literal
 * fixture freezes no mounts, so the weapon is its own row), fires it at the target, and asserts the COMMS.app result card (`.comms-line-resolution`)
 * renders the resolver's "IMMUNE" warning line (the attack card's `.ac-warnings` section, visible
 * without opening the card) —
 * proving the durable-feed persistence actually reaches a browser surface, not just the headless
 * round-trip proofs.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor, exportSidecar, parseOverlayEntry, scriptedDiceSource, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { firePanel, gotoStage, loginAsGm, menuAction, openCommandMenu, targetingBanner } from "./steps";

const chrome = resolveChrome();

const ENCOUNTER_ID = "resolver-warnings";
const MECH_NAME = "Bombardier";
const WEAPON_ID = "mw_rifle_e2e";
const STAY_OF_EXECUTION = "Stay of Execution";

/** Load the REAL Stay of Execution status-marker entry (the damage-scope Immunity), never a hand-rolled mirror. */
function loadStayOfExecution(): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay/stay-of-execution.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`Stay of Execution entry failed the schema gate: ${gated.error}`);
  return gated.data;
}

/** The world-level fixture sidecar carrying the real status entry (test-only injection, never a `packs/core-rulebook` edit). */
const SOE_SIDECAR_FILES = exportSidecar([loadStayOfExecution()], { id: "test-stay-of-execution-e2e", enriches: "core-rulebook" });

/** A literal (non-`deployMech`) mech with one frozen Main kinetic weapon. */
function attacker(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "mech",
    name: MECH_NAME,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, maxStructure: 4, maxStress: 4,
      allegiance: "pc",
      weapons: [{ id: WEAPON_ID, name: "Assault Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0 }],
      // A literal fixture (not `deployMech`) needs the frozen composite action list stamped
      // explicitly, or the command menu never lists Skirmish.
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/**
 * An adjacent NPC-kind target, deliberately NOT a mech (Brace's `target.kind === "mech"`
 * eligibility gate in `reactionRegistry.ts` sidesteps the unrelated reactive-defense round-trip),
 * already carrying the Stay of Execution status marker from the moment the encounter is seeded — no
 * in-flow "GM applies the status" step needed. Zero evasion so the scripted d20 always hits.
 */
function target(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "npc",
    name: "Target Drone",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [{ name: STAY_OF_EXECUTION, expiry: { kind: "turn", edge: "end", who: "target" } }],
    pos: squareCell(x, y),
  };
}

/** A 12×12 square encounter: the attacker at (4,4), the Stay-of-Execution-afflicted NPC target adjacent at (5,4), attacker pre-ACTIVATED (so the flow never needs an extra ACTIVATE TURN click). */
function seededEncounter(id: string, title: string): EncounterState {
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attacker("atk", 4, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target("tgt", 5, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

describe.skipIf(chrome === null)("COMMS.app resolver warnings render (resolver-warnings-wire-through Phase 2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      // First value = the to-hit d20 (attackBonus 2 + evasion 0 ⇒ total 17: a comfortable hit,
      // deliberately kept UNDER 20 to avoid a crit's extra damage-dice draw). Second value = the 1d6 damage die (never
      // actually applied — Stay of Execution's damage-scope Immunity suppresses the hp_delta
      // entirely, which is the whole point).
      diceFor: () => scriptedDiceSource([15, 3]),
      encounters: {
        [ENCOUNTER_ID]: { snapshot: { state: seededEncounter(ENCOUNTER_ID, "Resolver Warnings") } },
      },
      sidecars: [{ name: "test-stay-of-execution-e2e", files: SOE_SIDECAR_FILES }],
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("an attack against an IMMUNE target shows the resolver's warning line in the COMMS.app result card", async () => {
    const page = await stack.newPage();
    const CELL = 40;
    // Wide viewport: the command menu docks at the canvas's top-left and this flow clicks a mid-board
    // token while it shows.
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER_ID);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await page.waitForTimeout(150); // let the one-time board centring settle
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const cellCenter = (gx: number, gy: number) => ({ x: wrap.x + view.x + gx * CELL + CELL / 2, y: wrap.y + view.y + gy * CELL + CELL / 2 });

    // Already ACTIVATED by the seed, so the attacker's command menu shows unasked and reads YOUR TURN
    // — confirm before arming.
    const menu = await openCommandMenu(page, "atk");
    expect(((await menu.locator(".tcm-turn-line").textContent()) ?? "").trim()).toBe("YOUR TURN");

    // Arm the one frozen weapon: a literal fixture has no frozen mounts, so the weapon is its own
    // row on the Skirmish card and arms at once (targeting mode; the fire card lists it selected).
    await menuAction(page, "atk", ["Attack", "Skirmish", "Assault Rifle"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    await firePanel(page).locator(".tcm-row.is-weapon.is-selected").waitFor({ timeout: 8000 });

    // Fire at the IMMUNE target.
    const t = cellCenter(5, 4);
    await page.mouse.click(t.x, t.y);

    // The resolution completed — the result card lands in the COMMS.app feed.
    const feed = page.locator(".comms-feed");
    const card = feed.locator(".comms-line-resolution").first();
    await card.waitFor({ timeout: 15000 });

    // The warnings section renders below the attack card's glance, outside its toggle, carrying the
    // resolver's advisory text explaining why the hit dealt no damage — visible while the card is
    // still collapsed, which is how every viewer first sees it.
    const warningsSection = card.locator(".ac-warnings");
    await warningsSection.waitFor({ timeout: 10000 });
    expect(await card.locator(".ac-toggle").getAttribute("aria-expanded")).toBe("false");
    const warningsText = await warningsSection.innerText();
    expect(warningsText).toContain("IMMUNE");

    await page.close();
  }, 45000);
});
