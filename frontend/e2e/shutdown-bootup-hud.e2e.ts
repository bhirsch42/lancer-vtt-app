/**
 * Flow — the **SHUT DOWN / BOOT UP rows** on a mech's token command menu (Mech System → Shut Down /
 * Boot Up, both direct rows; RAW Core pp. 71–72). `token-command-menu` Phase 4 retired the sheet's
 * QUICK / FULL grid these rows used to live in.
 *
 * **The defect this guards.** The retired sheet bar's `onTake` ternary chain routed action ids by
 * `a.id` and terminated at a bare `: onSkirmish`, so an id with no rung rendered as an enabled button
 * that **silently armed a Skirmish**. The menu routes a row through `commandMenuActions.ts`'s effect
 * table instead, and the same failure shape (a row that does something other than what it says)
 * would show as an aim armed on the board. At a real table a player clicks SHUT DOWN and the board
 * arms an attack.
 *
 * So every click below captures BOTH the intended outcome (the authoritative server state) AND the
 * affirmative witness of a mis-route (targeting mode's banner showing, or the menu drilling into a
 * Skirmish card), and asserts the pair together so the diff names which of the two happened.
 *
 * Four seeded encounters, **one per test plus a control** — deliberately:
 *   - **A. Shut Down** (`ENC_SHUTDOWN`) — a fresh, READY mech takes SHUT DOWN (a one-diamond Quick
 *     row) as its first action, which opens its turn (the room folds `activate_unit` in front of it,
 *     `token-command-menu` 2c), and asserts the server-persisted mech now carries the `Shut Down`
 *     status and spent exactly **1** of the fresh turn's 2 action points.
 *   - **B. Boot Up** (`ENC_BOOTUP`) — a READY mech **seeded already Shut Down at spawn** takes BOOT UP
 *     (a two-diamond Full row) as its first action, and asserts the status is gone server-side and the
 *     whole 2-point budget of the turn it opened was spent. It does NOT depend on test A having
 *     worked: a test that inherits another test's state fails for two reasons at once.
 *   - **C. Affordance mirrors the wall** (`ENC_AFFORD`, with `ENC_CONTROL` as its control) — a
 *     seeded-Shut-Down mech, ready, with NO clicks: BOOT UP must be offered and no row the same
 *     mech offers when NOT shut down (read off the identical, never-touched `ENC_CONTROL` mech) may
 *     appear, because the server-side wall (`checkActorStatusLegality` +
 *     `STUNNED_ACTION_EXCEPTIONS`, `packages/rules/src/encounter/statusLegality.ts`) excepts only
 *     `act_boot_up` / `act_dismount` / `act_eject` for a Stunned/Shut-Down actor. The menu mirrors it
 *     through `actionStatusBlockReason` (`commandMenu.ts`'s unit wall), and is compact: those rows
 *     alone, flat on its root card (`menu-advisory-diet` F3).
 *
 * Why separate encounters rather than several mechs in one: a unit's first action cannot open its
 * turn while another unit is mid-turn, and tests A and B leave their mech mid-turn on purpose. One
 * encounter per test makes the tests order-independent — bun runs them in declaration order in one
 * process against one shared `stack`.
 *
 * Same shape as `overcharge-hud.e2e.ts` / `engage-compcon-hud.e2e.ts`: one page per test via the
 * tracked `stack.newPage()`, the GM drives the mech's command menu (`menuAction`, opened by
 * clicking its token). The `Shut Down` status pill is the sheet's (`.unit-sheet-status`), so the sheet is
 * opened by an on-canvas double-click only while the menu is not being driven (it opens over the
 * menu). **No dice**: both actions are fully deterministic. Every server read is gated on a `waitFor`
 * poll of the AUTHORITATIVE snapshot — never a bare read, never a fixed sleep. SKIPs cleanly on a
 * browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  gridExtent,
  hasStatus,
  squareCell,
  SHUT_DOWN_STATUS,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { coreActionIdsFor } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { closeUnitSheet, commandMenu, gotoStage, loginAsGm, menuAction, menuCard, menuRow, openCommandMenu, openUnitSheet, targetingBanner } from "./steps";
import type { Locator, Page } from "playwright-core";

const chrome = resolveChrome();

/** One encounter per test — see the module doc for why they can't share (mid-turn activation locks). */
const ENC_SHUTDOWN = "shutdown-arena";
const ENC_BOOTUP = "bootup-arena";
const ENC_AFFORD = "shutdown-affordance-arena";
const ENC_CONTROL = "shutdown-control-arena";

