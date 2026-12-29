/**
 * Flow — the **Full Tech board-click surface**, driven from the mech's docked **token command menu**
 * (`token-command-menu` Phase 4; the sheet's FULL grid and its `FullTechChooser` are gone for mechs):
 * the browser proof that Full Tech resolves **sequentially, per-pick**, exactly like Quick Tech /
 * Barrage — each board click fires one pick, which resolves immediately. There is no
 * apply/badge/`<select>`-target/TAKE-FULL-TECH-commit step.
 *
 *   1. Hack → Full Tech opens the pick-two card: the four option toggles plus the confirm row, and
 *      **no target `<select>`** (the old in-panel target picker is gone). Scan, Scan, Run both arms
 *      pick 1 into targeting mode ("1 of 2") with pick 2 queued.
 *   2. Clicking an out-of-Sensors mech does NOT fire (`techTargetReason`'s Sensors-range wall, reused
 *      unchanged from Quick Tech — the aim stays armed, no lock, the unit still ready).
 *   3. Clicking a legal in-Sensors enemy **fires sub 1 immediately** — `act_scan` resolves
 *      authoritatively (the target's `disclosure` flips to `"full"`) AND the server's `AttackLock`
 *      opens (`action: "full_tech"`, `weapons.length === 1`) — the Full action is charged on this
 *      opener, not deferred to a two-pick bundle commit. The Full Tech card goes live ("1 of 2
 *      fired", BACK locked, END FULL TECH).
 *   4. **Picking Scan AGAIN** on the live card (the SAME option, RAW Core p.71: "may repeat the same
 *      one") and clicking a SECOND legal enemy **fires sub 2** — the option row is never disabled by
 *      an "already applied" affordance. The lock **auto-closes** the instant this second pick fires
 *      (`turn.attack` gone), targeting mode ends and the menu lands on Hack.
 *   5. The whole Full Tech action **grays** via the existing `usedUp`/`actionUses["full_tech"]`
 *      ledger — no per-pick session state — and the struck row **survives a page reload**.
 *
 * The second test drives the same Run-both path on an untouched copy of the arena, clicking the
 * menu's rows directly and checking that no sheet window ever opens.
 *
 * ONE GM page drives ONE encounter with a tech-armed **attacker** (Sensors 10) at (4,4) and two
 * opposite-side **enemy** mechs within Sensors (distance 9 and 10) plus a **far** mech beyond Sensors
 * (distance 18). The 2400px-wide viewport centres the board clear of the menu at the canvas's
 * top-left. Canvas token clicks are OS-level mouse events at the token's computed screen pixel.
 * Never scrolls the page mid-flow (the bbox-desync gotcha) and always takes a full-page
 * `page.screenshot()`, not an element screenshot. SKIPs cleanly on a browserless machine
 * (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  gridExtent,
  squareCell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { coreActionIdsFor } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, menuAction, menuCard, menuRow, openCommandMenu, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";
import type { Locator } from "playwright-core";

const chrome = resolveChrome();
const ENCOUNTER = "tech-full-arena";
/** A second, untouched copy of the arena for the command-menu test (the first test spends its Full action). */
const MENU_ENCOUNTER = "tech-full-menu-arena";
const FULL_TECH_HUD_SHOT = `${shotDir()}/tech-full-hud.png`;

const ATTACKER = "Full Tech One";
const ATTACKER_ID = "atk";
const ENEMY_A = "Enemy Alpha"; // opposite side, in Sensors — sub 1's target
const ENEMY_A_ID = "enemyA";
const ENEMY_B = "Enemy Beta"; // opposite side, in Sensors — sub 2's target (Scan repeated)
const ENEMY_B_ID = "enemyB";
const FAR = "Far Gamma"; // opposite side, beyond Sensors

/** Cell spacing (see the file doc comment): the two enemies inside Sensors (≤10), FAR beyond it. */
const ENEMY_A_CELL = { x: 13, y: 4 }; // distance 9
const ENEMY_B_CELL = { x: 14, y: 4 }; // distance 10 — right at the Sensors boundary, still legal
const FAR_CELL = { x: 22, y: 4 }; // distance 18 — beyond Sensors

