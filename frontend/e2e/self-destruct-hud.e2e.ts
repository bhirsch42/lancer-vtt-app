/**
 * Flow — the **Self-Destruct chooser card** on a mech's token command menu (Mech System →
 * Self-Destruct; the card hosts `SelfDestructControls`, `combatWindows/choosers.tsx`): the browser
 * proof that the live mech row reaches the server. Same shape as `stabilize-hud.e2e.ts`
 * (arm → chooser card → fire, no board target) and `shutdown-bootup-hud.e2e.ts` (same reactor family,
 * same "is this row live or greyed" idiom). `token-command-menu` Phase 4 retired the sheet's inline
 * chooser this flow used to drive.
 *
 * **What this file does NOT re-prove.** `frontend/src/routes/selfDestruct.flow.test.ts` pins the
 * whole engine round-trip over a real backend socket: the RAW-exact tick-at-turn-start /
 * detonate-at-turn-end timing, re-arm-overwrites, the `at` 1..3 legality wall, and GM undo. None of
 * that is repeated here. The browser tier's own job — the thing nothing else can see — is the
 * DOM/routing half:
 *   1. SELF-DESTRUCT is a LIVE one-diamond (Quick) row on the Mech System card (no `aria-disabled`),
 *      not a greyed one.
 *   2. Clicking it opens its chooser card (`.tcm-card[data-screen="self_destruct"]`) — it does NOT
 *      arm anything on the board (no targeting banner) or drill into a Skirmish card, and does NOT
 *      touch server state by itself.
 *   3. Picking a detonation turn on the radios and clicking DETONATE reaches the server and lands
 *      `meltdown_countdown` on **authoritative server state** — proven at both the default pick
 *      (`at: 1`) and a non-default one (`at: 2`, to catch a fire handler that ignores the radio and
 *      always sends the default).
 *   4. A stray canvas/token click while armed does NOT fire it — `aimResolvesToFire` returns `false`
 *      for `self_destruct` (the same implicit fall-through Stabilize/Search rely on): an irreversible
 *      self-kill must not be firable by a miss-click.
 *
 * **Every test shares ONE seeded encounter** with one mech per test (`ALPHA`/`BETA`/`GAMMA`/`DELTA`+
 * `ECHO`). DETONATE on a READY mech is that mech's first action, so it opens its turn: the browser's
 * GM intents carry `startTurn` and the room folds `activate_unit` in front (`token-command-menu` 2c).
 * One unit's turn at a time is RAW, so after the ALPHA test the BETA test's DETONATE would be refused
 * ("out of turn — it is alpha's turn, not beta's"). A `beforeEach` ends any open turn server-side, so
 * every test starts with nobody mid-turn and its own mech ready. Ending ALPHA's arming turn does not
 * detonate it (the countdown ticks at its NEXT turn start), so the shared arena stays intact. Arming
 * alone (the GAMMA/DELTA tests) sends nothing: the chooser's aim is local until DETONATE.
 *
 * The GM drives each mech's command menu (`menuAction`, opened by clicking its token); no sheet is
 * opened except ECHO's, as the stray-click test's positive witness.
 *
 * Every server read is gated on a `waitFor` poll of the AUTHORITATIVE snapshot
 * (`stack.world.resolveEncounter(...).state`), never a bare read right after firing. SKIPs cleanly on
 * a browserless machine (`resolveChrome() === null`). Set `E2E_DEBUG_CONSOLE=1` to forward browser
 * console/page errors into this file's stdout if a `waitFor` times out for no visible reason.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor, MELTDOWN_RESOURCE } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { closeUnitSheet, commandMenu, gotoStage, loginAsGm, menuAction, menuCard, menuRow, openCommandMenu, openUnitSheet, targetingBanner } from "./steps";
import type { Locator, Page } from "playwright-core";

const chrome = resolveChrome();
const ENCOUNTER = "self-destruct-arena";

const ALPHA_ID = "alpha";
const ALPHA = "Reactor Alpha";
const BETA_ID = "beta";
const BETA = "Reactor Beta";
const GAMMA_ID = "gamma";
const GAMMA = "Reactor Gamma";
const DELTA_ID = "delta";
const DELTA = "Reactor Delta";
const ECHO_ID = "echo";
const ECHO = "Bystander Echo";

/** A plain GM-controlled mech — Self-Destruct needs no seeded heat/HP/statuses, only a placed carrier. */
function mech({ id, name, x, y }: { id: string; name: string; x: number; y: number }): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      saveTarget: 13,
      maxStructure: 4,
      maxStress: 4,
      weapons: [],
      allegiance: "pc",
      // LOAD-BEARING: without this, `enumerateActions` finds no core rows at all and the command menu
      // renders EMPTY — every row lookup below would time out, not on the real defect.
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, resources: {} },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** A 16×14 square encounter holding five PC-side mechs, one per test (ECHO is the stray-click bystander). */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Self-Destruct Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 14 })).state;
  for (const c of [
    mech({ id: ALPHA_ID, name: ALPHA, x: 4, y: 4 }),
    mech({ id: BETA_ID, name: BETA, x: 4, y: 6 }),
    mech({ id: GAMMA_ID, name: GAMMA, x: 4, y: 8 }),
    mech({ id: DELTA_ID, name: DELTA, x: 4, y: 10 }),
    mech({ id: ECHO_ID, name: ECHO, x: 10, y: 10 }),
  ]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app Self-Destruct chooser card (self-destruct-browser)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
    });
  });

  // End whatever turn an earlier test's DETONATE opened (see the module doc), through the live room
  // the pages are connected to, so this test's mech is ready.
  beforeEach(async () => {
    const turn = snapshot().activation.turn;
    if (turn.phase !== "acting") return;
    stack.world.resolveEncounter(ENCOUNTER).handle("gm", { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: "gm", combatantId: turn.actor } });
    await waitForServer((s) => s.activation.turn.phase !== "acting", `the previous test's open turn (${turn.actor}) to end before this test`);
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Read the AUTHORITATIVE persisted snapshot for the shared arena (never the client's view of it). */
  function snapshot(): EncounterState {
    return stack.world.resolveEncounter(ENCOUNTER).state as EncounterState;
  }

  /** Poll the authoritative snapshot until `pred` holds — the server-confirmed read gate. */
  async function waitForServer(pred: (s: EncounterState) => boolean, label: string): Promise<EncounterState> {
    let last: EncounterState = snapshot();
    await waitFor(
      () => {
        last = snapshot();
        return pred(last);
      },
      label,
      { timeoutMs: 8000 },
    );
    return last;
  }

  /**
   * Drive to the combat surface as the GM. Wide viewport so the docked command menu never occludes a
   * board token the stray-click test needs to hit later.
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
    const ext = gridExtent(snapshot());
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    /** Screen-pixel centre of board cell (gx,gy) — the same view-centred math the Stage renders with. */
    const cellCenter = (gx: number, gy: number) => ({ x: wrap.x + view.x + gx * CELL + CELL / 2, y: wrap.y + view.y + gy * CELL + CELL / 2 });
    return { page, cellCenter };
  }

  /**
   * Arm the live Self-Destruct row → its chooser card on `unitId`'s menu. The `aria-disabled` check
   * is the load-bearing one: a greyed row would never open the card. The no-banner / no-Skirmish-card
   * check guards the other failure shape — a row routed to something else — costless either way.
   * Returns the card.
   */
  async function armSelfDestruct(page: Page, unitId: string): Promise<Locator> {
    const menu = await menuAction(page, unitId, ["system"]);
    const row = menuRow(menu, "system", "self_destruct");
    await row.waitFor({ timeout: 10000 });
    expect(await row.getAttribute("aria-disabled")).toBeNull();
    expect(await row.locator(".tcm-cost").getAttribute("aria-label")).toBe("costs 1");
    await menuAction(page, unitId, ["system", "self_destruct"]);
    const card = menuCard(menu, "self_destruct");
    await card.waitFor({ timeout: 10000 });
    await card.locator("button[aria-label='fire self-destruct']").waitFor({ timeout: 10000 });
    expect(await targetingBanner(page).count()).toBe(0);
    expect(await menuCard(menu, "skirmish").count()).toBe(0);
    return card;
  }

  /** The chooser card left (DETONATE or Back): the menu is back on a card that is not the chooser's. */
  async function cardGone(page: Page, unitId: string): Promise<void> {
    await menuCard(commandMenu(page, unitId), "self_destruct").waitFor({ state: "detached", timeout: 5000 });
  }

  /**
   * Select radio option `at` by finding the label that WRAPS the input carrying that aria-label — the
   * input is visually hidden (sr-only), so a direct `.click()` on it would fail actionability. Keying
   * on the input's aria-label rather than the label's text sidesteps the substring ambiguity of
   * "…the turn after" being a strict PREFIX of "…the turn after that".
   *
   * **Use CSS `:has()`, NOT `.filter({ has })` — that form silently matches nothing here.** A
   * `filter({ has })` locator is resolved RELATIVE to each outer element, but a chained inner locator
   * (`card.locator("input[…]")`) carries its whole ancestor chain along, so Playwright ends up looking
   * for `.tcm-presence …` INSIDE a `<label>` and finds zero. It fails as a 30s `.click()` timeout with
   * no hint that the selector, not the app, is the problem — the call log is the only tell.
   */
  function selectAt(card: Locator, at: "1" | "2" | "3"): Locator {
    return card.locator(`label.brutalist-rgroup-opt:has(input[aria-label='${at}'])`);
  }

  test("SELF-DESTRUCT is a live Quick row; arming touches nothing server-side; DETONATE at the default pick (End of my next turn) lands meltdown_countdown === 1 on authoritative server state", async () => {
    const { page } = await openBoard();
    const hud = await armSelfDestruct(page, ALPHA_ID);

    // Arming alone must not touch server state — only DETONATE does.
    expect(snapshot().combatants[ALPHA_ID]!.current.resources?.[MELTDOWN_RESOURCE]).toBeUndefined();

    // "1" ("End of my next turn") is the pre-selected default — no radio click needed to prove it.
    expect(await hud.locator("input[aria-label='1']").isChecked()).toBe(true);

    // The danger styling + consequence copy — cheap to assert the DOM actually carries them, though
    // not a judgment on how they read.
    const fire = hud.getByRole("button", { name: "fire self-destruct" });
    expect(await fire.getAttribute("class")).toContain("is-danger");
    expect((await hud.innerText())).toContain("IRREVERSIBLE");

    await fire.click();
    await cardGone(page, ALPHA_ID);

    const after = await waitForServer(
      (s) => s.combatants[ALPHA_ID]?.current.resources?.[MELTDOWN_RESOURCE] === 1,
      `${ALPHA}: meltdown_countdown === 1 to land on the server`,
    );
    expect(after.combatants[ALPHA_ID]!.current.resources?.[MELTDOWN_RESOURCE]).toBe(1);
    // The commit lands the menu on Mech System, the card holding Self-Destruct. (Not struck: the
    // room routes `request_self_destruct` ahead of the once-per-turn ledger, so the engine books no
    // `actionUses` entry and the menu, mirroring it, keeps the row live.)
    await menuRow(commandMenu(page, ALPHA_ID), "system", "self_destruct").waitFor({ timeout: 8000 });

    await page.close();
  }, 30000);

  test("picking a non-default detonation turn (…the turn after) and DETONATE lands meltdown_countdown === 2 (proves the radio pick actually reaches the fire handler)", async () => {
    const { page } = await openBoard();
    const hud = await armSelfDestruct(page, BETA_ID);

    await selectAt(hud, "2").click();
    expect(await hud.locator("input[aria-label='2']").isChecked()).toBe(true);
    await hud.getByRole("button", { name: "fire self-destruct" }).click();
    await cardGone(page, BETA_ID);

    const after = await waitForServer(
      (s) => s.combatants[BETA_ID]?.current.resources?.[MELTDOWN_RESOURCE] === 2,
      `${BETA}: meltdown_countdown === 2 to land on the server`,
    );
    expect(after.combatants[BETA_ID]!.current.resources?.[MELTDOWN_RESOURCE]).toBe(2);

    await page.close();
  }, 30000);

  test("the card's Back cancels the chooser without arming anything; re-arming returns to the untouched default pick", async () => {
    const { page } = await openBoard();
    const hud = await armSelfDestruct(page, GAMMA_ID);

    // Move the pick off the default first, so the re-arm below proves a reset rather than an untouched radio.
    await selectAt(hud, "3").click();
    expect(await hud.locator("input[aria-label='3']").isChecked()).toBe(true);

    // There is no chooser `×` on a menu card: Back (`.tcm-back`) disarms the chooser and the card goes.
    await hud.locator(".tcm-back").click();
    await cardGone(page, GAMMA_ID);
    expect(snapshot().combatants[GAMMA_ID]!.current.resources?.[MELTDOWN_RESOURCE]).toBeUndefined();

    // Re-arm: a fresh chooser mount starts back at "1", not whatever was showing before cancel.
    const hud2 = await armSelfDestruct(page, GAMMA_ID);
    expect(await hud2.locator("input[aria-label='1']").isChecked()).toBe(true);

    await page.close();
  }, 30000);

  test("a stray canvas click on another token while Self-Destruct is armed does NOT fire it (aimResolvesToFire is false for self_destruct)", async () => {
    const { page, cellCenter } = await openBoard();
    await armSelfDestruct(page, DELTA_ID);
    const echoCell = cellCenter(10, 10);

    // The click under test: self_destruct's aim never resolves to a board fire (`aimResolvesToFire`
    // returns false for it, the same fall-through Stabilize/Search rely on — `combatInspector.ts`), so
    // a click on a DIFFERENT token must fall through to plain selection, never a detonation.
    await page.mouse.click(echoCell.x, echoCell.y);

    // Positive witness the click stream genuinely reached that exact coordinate — without this, "no
    // countdown appeared" would be indistinguishable from "the click silently landed nowhere," which
    // is a hollow negative. Double-clicking the SAME coordinate opens ECHO's own mech sheet:
    // proof the canvas really hit-tested that cell, establishing the window the absence below means
    // something in. (ECHO's own aim is untouched by this — `aimResolvesToFire` is never invoked with
    // ECHO as the armed attacker, so opening its sheet carries no risk of firing anything either.)
    await openUnitSheet(page, null, { at: echoCell });

    // The server never saw a countdown land on DELTA.
    expect(snapshot().combatants[DELTA_ID]!.current.resources?.[MELTDOWN_RESOURCE]).toBeUndefined();
    // DELTA's chooser never disarmed. The stray click selected ECHO (the menu follows the selection),
    // so collapse ECHO's sheet and bring DELTA's menu back: a menu reopened with its chooser still
    // armed opens on that chooser's card.
    await closeUnitSheet(page);
    const deltaMenu = await openCommandMenu(page, DELTA_ID);
    await menuCard(deltaMenu, "self_destruct").locator("button[aria-label='fire self-destruct']").waitFor({ timeout: 8000 });
    expect(await menuCard(deltaMenu, "self_destruct").count()).toBe(1);
    expect(snapshot().combatants[DELTA_ID]!.current.resources?.[MELTDOWN_RESOURCE]).toBeUndefined();

    await page.close();
  }, 30000);
});
