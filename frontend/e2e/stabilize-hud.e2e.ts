/**
 * Flow — the **Stabilize chooser card** on a mech's token command menu (Mech System → Stabilize; the
 * card hosts `StabilizeControls`, `combatWindows/choosers.tsx`). `token-command-menu` Phase 4 retired
 * the sheet's inline chooser. Choosing **Stabilize** opens the card (two `BrutalistRadioGroup`
 * segmented switchers — a primary Cool/Patch pair and a secondary, both collected up front), and
 * **STABILIZE**
 * dispatches one `request_stabilize` whose **authoritative server outcome** this flow asserts on the
 * real persisted encounter state:
 *   - **Cool** → the mech's heat drops to 0 and its Exposed status is gone.
 *   - **Patch** → the mech's Repair Cap decrements and its HP is restored to full.
 *   - the **0-repairs** mech's Patch radio is **disabled** (the affordance mirror of the server's
 *     `checkStabilizeLegality` wall — the UI never re-enforces, it only annotates).
 *
 * Mirrors `ram-hud.e2e.ts` (a weaponless-mech combat flow): one page per assertion, the GM drives
 * each mech's command menu (`menuAction`, opened by clicking its token; no sheet window). Stabilize is deterministic (no dice) and self-targeted, so it needs no
 * weapon and no board target — raw `add_combatant` mechs exercise the surface directly. Every server read
 * is gated on a `waitFor` poll of the AUTHORITATIVE snapshot (`stack.world.resolveEncounter`), never a
 * bare read before the command applies.
 *
 * **One unit's turn at a time.** Stabilize is a Full action, and a GM browser action on a READY mech
 * opens that mech's turn (the room folds `activate_unit` in front of it, `token-command-menu` 2c). So
 * the Cool test leaves Cooler One mid-turn, and the Patch test's mech would then be refused ("out of
 * turn — it is cool's turn, not patch's") — RAW, not a defect. A `beforeEach` ends any open turn
 * server-side, so every test starts with nobody mid-turn and its own mech ready, whatever an earlier
 * test did.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, REPAIR_CAP_RESOURCE, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { commandMenu, gotoStage, loginAsGm, menuAction, menuCard } from "./steps";
import { shotDir } from "./artifacts";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";

const chrome = resolveChrome();
const ENCOUNTER = "stabilize-arena";

const COOL_MECH = "Cooler One";
const PATCH_MECH = "Patcher Two";
const DRY_MECH = "Bone-Dry Three";

/** A self-maintenance mech (GM-controlled): real heat track, seeded hot + below full HP, Exposed, with `repairs` in its Repair Cap. */
function mech({ id, name, x, y, repairs }: { id: string; name: string; x: number; y: number; repairs: number }): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 6, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc", coreActionIds: coreActionIdsFor("mech") },
    current: { hp: 12, heat: 5, structure: 4, stress: 4, resources: { [REPAIR_CAP_RESOURCE]: repairs } },
    statuses: [{ name: "Exposed", expiry: { kind: "until_removed" } }],
    pos: squareCell(x, y),
  };
}

