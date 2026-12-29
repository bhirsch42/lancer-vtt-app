/**
 * Flow — **Quick Tech board-click targeting**, driven from the mech's docked **token command menu**
 * (`token-command-menu` Phase 4; the sheet's QUICK action grid and its `QuickTechChooser` are gone
 * for mechs): Hack → Quick Tech → an option arms targeting mode, and a click on a token fires it —
 * with no target `<select>` and no per-option session gray-out.
 *
 *   1. Hack → Quick Tech opens the Quick Tech card with the four option rows and **no target
 *      `<select>`**, no option struck, and nothing armed until an option is picked.
 *   2. Picking **Invade** (a tech-attack route) arms targeting mode ("Select target to invade") and
 *      renders the accuracy/difficulty stepper on the Quick Tech card.
 *   3. The board **dims** ineligible targets — a same-side ally (willing-ally-Invade deferral), an
 *      out-of-Sensors mech, and a tech-immune (Shut Down) mech — and a click on one does not fire:
 *      the aim stays armed (`techTargetReason`, the server wall mirrored client-side).
 *   4. Switching to **Scan** and clicking the legal in-Sensors enemy **fires** — `act_scan` resolves
 *      authoritatively and the target's `disclosure` flips to `"full"`.
 *   5. The whole Quick Tech action **grays together** — all four options share one RAW
 *      once-per-turn counter — via the existing `usedUp` ledger: every option row is greyed and the
 *      Quick Tech row struck, and the state **survives a page reload** (the ledger is
 *      server-authoritative, not client-local).
 *
 * ONE GM page drives ONE encounter with five placed weaponless mechs: the tech-armed **attacker**
 * (Sensors 10) at (4,4), a same-side **ally** at (12,4, distance 8 — legal range, walled only for
 * Invade), an opposite-side **enemy** at (13,4, distance 9 — the eventual legal Scan target), an
 * opposite-side **tech-immune** mech (Shut Down status — blocks all four options) at (14,4, distance
 * 10), and an opposite-side **far** mech at (22,4, distance 18 — beyond Sensors). The 2400px-wide
 * viewport centres the board clear of the menu at the canvas's top-left. The GM opens the
 * attacker's menu by clicking its token; canvas token clicks are OS-level mouse events at the
 * token's computed screen pixel.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  gridExtent,
  squareCell,
  SHUT_DOWN_STATUS,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { coreActionIdsFor } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, menuAction, menuCard, menuRow, openCommandMenu, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";
import type { Locator, Page } from "playwright-core";

const chrome = resolveChrome();
const ENCOUNTER = "tech-quick-arena";
const TECH_HUD_SHOT = `${shotDir()}/tech-quick-hud.png`;

const ATTACKER = "Tech One";
const ATTACKER_ID = "atk";
const ALLY = "Ally Two"; // same side — legal Sensors range, walled only for Invade (deferral)
const ENEMY = "Enemy Three"; // opposite side, in Sensors, not immune — the eventual legal Scan target
const ENEMY_ID = "enemy";
const IMMUNE = "ShutDown Four"; // opposite side, in Sensors, but Shut Down blocks all four options
const FAR = "Far Five"; // opposite side, beyond Sensors
/** The Quick Tech card's option rows, in order (`legalQuickTechOptions`). */
const QUICK_TECH_OPTIONS = ["scan", "lock_on", "invade", "bolster"] as const;

/** Cell spacing (see the file doc comment): the ally is legal range but walled for Invade, the enemy
 *  and immune sit inside Sensors (≤10), and FAR sits beyond it. */
const ALLY_CELL = { x: 12, y: 4 }; // distance 8
const ENEMY_CELL = { x: 13, y: 4 }; // distance 9
const IMMUNE_CELL = { x: 14, y: 4 }; // distance 10 — right at the Sensors boundary, still legal
const FAR_CELL = { x: 22, y: 4 }; // distance 18 — beyond Sensors

type MechArgs = { id: string; name: string; x: number; y: number; sensors?: number; allegiance: "pc" | "npc"; shutDown?: boolean };

/** A weaponless mech combatant (GM-controlled) carrying the frozen Sensors + allegiance Quick Tech needs. */
function mech({ id, name, x, y, sensors, allegiance, shutDown = false }: MechArgs): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      sensors, maxStructure: 4, maxStress: 4, weapons: [], allegiance, coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: shutDown ? [{ name: SHUT_DOWN_STATUS, expiry: { kind: "until_removed" } }] : [],
    pos: squareCell(x, y),
  };
}

