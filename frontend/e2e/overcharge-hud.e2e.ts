/**
 * Flow — the **one-click Overcharge action** and its UI gating. With a mech ON ITS TURN, clicking the
 * **Overcharge** row on its token command menu (Mech System → Overcharge, a direct row) dispatches
 * one `request_overcharge` intent, and this
 * flow asserts the **authoritative server outcome** on the real persisted encounter state:
 *   - the mech **takes heat** at its current escalation step (step 1 = a flat **+1**, deterministic —
 *     no dice at the first use, so this never asserts a die face);
 *   - the escalation **counter advances** (`overcharge_count` 0 → 1, read off server state);
 *   - the reactor push **grants +1 Quick action** to the turn budget AND records the once-per-turn
 *     `actionUses.overcharge` ledger entry (the +1 free action, RAW Core p.78);
 *   - the **result card** (bridged into the shared COMMS.app feed off the resolution rider) shows the
 *     heat taken + the escalation step that advanced.
 *
 * It also covers the RAW-correct **gating**: Overcharge is one of RAW's four "special" action types
 * (rulebook p.61/p.73), NOT a Quick-action spend — it GRANTS a Quick action instead. So the row must
 * stay live even at **0 remaining Quick actions**, and must only gray out once its OWN once-per-turn
 * ledger entry (`actionUses.overcharge`) is spent, never off the shared Quick-action budget. The
 * budget is drained here via a real Boost + a real Ram against an adjacent target — TWO DIFFERENT
 * actions, because each RAW action is capped at one use per turn, so a second Boost would be
 * rejected. Both conditions are driven within ONE continuous turn: a mech can't legally re-enter
 * "acting" once its turn ends (`packages/domain/src/encounter/reducer.ts`'s `endTurn`), so no
 * `end_turn`/re-activate round-trip is available.
 *
 * Overcharge is **mech-only** (`checkOverchargeLegality` gates on `kind`), so the NPC control panel
 * never renders this row; this flow drives the mech's command menu, where it is live.
 *
 * Mirrors `stabilize-hud.e2e.ts` (a self-targeted mech maintenance action): one page, the GM drives
 * the mech's command menu (opened by clicking its token, `menuAction`; no sheet window). Unlike
 * Stabilize, Overcharge has NO chooser card (self-only, no player choices) — it is a single click. Every server read is gated on a
 * `waitFor` poll of the AUTHORITATIVE snapshot (`stack.world.resolveEncounter`), never a bare read or a
 * fixed sleep. The engine rolls REAL dice for Overcharge's heat at steps 2–4, so this flow uses ONLY
 * the first use (a deterministic flat +1) and asserts the EFFECT (heat up, action granted, counter
 * advanced), never a die face.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, OVERCHARGE_COUNT_RESOURCE, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { commandMenu, gotoStage, loginAsGm, menuAction, menuRow, openCommandMenu, openResultCard, targetingBanner } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER = "overcharge-arena";

const MECH = "Reactor One";
const MECH_ID = "reactor";
const TARGET_ID = "target"; // an adjacent Ram target — see `seededEncounter`'s doc comment for why it's here.

/** A fresh GM-controlled mech (PC side): real heat track at 0, no escalation counter yet (⇒ step 1 = +1). */
function mech({ id, name, x, y }: { id: string; name: string; x: number; y: number }): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 6, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc", coreActionIds: coreActionIdsFor("mech") },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, resources: {} },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/**
 * A 12×12 square encounter: `MECH` at (4, 4), plus a weaponless **adjacent target** at (5, 4) purely so
 * this flow can drain `MECH`'s Quick-action budget to 0 via TWO *different* live actions (Boost, then
 * Ram). Each RAW action is capped at one use per turn, so a second Boost would be rejected as an
 * illegal second use. PC side (mech ⇒ pc), so `MECH` self-activates at a fresh round; the target never
 * activates or acts within this flow.
 */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Overcharge Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech({ id: MECH_ID, name: MECH, x: 4, y: 4 }) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech({ id: TARGET_ID, name: "Target Two", x: 5, y: 4 }) })).state;
  return s;
}