const ARENA_TITLE: Record<string, string> = {
  [ENC_SHUTDOWN]: "Shut Down Arena",
  [ENC_BOOTUP]: "Boot Up Arena",
  [ENC_AFFORD]: "Shut Down Affordance Arena",
  [ENC_CONTROL]: "Shut Down Control Arena",
};

/** The one mech id every arena uses — one actor per encounter, so nothing else can hold the turn. */
const MECH_ID = "reactor";
const MECH = "Reactor One";

/** The RAW per-turn action-point ceiling a fresh turn opens with (a Quick costs 1, a Full costs both). */
const FULL_BUDGET = 2;

/**
 * A fresh GM-controlled mech (PC side), weaponless. `coreActionIds: coreActionIdsFor("mech")` is
 * **load-bearing**: without it `enumerateActions` finds no core rows at all and the command menu's
 * cards render empty, so every row lookup below would time out rather than on the real defect.
 * `statuses` lets a fixture seed the mech ALREADY Shut Down (tests B + C) — the composite `Shut Down`
 * status is `until_removed` and is the single status `isShutDown`/`isStunned` both key on
 * (`packages/rules/src/encounter/shutdown.ts`, `packages/domain/src/encounter/types.ts`), so seeding
 * the name is the whole state, no second `Stunned` instance.
 */
function mech({ x, y, statuses = [] }: { x: number; y: number; statuses?: Combatant["statuses"] }): Combatant {
  return {
    id: MECH_ID,
    kind: "mech",
    name: MECH,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 0,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 6,
      saveTarget: 13,
      maxStructure: 4,
      maxStress: 4,
      weapons: [],
      allegiance: "pc",
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, resources: {} },
    statuses,
    pos: squareCell(x, y),
  };
}

/**
 * A 12×12 square arena holding exactly one PC-side mech at (4, 4), optionally seeded already Shut
 * Down. One actor and PC side ⇒ its first action opens its turn cleanly at a fresh round with the
 * full 2-point budget, and nothing else can be mid-turn when that action lands.
 */