/** A 26×12 square encounter: attacker (4,4) Sensors 10, ally/enemy/immune at distance 8/9/10, and a
 *  far mech at distance 18 — wide enough that FAR is genuinely beyond the attacker's Sensors. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Tech Quick Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 26, height: 12 })).state;
  const combatants = [
    mech({ id: ATTACKER_ID, name: ATTACKER, x: 4, y: 4, sensors: 10, allegiance: "pc" }),
    mech({ id: "ally", name: ALLY, x: ALLY_CELL.x, y: ALLY_CELL.y, allegiance: "pc" }),
    mech({ id: ENEMY_ID, name: ENEMY, x: ENEMY_CELL.x, y: ENEMY_CELL.y, allegiance: "npc" }),
    mech({ id: "immune", name: IMMUNE, x: IMMUNE_CELL.x, y: IMMUNE_CELL.y, allegiance: "npc", shutDown: true }),
    mech({ id: "far", name: FAR, x: FAR_CELL.x, y: FAR_CELL.y, allegiance: "npc" }),
  ];
  for (const c of combatants) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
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

describe.skipIf(chrome === null)("COMBAT.app Quick Tech board-click targeting (tech-board-targeting Phase 4)", () => {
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
   * Drive to the combat surface as the GM (who controls every mech). The attacker's command menu
   * opens by clicking its token ({@link openCommandMenu}); no sheet window is opened, since it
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
   *  and its menu's turn line reads READY. The test's first action starts its turn through the
   *  pre-activation fold, which the GM applies to its own GM-owned units. */
  async function expectReady(menu: Locator): Promise<void> {
    await waitForServer(stack, (s) => s.activation.turn.phase !== "acting" && !s.activation.activated.includes(ATTACKER_ID));
    expect(((await menu.locator(".tcm-turn-line").textContent()) ?? "").trim()).toBe("READY");
  }

  /** The first action folded `activate_unit`: the unit is now the one acting. */
  async function expectFolded(): Promise<void> {
    await waitForServer(stack, (s) => s.activation.turn.phase === "acting" && s.activation.turn.actor === ATTACKER_ID);
  }

  /** The four Quick Tech option rows, all greyed by the shared once-per-turn counter, on the Quick Tech
   *  card; and the Quick Tech row struck on the Hack card. */
  async function expectQuickTechSpent(page: Page): Promise<void> {
    let menu = await menuAction(page, ATTACKER_ID, ["Hack", "Quick Tech"]);
    const options = menuCard(menu, "quick_tech").locator(".tcm-row");
    await waitFor(async () => (await options.count()) === 4, "the Quick Tech card lists its four options", { timeoutMs: 8000 });
    for (const id of QUICK_TECH_OPTIONS) {
      expect(await menuRow(menu, "quick_tech", id).getAttribute("aria-disabled")).toBe("true");
    }
    menu = await menuAction(page, ATTACKER_ID, ["Hack"]);
    await waitFor(async () => ((await menuRow(menu, "hack", "quick_tech").getAttribute("class")) ?? "").includes("is-used"), "Quick Tech is struck on the Hack card", { timeoutMs: 10000 });
  }

  test("arm an option, click a token on the board — no target SELECT, no per-option gray-out, ineligible targets dim, and the whole action grays (surviving reload)", async () => {
    const { page, cellCenter } = await openBoard();
    const shown = await openCommandMenu(page, ATTACKER_ID);
    await expectReady(shown);
    const allyCell = cellCenter(ALLY_CELL.x, ALLY_CELL.y);
    const farCell = cellCenter(FAR_CELL.x, FAR_CELL.y);
    const immuneCell = cellCenter(IMMUNE_CELL.x, IMMUNE_CELL.y);
    const enemyCell = cellCenter(ENEMY_CELL.x, ENEMY_CELL.y);

    // Hack → Quick Tech: the option card.
    let menu = await menuAction(page, ATTACKER_ID, ["Hack", "Quick Tech"]);
    const card = menuCard(menu, "quick_tech");
    await card.waitFor({ timeout: 10000 });

    // 1. Just the four option rows (window: they rendered), no target SELECT anywhere, no option
    // struck before anything fired (the per-option gray-out is gone), and nothing armed yet (no
    // targeting banner until an option is picked).
    const rows = card.locator(".tcm-row");
    expect(await rows.count()).toBe(4);
    expect(await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rowId))).toEqual([...QUICK_TECH_OPTIONS]);
    expect(await card.locator("select").count()).toBe(0);
    expect(await card.locator(".tcm-row.is-used").count()).toBe(0);
    expect(await targetingBanner(page).count()).toBe(0);

    // 2. Pick Invade (a tech-attack route): targeting mode arms, and its accuracy/difficulty stepper
    // renders on the Quick Tech card.
    menu = await menuAction(page, ATTACKER_ID, ["Hack", "Quick Tech", "invade"]);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    expect(await page.locator(".tcm-tgt-title").innerText()).toMatch(/select target to invade/i);
    menu = await openCommandMenu(page, ATTACKER_ID);
    await menuCard(menu, "quick_tech").locator(".skirmish-hud-acc").waitFor({ timeout: 5000 });

    // A FULL-PAGE screenshot (not an element/locator screenshot, and no explicit
    // `scrollIntoViewIfNeeded`): an element screenshot's implicit auto-scroll desyncs the Pixi
    // canvas's rendered token positions from a freshly-read `.combat-stage-wrap` bounding box. Every
    // board click below relies on `cellCenter` staying valid, so nothing here may scroll the page.
    await page.screenshot({ path: TECH_HUD_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[tech-quick-hud] Quick Tech card with Invade armed screenshot → ${TECH_HUD_SHOT}`);

    // 3a. A same-side ally, clicked while Invade is armed — the willing-ally-Invade deferral walls
    // it client-side; the click is swallowed (`handleSelect`'s hard-disable), the aim stays armed.
    await page.mouse.click(allyCell.x, allyCell.y);
    await page.waitForTimeout(300); // let a (wrongly) fired attack have time to disarm, if it did
    expect(await targetingBanner(page).count()).toBe(1);

    // 3b. A mech beyond Sensors — walled (`out_of_sensors`), doesn't fire.
    await page.mouse.click(farCell.x, farCell.y);
    await page.waitForTimeout(300);
    expect(await targetingBanner(page).count()).toBe(1);

    // 3c. A tech-immune (Shut Down) mech — walled (`tech_immune`, Shut Down blocks ALL four options,
    // Invade included), doesn't fire.
    await page.mouse.click(immuneCell.x, immuneCell.y);
    await page.waitForTimeout(300);
    expect(await targetingBanner(page).count()).toBe(1);

    // 4. Switch to Scan (re-arms the aim's option — no need to disarm Invade first) and click the
    // legal in-Sensors enemy — FIRES. No dropdown anywhere in this flow.
    await menuAction(page, ATTACKER_ID, ["Hack", "Quick Tech", "scan"]);
    await waitFor(async () => /select target to scan/i.test((await page.locator(".tcm-tgt-title").innerText().catch(() => "")) ?? ""), "Scan is the armed option", { timeoutMs: 5000 });
    await page.mouse.click(enemyCell.x, enemyCell.y);
    await targetingBanner(page).waitFor({ state: "detached", timeout: 10000 });
    // The shot started the attacker's turn: the room folded `activate_unit` in front of it.
    await expectFolded();

    // AUTHORITATIVE outcome: `act_scan` resolved server-side — the enemy's disclosure flips to "full"
    // and the once-per-turn `quick_tech` counter is spent.
    const after = await waitForServer(stack, (s) => s.combatants[ENEMY_ID]?.disclosure === "full");
    expect(after.combatants[ENEMY_ID]!.disclosure).toBe("full");
    const turn = after.activation.turn as Extract<typeof after.activation.turn, { phase: "acting" }>;
    expect(turn.budget.actionUses?.quick_tech).toBe(1);

    // 5. The WHOLE Quick Tech action grays (all four options share the one counter) — no per-option
    // session state, just the shared `usedUp` read: every option row is greyed and the Quick Tech
    // row is struck.
    await expectQuickTechSpent(page);

    // The dimmed state is server-authoritative (the synced `actionUses` ledger), not client-local —
    // it survives a genuine page reload, not just a fresh navigation.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await expectQuickTechSpent(page);

    await page.close();
  }, 45000);
});