type MechArgs = { id: string; name: string; x: number; y: number; sensors?: number; allegiance: "pc" | "npc" };

/** A weaponless mech combatant (GM-controlled) carrying the frozen Sensors + allegiance Full Tech needs. */
function mech({ id, name, x, y, sensors, allegiance }: MechArgs): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      sensors, maxStructure: 4, maxStress: 4, weapons: [], allegiance, coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** A 26×12 square encounter: attacker (4,4) Sensors 10, two enemies at distance 9/10, and a far mech at
 *  distance 18 — mirrors `tech-quick-targeting.e2e.ts`'s layout. */
function seededEncounter(id = ENCOUNTER, name = "Tech Full Arena"): EncounterState {
  let s = emptyEncounter(id, name, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 26, height: 12 })).state;
  const combatants = [
    mech({ id: ATTACKER_ID, name: ATTACKER, x: 4, y: 4, sensors: 10, allegiance: "pc" }),
    mech({ id: ENEMY_A_ID, name: ENEMY_A, x: ENEMY_A_CELL.x, y: ENEMY_A_CELL.y, allegiance: "npc" }),
    mech({ id: ENEMY_B_ID, name: ENEMY_B, x: ENEMY_B_CELL.x, y: ENEMY_B_CELL.y, allegiance: "npc" }),
    mech({ id: "far", name: FAR, x: FAR_CELL.x, y: FAR_CELL.y, allegiance: "npc" }),
  ];
  for (const c of combatants) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