function seededEncounter(id: string, shutDown = false): EncounterState {
  let s = emptyEncounter(id, ARENA_TITLE[id]!, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(
    applyEncounter(s, {
      type: "add_combatant",
      actorId: "gm",
      combatant: mech({ x: 4, y: 4, statuses: shutDown ? [{ name: SHUT_DOWN_STATUS, expiry: { kind: "until_removed" } }] : [] }),
    }),
  ).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app Shut Down / Boot Up action rows (project shut-down-boot-up-browser)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [ENC_SHUTDOWN]: { snapshot: { state: seededEncounter(ENC_SHUTDOWN) } },
        [ENC_BOOTUP]: { snapshot: { state: seededEncounter(ENC_BOOTUP, true) } },
        [ENC_AFFORD]: { snapshot: { state: seededEncounter(ENC_AFFORD, true) } },
        [ENC_CONTROL]: { snapshot: { state: seededEncounter(ENC_CONTROL) } },
      },
    });
  });

  // The tracked-page sweep. A test that THROWS before its own `page.close()` would otherwise leak a
  // live renderer still holding its login; the next test then dies on a 30s disabled-slot timeout that
  // buries the real failure. This is exactly the shape of red this flow is written to produce, so the
  // guard is not optional here.
  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Read the AUTHORITATIVE persisted snapshot for one arena (never the client's view of it). */
  function snapshot(encounterId: string): EncounterState {
    return stack.world.resolveEncounter(encounterId).state as EncounterState;
  }

  /** Poll the authoritative snapshot until `pred` holds — the server-confirmed read gate. */
  async function waitForServer(encounterId: string, pred: (s: EncounterState) => boolean, label: string): Promise<EncounterState> {
    let last: EncounterState = snapshot(encounterId);
    await waitFor(
      () => {
        last = snapshot(encounterId);
        return pred(last);
      },
      label,
      { timeoutMs: 8000 },
    );
    return last;
  }

  /** The mech's remaining action points on the authoritative snapshot, or `null` when it isn't mid-turn. */
  function budgetActions(s: EncounterState): number | null {
    const t = s.activation.turn;
    return t.phase === "acting" && t.actor === MECH_ID ? t.budget.actions : null;
  }

  /** Whether the authoritative snapshot has the mech carrying the composite `Shut Down` status. */
  function shutDownOnServer(encounterId: string): boolean {
    const c = snapshot(encounterId).combatants[MECH_ID];
    return !!c && hasStatus(c.statuses, SHUT_DOWN_STATUS);
  }

  /**
   * Drive to one arena's combat surface as the GM. Wide viewport (mirrors `overcharge-hud.e2e.ts` /
   * `ram-hud.e2e.ts`) so neither the docked menu nor the sheet covers the mech's token. `openSheet`
   * opens the mech's mech sheet by double-clicking its token at (4,4); close it (`closeSheet`)
   * before driving the menu again.
   */
  async function openBoard(encounterId: string) {
    const page = await stack.newPage();
    const CELL = 40;
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, encounterId);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(snapshot(encounterId));
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const token = { x: wrap.x + view.x + 4 * CELL + CELL / 2, y: wrap.y + view.y + 4 * CELL + CELL / 2 };

    async function openSheet(): Promise<Locator> {
      const panel = await openUnitSheet(page, null, { at: token });
      await panel.locator(".unit-sheet-control").first().waitFor({ timeout: 10000 });
      return panel;
    }
    const closeSheet = () => closeUnitSheet(page);
    return { page, openSheet, closeSheet };
  }

  /**
   * The mech is READY (its menu reads READY, `token-command-menu` 2c): the test's first action starts
   * its turn through the pre-activation fold, which the GM applies to its own GM-owned units (every
   * browser GM intent carries `startTurn`). The menu is live beforehand because it reads the fold's
   * preview. A Shut-Down mech may still start a turn: `activate_unit` gates on `isAble` (hp > 0, not
   * Destroyed/Unpiloted) and side/round order, never on Stunned. Asserts the ready precondition, not
   * an activation.
   */
  async function expectReady(encounterId: string, page: Page): Promise<void> {
    await waitForServer(
      encounterId,
      (s) => s.activation.turn.phase !== "acting" && !s.activation.activated.includes(MECH_ID),
      `${encounterId}: ${MECH} to be ready (nobody mid-turn, not yet activated)`,
    );
    expect(budgetActions(snapshot(encounterId))).toBeNull();
    const menu = await openCommandMenu(page, MECH_ID);
    expect(((await menu.locator(".tcm-turn-line").textContent()) ?? "").trim()).toBe("READY");
  }

  /** The first action folded `activate_unit`: the mech is now the one acting. */
  async function expectFolded(encounterId: string): Promise<void> {
    await waitForServer(
      encounterId,
      (s) => s.activation.turn.phase === "acting" && s.activation.turn.actor === MECH_ID,
      `${encounterId}: ${MECH}'s first action to open its turn (the room's folded activate_unit)`,
    );
  }

  /**
   * A row on the Mech System card, with its cost slot. The cost is asserted per row, not cosmetic:
   * Shut Down is **Quick** (one diamond) and Boot Up is **Full** (two), the costs are asymmetric, and
   * pricing both alike is the exact mistake to guard against. (The retired sheet scoped each row to
   * its QUICK / FULL column; the menu's diamonds are that column's twin.)
   */
  async function systemRow(page: Page, rowId: string): Promise<Locator> {
    const menu = await menuAction(page, MECH_ID, ["system"]);
    const row = menuRow(menu, "system", rowId);
    await row.waitFor({ timeout: 10000 });
    return row;
  }

  /**
   * The rows a shut-down mech's menu holds: it is compact (`menu-advisory-diet` F3), the rows the
   * status wall excepts flat on its root card and no group cards. Id → available.
   */
  async function compactRows(page: Page): Promise<Record<string, boolean>> {
    const menu = await menuAction(page, MECH_ID, []);
    const card = menuCard(menu, "root");
    await card.waitFor({ timeout: 8000 });
    const rows = await card.locator(".tcm-row").evaluateAll((els) => els.map((el) => [(el as HTMLElement).dataset.rowId ?? "", !el.classList.contains("is-unavail")] as const));
    return Object.fromEntries(rows);
  }

  /**
   * The affirmative witness of a mis-routed row: an aim armed on the board (targeting mode's banner —
   * what a Skirmish mount, a Ram or any targeted row arms) or the menu drilled into a Skirmish card.
   * The retired sheet's witness was its `SkirmishChooser` HUD opening in the panel.
   */
  async function misrouted(page: Page): Promise<boolean> {
    return (await targetingBanner(page).count()) > 0 || (await menuCard(commandMenu(page, MECH_ID), "skirmish").count()) > 0;
  }

  /** The menu's five group cards: every row a mech's menu offers sits on one of them. */
  const GROUPS = ["attack", "hack", "maneuver", "equipment", "system"] as const;

  /** Every row on the five group cards, id → available (no `is-unavail`), read card by card. */
  async function rowAvailability(page: Page): Promise<Record<string, boolean>> {
    const out: Record<string, boolean> = {};
    for (const g of GROUPS) {
      const menu = await menuAction(page, MECH_ID, [g]);
      const card = menuCard(menu, g);
      await card.waitFor({ timeout: 8000 });
      const rows = await card.locator(".tcm-row").evaluateAll((els) => els.map((el) => [(el as HTMLElement).dataset.rowId ?? "", !el.classList.contains("is-unavail")] as const));
      for (const [id, available] of rows) out[id] = available;
    }
    return out;
  }

  test("SHUT DOWN (Quick) shuts the mech down on the server — and arms nothing", async () => {
    const { page, openSheet } = await openBoard(ENC_SHUTDOWN);

    // Pre-state: the mech is NOT Shut Down and is READY — no turn open, so SHUT DOWN is the action
    // that opens one, with a fresh 2-point budget. Establishing this makes the post-click reads below
    // meaningful — without it, "carries Shut Down" could have been true from the start, and "spent 1
    // point" could be measuring some other action's spend.
    await expectReady(ENC_SHUTDOWN, page);
    expect(shutDownOnServer(ENC_SHUTDOWN)).toBe(false);

    // The row itself: live and clickable (no `aria-disabled`), priced one diamond. This is what makes
    // a mis-route a correctness bug rather than missing UI — the row invites the click.
    const row = await systemRow(page, "shut_down");
    expect(await row.getAttribute("aria-disabled")).toBeNull();
    expect(await row.locator(".tcm-cost").getAttribute("aria-label")).toBe("costs 1");

    await menuAction(page, MECH_ID, ["system", "shut_down"]);

    // Now race the two possible outcomes and capture WHICH one happened, so the failure message names
    // the defect instead of just timing out:
    //   - `shutDown` — the intended outcome, read off the AUTHORITATIVE server snapshot.
    //   - `misrouted` — the affirmative witness of a mis-route: an aim armed or a Skirmish card open.
    // The `waitFor` is allowed to time out without throwing: a bare timeout would hide the pair, and
    // BOTH-false is itself a legible third result ("the click dispatched nothing at all").
    const witness = { shutDown: false, misrouted: false };
    await waitFor(
      async () => {
        witness.shutDown = shutDownOnServer(ENC_SHUTDOWN);
        witness.misrouted = await misrouted(page);
        return witness.shutDown || witness.misrouted;
      },
      "SHUT DOWN click to either land the Shut Down status server-side or arm something else",
      { timeoutMs: 8000 },
    ).catch(() => {});
    expect(witness).toEqual({ shutDown: true, misrouted: false });

    // Belt-and-braces on the authoritative state now that the witness says it settled: the click
    // opened the mech's turn, the status is the composite `Shut Down` by name, and the spend was **1**
    // point of the fresh turn's 2 — the RAW Quick cost (`intentCost`'s `request_shutdown` branch). No
    // open turn would mean the fold never ran; a 2-point spend would mean the row was wired as a Full
    // action.
    await expectFolded(ENC_SHUTDOWN);
    const after = await waitForServer(
      ENC_SHUTDOWN,
      (s) => budgetActions(s) === FULL_BUDGET - 1,
      "the Shut Down spend (1 action point, the RAW Quick cost) to land on the server",
    );
    expect(hasStatus(after.combatants[MECH_ID]!.statuses, SHUT_DOWN_STATUS)).toBe(true);
    expect(budgetActions(after)).toBe(FULL_BUDGET - 1);
    // Still nothing armed once the spend has settled (the window is the spend above).
    expect(await misrouted(page)).toBe(false);

    // The sheet's own status rail mirrors it by name — the generic `combatant.statuses` → chip
    // mapping, so this also proves the broadcast reached THIS client, not just the server. Opened now,
    // after the menu work (a sheet opens in the free lane beside the menu (`windowLane.ts`) and covers the board there).
    const panel = await openSheet();
    const pill = panel.locator(".unit-sheet-status", { hasText: SHUT_DOWN_STATUS });
    await pill.waitFor({ timeout: 5000 });
    expect(await pill.count()).toBe(1);

    await page.close();
  }, 45000);

  test("BOOT UP (Full) clears Shut Down on the server — and arms nothing", async () => {
    // This arena's mech is seeded ALREADY Shut Down at spawn (see `seededEncounter`), so this test
    // never depends on test A's click having worked.
    //
    // TURN PLUMBING (the deliberate choice): Boot Up is a **Full** action — 2 points, the whole
    // budget — so it needs a turn that has spent nothing. This arena gets its own fresh encounter
    // whose single PC-side mech is READY, so BOOT UP is the first action and opens its turn into a
    // pristine 2-point budget (the fold's `activate_unit` mints a full one). Nothing else in this test
    // spends a point, so a post-click budget of 0 is attributable to Boot Up alone.
    const { page, openSheet, closeSheet } = await openBoard(ENC_BOOTUP);

    // Pre-state: the seeded status really is on the server and on this client's sheet (the positive
    // half of the pill absence below, same selector), and no turn is open yet.
    const before = await openSheet();
    await before.locator(".unit-sheet-status", { hasText: SHUT_DOWN_STATUS }).waitFor({ timeout: 5000 });
    await closeSheet();
    await expectReady(ENC_BOOTUP, page);
    expect(shutDownOnServer(ENC_BOOTUP)).toBe(true);

    // BOOT UP is a Full action (RAW p.72), two diamonds. It stays legal for a Stunned/Shut-Down actor
    // because `STUNNED_ACTION_EXCEPTIONS` (`packages/rules/src/encounter/statusLegality.ts`) excepts
    // `act_boot_up` by id — the one action a shut-down mech may still take.
    // A shut-down mech's menu is compact: Boot Up sits flat on its root card.
    const row = menuRow(await menuAction(page, MECH_ID, []), "root", "boot_up");
    expect(await row.getAttribute("aria-disabled")).toBeNull();
    expect(await row.locator(".tcm-cost").getAttribute("aria-label")).toBe("costs 2");

    await menuAction(page, MECH_ID, ["boot_up"]);

    // Same two-outcome witness as test A: `cleared` is the intended authoritative outcome, and
    // `misrouted` is the affirmative witness that the click did something else.
    const witness = { cleared: false, misrouted: false };
    await waitFor(
      async () => {
        witness.cleared = !shutDownOnServer(ENC_BOOTUP);
        witness.misrouted = await misrouted(page);
        return witness.cleared || witness.misrouted;
      },
      "BOOT UP click to either clear the Shut Down status server-side or arm something else",
      { timeoutMs: 8000 },
    ).catch(() => {});
    expect(witness).toEqual({ cleared: true, misrouted: false });

    // The click opened the mech's turn, and the spend is **2** points of it — the RAW Full cost
    // (`intentCost`'s `request_boot_up` branch). A 1 here would mean the row was priced as a Quick.
    await expectFolded(ENC_BOOTUP);
    const after = await waitForServer(
      ENC_BOOTUP,
      (s) => budgetActions(s) === 0,
      "the Boot Up spend (2 action points, the RAW Full cost) to land on the server",
    );
    expect(hasStatus(after.combatants[MECH_ID]!.statuses, SHUT_DOWN_STATUS)).toBe(false);
    expect(budgetActions(after)).toBe(0);

    // The sheet's status rail no longer carries the chip. The pre-state read above (same selector,
    // positive case, same client) is what makes this absence a real one; the sheet's `.unit-sheet-control`
    // mounting is the window it is read in.
    const panel = await openSheet();
    await panel.locator(".unit-sheet-status", { hasText: SHUT_DOWN_STATUS }).waitFor({ state: "detached", timeout: 5000 });
    expect(await panel.locator(".unit-sheet-status", { hasText: SHUT_DOWN_STATUS }).count()).toBe(0);

    await page.close();
  }, 45000);

  /**
   * **Affordance mirrors the wall.** This asserts something STRICTLY LARGER than the routing tests A
   * and B cover, and it is its own test precisely so a red here can't be mistaken for a red there. A
   * menu that offers a row to a shut-down mech and lets the server reject it is a failure even though
   * the rules held.
   *
   * The wall is server-side: `checkActorStatusLegality`
   * (`packages/rules/src/encounter/statusLegality.ts`) rejects every action from a Stunned /
   * Shut-Down / Down-and-Out actor EXCEPT the pinned ids in `STUNNED_ACTION_EXCEPTIONS`
   * (`act_boot_up`, `act_dismount`, `act_eject`). The menu mirrors it through `actionStatusBlockReason` (`commandMenu.ts`'s unit wall), and shows a shut-down mech only what it can still take.
   *
   * Not hollow: the rows asserted greyed are exactly those the SAME mech offers when not shut down
   * (the never-touched `ENC_CONTROL` twin, read first — at least Boost, Overcharge and Shut Down), and
   * BOOT UP is a live positive control on the shut-down mech (and greyed on the control, where it
   * only works while shut down). The retired sheet check named SKIRMISH as the stand-in; on the menu a
   * weaponless mech's Skirmish is greyed for having no mount whatever its status, so the sweep below
   * replaces it with every row the control offers.
   */
  test("a Shut Down mech's menu offers BOOT UP and greys every other row (affordance mirrors the status wall)", async () => {
    // The control: the identical mech, ready and NOT shut down.
    const control = await openBoard(ENC_CONTROL);
    await expectReady(ENC_CONTROL, control.page);
    const offered = await rowAvailability(control.page);
    const exceptions = new Set(["boot_up", "dismount", "eject"]);
    const wallable = Object.keys(offered).filter((id) => offered[id] && !exceptions.has(id));
    for (const id of ["boost", "overcharge", "shut_down"]) expect(wallable).toContain(id);
    expect(offered["boot_up"]).toBe(false);
    await control.page.close();

    const { page } = await openBoard(ENC_AFFORD);

    // The window in which these absences mean anything: the mech is genuinely Shut Down AND READY —
    // the state a GM picks its first action from, where the menu reads the fold's previewed full
    // budget, so no row can be greyed merely for being off-turn or broke.
    await expectReady(ENC_AFFORD, page);
    expect(shutDownOnServer(ENC_AFFORD)).toBe(true);

    // The menu is compact (`menu-advisory-diet` F3): only the rows the wall excepts, flat on the
    // root. BOOT UP offered and live; no row the control offers (bar the RAW exceptions) appears at
    // all. A wallable id here means the wall isn't mirrored for it; `boot_up` missing or greyed would
    // mean the mirror over-reached and hid the one action RAW still permits.
    const shut = await compactRows(page);
    expect(shut["boot_up"]).toBe(true);
    expect(Object.keys(shut).every((id) => exceptions.has(id))).toBe(true);
    expect(wallable.filter((id) => id in shut)).toEqual([]);
    // Boot Up's row is a live, clickable one (no `aria-disabled`), not merely un-classed.
    expect(await menuRow(await menuAction(page, MECH_ID, []), "root", "boot_up").getAttribute("aria-disabled")).toBeNull();

    await page.close();
  }, 60000);
});