/** Poll the AUTHORITATIVE persisted encounter snapshot until `pred` holds (the server-confirmed read gate). */
async function waitForServer(stack: Stack, pred: (s: EncounterState) => boolean, timeoutMs = 8000): Promise<EncounterState> {
  const start = Date.now();
  for (;;) {
    const s = stack.world.resolveEncounter(ENCOUNTER).state as EncounterState;
    if (pred(s)) return s;
    if (Date.now() - start > timeoutMs) throw new Error("waitForServer timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("COMBAT.app one-click Overcharge (project overcharge)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Drive to the combat surface as the GM. Wide viewport (mirrors `ram-hud.e2e.ts`) so the command
   * menu — docked top-left — never occludes the adjacent target token at (5,4) this flow later clicks
   * to fire Ram. Returns the screen-pixel centre of a board cell for that click.
   */
  async function openBoard() {
    const page = await stack.newPage();
    const CELL = 40;
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    /** Screen-pixel centre of board cell (cx,cy) — the same view-centred math the Stage renders with. */
    const cellCenter = (gx: number, gy: number) => ({ x: wrap.x + view.x + gx * CELL + CELL / 2, y: wrap.y + view.y + gy * CELL + CELL / 2 });
    return { page, cellCenter };
  }

  /** The unit is ready (its menu reads READY, `token-command-menu` 2c): the test's first action starts
   *  its turn through the pre-activation fold, which the GM applies to its own GM-owned units. Asserts
   *  the ready precondition, not an activation. */
  async function expectReady(page: Page): Promise<void> {
    await waitForServer(stack, (s) => s.activation.turn.phase !== "acting" && !s.activation.activated.includes(MECH_ID));
    const menu = await openCommandMenu(page, MECH_ID);
    expect(((await menu.locator(".tcm-turn-line").textContent()) ?? "").trim()).toBe("READY");
  }

  /** The first action folded `activate_unit`: the unit is now the one acting. */
  async function expectFolded(): Promise<void> {
    await waitForServer(stack, (s) => s.activation.turn.phase === "acting" && s.activation.turn.actor === MECH_ID);
  }

  test("Overcharge stays live at 0 remaining Quick actions, then one click takes +1 heat, advances the counter, grants a Quick action, dims the row, and shows a result card", async () => {
    const { page, cellCenter } = await openBoard();
    await expectReady(page);

    // Spend both AP via TWO DIFFERENT live Quick actions — Boost, then Ram against the adjacent target
    // (each is capped at one use per turn, so a second Boost would be an illegal second use) — so the
    // menu's head shows no action diamonds left. Overcharge is a Free action (RAW p.61/p.73) that
    // GRANTS a Quick action rather than spending one, so it must stay legible and clickable even here,
    // never inheriting the can't-afford greying as if it were another Quick spend.
    await menuAction(page, MECH_ID, ["Maneuver", "Boost"]);
    // Boost is the first action: its gesture leads with `activate_unit` (`withLeadingActivation`).
    await expectFolded();
    await waitForServer(stack, (s) => (s.activation.turn as Extract<typeof s.activation.turn, { phase: "acting" }>).budget.actions === 1);

    // Ram the adjacent target (5,4) — arm the row (targeting mode), then click its board token (the
    // same board-click targeting `ram-hud.e2e.ts` drives). The action point is spent whether the Ram
    // hits or misses. The menu stays docked top-left while the aim is armed; the target is clear of it.
    await menuAction(page, MECH_ID, ["Attack", "Ram"]);
    await targetingBanner(page).waitFor({ timeout: 10000 });
    const target = cellCenter(5, 4);
    await page.mouse.click(target.x, target.y);
    await targetingBanner(page).waitFor({ state: "detached", timeout: 5000 });

    const before = await waitForServer(stack, (s) => (s.activation.turn as Extract<typeof s.activation.turn, { phase: "acting" }>).budget.actions === 0);
    const budgetBefore = (before.activation.turn as Extract<typeof before.activation.turn, { phase: "acting" }>).budget.actions;

    // The menu agrees the budget is spent: no full action diamond left in its head.
    const menu = await menuAction(page, MECH_ID, ["Mech System"]);
    await waitFor(async () => (await menu.locator(".tcm-head .tcm-dot.is-full").count()) === 0, "the menu head shows 0 actions left", { timeoutMs: 8000 });
    const row = menuRow(menu, "system", "overcharge");
    await row.waitFor({ timeout: 8000 });
    expect((await row.getAttribute("class")) ?? "").not.toContain("is-unavail");
    expect(await row.getAttribute("aria-disabled")).toBeNull(); // still live and clickable at 0 AP
    expect(await row.getAttribute("aria-label")).toBeNull(); // not a can't-afford row either

    // One click on the live Overcharge row (a Free action) → one `request_overcharge`.
    await menuAction(page, MECH_ID, ["Mech System", "overcharge"]);

    // AUTHORITATIVE outcome: first use is a flat +1 heat (no dice), counter 0 → 1, +1 Quick action + the
    // once-per-turn flag. Gate on the server's own snapshot, never a sleep or the die face.
    const after = await waitForServer(stack, (s) => {
      const c = s.combatants[MECH_ID];
      const t = s.activation.turn;
      return !!c && c.current.heat === 1 && c.current.resources?.[OVERCHARGE_COUNT_RESOURCE] === 1 && t.phase === "acting" && t.budget.actionUses?.overcharge === 1;
    });
    const c = after.combatants[MECH_ID]!;
    const turn = after.activation.turn as Extract<typeof after.activation.turn, { phase: "acting" }>;
    expect(c.current.heat).toBe(1); // step 1: a flat +1 (deterministic — no dice at the first use)
    expect(c.current.resources?.[OVERCHARGE_COUNT_RESOURCE]).toBe(1); // the escalation counter advanced
    expect(turn.budget.actionUses?.overcharge).toBe(1); // the once-per-turn gate is now spent
    expect(turn.budget.actions).toBe(budgetBefore + 1); // a Quick action was GRANTED (not spent)

    // The menu's own affordance-mirror: the SAME row re-renders struck + greyed once the resolution
    // broadcast lands — no reload, no second click needed. The row carries `is-used` and
    // `aria-disabled` (the menu's twin of the retired sheet row's static take-target) — NOT because of
    // the Quick budget, which just got a Quick action GRANTED back (the head shows one diamond), but
    // because Overcharge's own once-per-turn ledger entry is now spent.
    const menuAfter = await menuAction(page, MECH_ID, ["Mech System"]);
    const usedRow = menuRow(menuAfter, "system", "overcharge");
    await waitFor(async () => ((await usedRow.getAttribute("class")) ?? "").includes("is-used"), "the Overcharge row is struck once used", { timeoutMs: 5000 });
    expect(await usedRow.getAttribute("aria-disabled")).toBe("true");
    await waitFor(async () => (await commandMenu(page, MECH_ID).locator(".tcm-head .tcm-dot.is-full").count()) === 1, "the granted Quick action shows as one diamond", { timeoutMs: 5000 });

    // The resolution bridges server-side into the shared COMMS.app feed, rendered in the fixed right
    // sidebar (COMMS is not a toggled floating window, so there's nothing to open here). It is a
    // narrated event card (`narration-ledger-retirement` 5.1): the story line `<mech> overcharges.`
    // over a HEAT row for the heat taken at this step. The escalation counter is a `resource_delta`,
    // which the narrator leaves off the card by design; its advance is asserted on server state above.
    const feed = page.locator(".comms-feed");
    const overchargeCard = await openResultCard(feed.locator(".comms-line-resolution", { hasText: "overcharges." }).first());
    await overchargeCard.locator(".ac-row", { hasText: "heat +1" }).waitFor({ timeout: 10000 });
    expect((await overchargeCard.innerText()).toLowerCase()).not.toContain("overcharge_count");

    await page.close();
  }, 30000);
});