/** A 12×12 square encounter: a Cool mech (4,4), a Patch mech (6,4), a 0-repairs mech (8,4). */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Stabilize Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  for (const c of [
    mech({ id: "cool", name: COOL_MECH, x: 4, y: 4, repairs: 2 }),
    mech({ id: "patch", name: PATCH_MECH, x: 6, y: 4, repairs: 2 }),
    mech({ id: "dry", name: DRY_MECH, x: 8, y: 4, repairs: 0 }),
  ]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

/** Poll the AUTHORITATIVE persisted encounter snapshot until `pred` holds (the server-confirmed read gate). */
async function waitForServer(stack: Stack, pred: (c: Record<string, Combatant>) => boolean, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  for (;;) {
    const combatants = stack.world.resolveEncounter(ENCOUNTER).state.combatants as Record<string, Combatant>;
    if (pred(combatants)) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitForServer timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("COMBAT.app Stabilize chooser card (mech-stabilize)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
    });
  });

  // End whatever turn an earlier test's first action opened (see the module doc), through the live
  // room the pages are connected to, so this test's mech is ready.
  beforeEach(async () => {
    const turn = (stack.world.resolveEncounter(ENCOUNTER).state as EncounterState).activation.turn;
    if (turn.phase !== "acting") return;
    stack.world.resolveEncounter(ENCOUNTER).handle("gm", { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: "gm", combatantId: turn.actor } });
    await waitFor(
      () => (stack.world.resolveEncounter(ENCOUNTER).state as EncounterState).activation.turn.phase !== "acting",
      `the previous test's open turn (${turn.actor}) to end before this test`,
    );
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Drive to the combat surface as the GM (no sheet window: the menu is the surface). */
  async function openBoard() {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    return { page };
  }

  /** Choose `unitId`'s Stabilize row → its chooser card, with the STABILIZE button mounted. */
  async function armStabilize(page: Page, unitId: string): Promise<Locator> {
    const menu = await menuAction(page, unitId, ["Mech System", "Stabilize"]);
    const card = menuCard(menu, "stabilize");
    await card.locator("[aria-label='fire stabilize']").waitFor({ timeout: 10000 });
    return card;
  }

  /** The chooser card left once STABILIZE sent (the handler clears the aim, which closes the card). */
  async function cardGone(page: Page, unitId: string): Promise<void> {
    await menuCard(commandMenu(page, unitId), "stabilize").waitFor({ state: "detached", timeout: 5000 });
  }

  test("Cool clears the mech's heat to 0 and removes Exposed (authoritative server outcome)", async () => {
    const { page } = await openBoard();
    const hud = await armStabilize(page, "cool");

    // Cool is the default primary; fire with no secondary.
    expect(await hud.locator("input[aria-label='cool']").isChecked()).toBe(true);
    const fire = hud.getByRole("button", { name: "fire stabilize" });
    expect(await fire.isDisabled()).toBe(false);
    await fire.click();
    await cardGone(page, "cool");

    // The persisted server state reflects Cool: heat 0 + Exposed gone.
    await waitForServer(stack, (c) => c["cool"]!.current.heat === 0 && !c["cool"]!.statuses.some((s) => s.name === "Exposed"));
    const m = stack.world.resolveEncounter(ENCOUNTER).state.combatants["cool"]!;
    expect(m.current.heat).toBe(0);
    expect(m.statuses.some((s) => s.name === "Exposed")).toBe(false);

    await page.close();
  }, 30000);

  test("Patch decrements the Repair Cap and restores HP to full (authoritative server outcome)", async () => {
    const { page } = await openBoard();
    const hud = await armStabilize(page, "patch");

    // Pick Patch (the mech has 2 repairs, so the radio is enabled), fire with no secondary.
    // The radio is sr-only behind the segment label, so select it by clicking the visible segment.
    const patch = hud.locator("input[aria-label='patch']");
    expect(await patch.isDisabled()).toBe(false);
    await hud.locator("label.brutalist-rgroup-opt", { hasText: "Patch" }).click();
    expect(await patch.isChecked()).toBe(true);
    await hud.getByRole("button", { name: "fire stabilize" }).click();
    await cardGone(page, "patch");

    // The persisted server state reflects Patch: HP 20 (full) + Repair Cap 2 → 1.
    await waitForServer(stack, (c) => c["patch"]!.current.hp === 20 && c["patch"]!.current.resources?.[REPAIR_CAP_RESOURCE] === 1);
    const m = stack.world.resolveEncounter(ENCOUNTER).state.combatants["patch"]!;
    expect(m.current.hp).toBe(20);
    expect(m.current.resources?.[REPAIR_CAP_RESOURCE]).toBe(1);

    await page.close();
  }, 30000);

  test("the Patch radio is disabled for a mech with 0 repairs (the affordance mirror of the server wall)", async () => {
    const { page } = await openBoard();
    const hud = await armStabilize(page, "dry");

    // Patch is disabled + annotated; Cool stays available, so the action is still takeable.
    const patch = hud.locator("input[aria-label='patch']");
    expect(await patch.isDisabled()).toBe(true);
    expect((await hud.innerText()).toLowerCase()).toContain("no repairs left");
    expect(await hud.locator("input[aria-label='cool']").isDisabled()).toBe(false);

    // Exercise the secondary switcher (pick Clear Burn) and capture the chooser — both segmented
    // switchers, the disabled Patch segment + warn caption.
    await hud.locator("label.brutalist-rgroup-opt", { hasText: "Clear Burn" }).click();
    expect(await hud.locator("input[aria-label='clear_burn']").isChecked()).toBe(true);
    await hud.screenshot({ path: join(shotDir(), "stabilize-chooser.png") });

    await page.close();
  }, 30000);
});