/** Poll the AUTHORITATIVE persisted encounter snapshot until `pred` holds (the server-confirmed read gate). */
async function waitForServer(stack: Stack, pred: (s: EncounterState) => boolean, opts: { timeoutMs?: number; encounter?: string } = {}): Promise<EncounterState> {
  const { timeoutMs = 8000, encounter = ENCOUNTER } = opts;
  const start = Date.now();
  for (;;) {
    const s = stack.world.resolveEncounter(encounter).state as EncounterState;
    if (pred(s)) return s;
    if (Date.now() - start > timeoutMs) throw new Error("waitForServer timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** How many Full Tech picks have fired on the currently-open lock (`-1` if not acting, `0` if no lock). */
function firedCount(s: EncounterState): number {
  const t = s.activation.turn;
  if (t.phase !== "acting") return -1;
  return t.attack?.action === "full_tech" ? t.attack.weapons.length : 0;
}

describe.skipIf(chrome === null)("COMBAT.app Full Tech board-click targeting (tech-board-targeting Phase 5.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [ENCOUNTER]: { snapshot: { state: seededEncounter() } },
        [MENU_ENCOUNTER]: { snapshot: { state: seededEncounter(MENU_ENCOUNTER, "Tech Full Menu Arena") } },
      },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Drive to the combat surface as the GM (who controls every mech); the attacker's command menu
   * opens by clicking its token ({@link openCommandMenu}). No sheet window is opened, since it
   * would cover the board beside the menu. Wide viewport: the test clicks mid-board tokens with the menu docked at the canvas's top-left.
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
    const cellCenter = (cx: number, cy: number) => ({
      x: wrap.x + view.x + cx * CELL + CELL / 2,
      y: wrap.y + view.y + cy * CELL + CELL / 2,
    });
    return { page, cellCenter };
  }

  /** The unit is ready (`token-command-menu` 2c): the server has it neither acting nor activated,
   *  and its menu's turn line reads READY (read off the DOM). The test's
   *  first pick starts its turn through the pre-activation fold, which the GM applies to its own
   *  GM-owned units. */
  async function expectReady(menu: Locator): Promise<void> {
    await waitForServer(stack, (s) => s.activation.turn.phase !== "acting" && !s.activation.activated.includes(ATTACKER_ID));
    expect(((await menu.locator(".tcm-turn-line").textContent()) ?? "").trim()).toBe("READY");
  }

  /** The first action folded `activate_unit`: the unit is now the one acting. */
  async function expectFolded(): Promise<void> {
    await waitForServer(stack, (s) => s.activation.turn.phase === "acting" && s.activation.turn.actor === ATTACKER_ID);
  }

  /** Full Tech is struck on the Hack card (the once-per-turn `full_tech` ledger). */
  async function expectFullTechStruck(menu: Locator): Promise<void> {
    await waitFor(async () => ((await menuRow(menu, "hack", "full_tech").getAttribute("class").catch(() => "")) ?? "").includes("is-used"), "Full Tech is struck on the Hack card", { timeoutMs: 10000 });
  }

  test("arm an option, click a token to fire each pick — repeat-same-option works, the lock auto-closes at 2, and the whole action grays (surviving reload)", async () => {
    const { page, cellCenter } = await openBoard();
    let menu = await openCommandMenu(page, ATTACKER_ID);
    await expectReady(menu);
    const farCell = cellCenter(FAR_CELL.x, FAR_CELL.y);
    const enemyACell = cellCenter(ENEMY_A_CELL.x, ENEMY_A_CELL.y);
    const enemyBCell = cellCenter(ENEMY_B_CELL.x, ENEMY_B_CELL.y);

    // Hack → Full Tech: the pick-two card.
    menu = await menuAction(page, ATTACKER_ID, ["Hack", "Full Tech"]);
    const card = menuCard(menu, "full_tech");
    await card.waitFor({ timeout: 10000 });

    // 1. The old apply/badge/select/TAKE-FULL-TECH shape is gone: the four option toggles and the
    // one confirm row (window: they rendered), no target SELECT, no option struck, and no apply /
    // TAKE FULL TECH buttons. Nothing is armed before the confirm.
    expect(await card.locator(".tcm-row:not(.tcm-confirm)").count()).toBe(4);
    expect(await card.locator(".tcm-confirm").count()).toBe(1);
    expect(await card.locator("select").count()).toBe(0);
    expect(await card.locator(".tcm-row.is-used").count()).toBe(0);
    expect(await card.getByRole("button", { name: /^apply /i }).count()).toBe(0);
    expect(await card.getByRole("button", { name: /take full tech/i }).count()).toBe(0);
    expect(await targetingBanner(page).count()).toBe(0);

    // Pick Scan twice (Core p.71: Full Tech may repeat the same option), then Run both: pick 1 arms
    // (targeting mode) with pick 2 queued. No accuracy stepper for an activate route.
    menu = await menuAction(page, ATTACKER_ID, ["Hack", "Full Tech", "scan", "scan", "confirm"]);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    expect(await page.locator(".tcm-tgt-title").innerText()).toMatch(/select target to scan/i);
    expect((await page.locator(".tcm-tgt-step").innerText()).trim()).toMatch(/^1 of 2$/i);
    expect(await menuCard(menu, "full_tech").locator(".skirmish-hud-acc").count()).toBe(0);

    // A FULL-PAGE screenshot (never scroll — the Pixi canvas bbox-desync gotcha).
    await page.screenshot({ path: FULL_TECH_HUD_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[tech-full-hud] Full Tech pick 1 armed screenshot → ${FULL_TECH_HUD_SHOT}`);

    // 2. A mech beyond Sensors — walled (`out_of_sensors`), doesn't fire: the aim stays armed, no
    // lock opens, and the fold commits only on a real plan, so the attacker is still ready (-1).
    await page.mouse.click(farCell.x, farCell.y);
    await page.waitForTimeout(300);
    expect(await targetingBanner(page).count()).toBe(1);
    expect(firedCount(stack.world.resolveEncounter(ENCOUNTER).state as EncounterState)).toBe(-1);
    await expectReady(menu);

    // 3. Click the legal enemy — sub 1 FIRES immediately: `act_scan` resolves authoritatively (the
    // enemy's disclosure flips to "full") AND the server's AttackLock opens with ONE pick fired — the
    // Full action is charged on this opener, not deferred to a two-pick commit.
    await page.mouse.click(enemyACell.x, enemyACell.y);
    let after = await waitForServer(stack, (s) => s.combatants[ENEMY_A_ID]?.disclosure === "full");
    expect(after.combatants[ENEMY_A_ID]!.disclosure).toBe("full");
    expect(firedCount(after)).toBe(1);
    // The opener started the attacker's turn: the room folded `activate_unit` in front of it.
    await expectFolded();

    // The Full Tech card goes live off the synced lock: "1 of 2 fired", BACK locked, END FULL TECH.
    menu = await openCommandMenu(page, ATTACKER_ID);
    const live = menuCard(menu, "full_tech");
    await live.locator(".tcm-fulltech-progress").waitFor({ timeout: 5000 });
    await waitFor(async () => /1 of 2 fired/i.test((await live.locator(".tcm-fulltech-progress").textContent().catch(() => "")) ?? ""), "the live Full Tech card reads 1 of 2 fired", { timeoutMs: 5000 });
    expect(await live.locator(".tcm-back").getAttribute("aria-disabled")).toBe("true");
    expect((await live.locator(".tcm-stop-btn").innerText()).trim()).toMatch(/end full tech/i);

    // 4. Pick Scan AGAIN on the live card — the SAME option (RAW Core p.71: "may repeat the same
    // one"). The row is NOT disabled by any "already applied" affordance (the old stopgap's
    // per-option gray-out is gone) — clicking it arms pick 2 exactly like the first time.
    const scanAgain = menuRow(menu, "full_tech", "scan");
    expect(await scanAgain.getAttribute("aria-disabled")).toBeNull();
    await scanAgain.click();
    await waitFor(async () => /select target to scan/i.test((await page.locator(".tcm-tgt-title").innerText().catch(() => "")) ?? ""), "pick 2 (Scan) is armed", { timeoutMs: 5000 });
    await page.mouse.click(enemyBCell.x, enemyBCell.y);

    // Sub 2 FIRES: the second enemy's disclosure flips to "full" too, AND the lock auto-closes the
    // instant this second pick fires (`turn.attack` gone) — RAW's exactly-two-picks Full Tech.
    after = await waitForServer(stack, (s) => s.combatants[ENEMY_B_ID]?.disclosure === "full");
    expect(after.combatants[ENEMY_B_ID]!.disclosure).toBe("full");
    after = await waitForServer(stack, (s) => firedCount(s) === 0); // lock closed — no attack lock open anymore
    expect(firedCount(after)).toBe(0);

    // The closed lock ends targeting mode and the menu lands on Hack (the old chooser's COMPLETE
    // state has no menu twin; the landing is the menu's own "done" read).
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });
    await menuCard(menu, "hack").waitFor({ timeout: 8000 });

    // The once-per-turn `full_tech` counter is spent (R4's shared once-per-turn ledger).
    const turn = after.activation.turn as Extract<typeof after.activation.turn, { phase: "acting" }>;
    expect(turn.budget.actionUses?.full_tech).toBe(1);

    // 5. The WHOLE Full Tech row grays via the existing `usedUp`/`actionUses.full_tech` read — no
    // per-pick session state, just like Quick Tech's shared-counter grey (R4): the row is struck
    // and every option on its card is greyed.
    await expectFullTechStruck(menu);
    menu = await menuAction(page, ATTACKER_ID, ["Hack", "Full Tech"]);
    for (const id of ["scan", "lock_on", "invade", "bolster"]) {
      expect(await menuRow(menu, "full_tech", id).getAttribute("aria-disabled")).toBe("true");
    }

    // The dimmed state is server-authoritative (the synced `actionUses` ledger), not client-local —
    // it survives a genuine page reload, not just a fresh navigation.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    menu = await menuAction(page, ATTACKER_ID, ["Hack"]);
    await expectFullTechStruck(menu);

    await page.close();
  }, 45000);
  // `projects/token-command-menu.md` dev-feedback unit, item 4: Full Tech driven from the docked
  // command menu end to end. "Run both" arms the first pick into targeting mode with the second
  // queued; each board click fires one pick through the same `fireAt` intent path; the menu never
  // opens the sheet, and once both picks resolve it lands on Hack with Full Tech struck.
  test("the command menu's Run both fires both picks through targeting mode, with no sheet", async () => {
    const CELL = 40;
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, MENU_ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(MENU_ENCOUNTER).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const cellCenter = (cx: number, cy: number) => ({ x: wrap.x + view.x + cx * CELL + CELL / 2, y: wrap.y + view.y + cy * CELL + CELL / 2 });
    const server = (): EncounterState => stack.world.resolveEncounter(MENU_ENCOUNTER).state as EncounterState;
    const waitMenuServer = (pred: (s: EncounterState) => boolean) => waitForServer(stack, pred, { encounter: MENU_ENCOUNTER });

    // A single click on the GM-owned attacker selects it, and the menu shows the selection.
    const attacker = cellCenter(4, 4);
    await page.mouse.click(attacker.x, attacker.y);
    const menu = page.locator(".tcm-presence:not(.is-leaving) .tcm[role='dialog']");
    await menu.waitFor({ timeout: 15000 });
    const card = (screen: string) => menu.locator(`.tcm-card.is-active[data-screen='${screen}']`);
    const row = (screen: string, id: string) => card(screen).locator(`.tcm-row[data-row-id='${id}']`);
    await row("root", "hack").click();
    await row("hack", "full_tech").click();
    await card("full_tech").waitFor({ timeout: 8000 });
    // Pick Scan twice (Full Tech may repeat an option, Core p.71), then Run both.
    await row("full_tech", "scan").click();
    await row("full_tech", "scan").click();
    await row("full_tech", "__confirm").click();

    const banner = page.locator(".tcm-tgt-banner");
    await banner.waitFor({ timeout: 8000 });
    expect(await page.locator(".tcm-tgt-title").innerText()).toContain("SELECT TARGET TO SCAN");
    expect(await page.locator(".tcm-tgt-step").innerText()).toBe("1 OF 2");
    // Targeting mode keeps the menu docked; no sheet window opened (the old path armed the sheet's chooser).
    expect(await menu.getAttribute("class")).not.toContain("is-stowed");
    expect(await page.locator(".gms-window").filter({ hasText: `MECH · ${ATTACKER}` }).count()).toBe(0);
    expect(firedCount(server())).toBe(-1);

    // Pick 1: the enemy's disclosure flips and the Full Tech lock opens with one pick fired.
    const a = cellCenter(ENEMY_A_CELL.x, ENEMY_A_CELL.y);
    await page.mouse.click(a.x, a.y);
    let after = await waitMenuServer((s) => s.combatants[ENEMY_A_ID]?.disclosure === "full");
    expect(firedCount(after)).toBe(1);
    // The second pick is armed at once: targeting mode stays up for it.
    await page.waitForFunction(() => document.querySelector(".tcm-tgt-step")?.textContent === "2 of 2", undefined, { timeout: 8000 });

    // Pick 2: the lock closes at two picks, targeting mode ends, and the menu lands on Hack.
    const b = cellCenter(ENEMY_B_CELL.x, ENEMY_B_CELL.y);
    await page.mouse.click(b.x, b.y);
    after = await waitMenuServer((s) => s.combatants[ENEMY_B_ID]?.disclosure === "full");
    await waitMenuServer((s) => firedCount(s) === 0);
    const turn = server().activation.turn as Extract<EncounterState["activation"]["turn"], { phase: "acting" }>;
    expect(turn.budget.actionUses?.full_tech).toBe(1);
    await banner.waitFor({ state: "detached", timeout: 8000 });
    await card("hack").waitFor({ timeout: 8000 });
    await page.waitForFunction(
      () => document.querySelector(".tcm-card.is-active[data-screen='hack'] .tcm-row[data-row-id='full_tech']")?.classList.contains("is-used") ?? false,
      undefined,
      { timeout: 8000 },
    );
    expect(await menu.getAttribute("class")).not.toContain("is-stowed");
    expect(await page.locator(".gms-window").filter({ hasText: `MECH · ${ATTACKER}` }).count()).toBe(0);
    await page.close();
  }, 45000);
});
