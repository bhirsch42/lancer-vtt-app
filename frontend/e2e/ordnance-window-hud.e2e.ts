/**
 * Flow — the **ORDNANCE window, shown on the command menu's Skirmish mounts BEFORE the click**
 * (`action-ordering-audit` 3.2; `chooserClassify.ts`'s verdict, read by `commandMenu.ts`'s mount
 * rows since `token-command-menu` Phase 4 retired the mech sheet's `SkirmishChooser`).
 *
 * THE DEFECT. An Ordnance weapon (RAW Core p.105 — "can only be fired before the user moves or
 * takes any other actions on their turn, excepting PROTOCOLS") is walled by the server. The browser
 * did not *show* it: the Howitzer card read as armable, the player clicked it, picked a target, and
 * the attack came back rejected. It should read as unavailable **before** the click, disabled and
 * annotated, mirroring the server wall — the shipped Patch-option precedent (`choosers.tsx`).
 *
 * **WHY THIS IS A BROWSER FLOW AND NOT A UNIT TEST.** The verdict is already unit-proven twice
 * (`combatWindowsChoosers.test.ts` drives the classifier; `ordnanceWindow.render.test.tsx` mounts
 * the sheet chooser under happy-dom). Neither tier answers the question this project was burned by
 * twice — `granted-action-usage-limits` P3 and `cf502b62` each shipped a correctly-derived
 * descriptor field that **no render site read at all**. This flow drives the real Chrome, the real
 * `/combat/$id` surface, and the real command menu (Attack → Skirmish) the player actually
 * touches, over a real backend whose authoritative budget is read back and asserted.
 *
 * TWO ENCOUNTERS, both a real `deployMech`-seeded Everest carrying a real `mw_howitzer` (GMS Heavy:
 * ARCING / INACCURATE / LOADING / **ORDNANCE**) in a Heavy mount beside a real `mw_assault_rifle`
 * with no Ordnance tag, both pre-ACTIVATED, both with the token ending at (4,4):
 *
 *   - **`ordnance-open`** — nothing spent. BOTH mount rows are enabled, and clicking the Howitzer's
 *     really ARMS it (targeting mode, the fire card's Howitzer row selected / `aria-pressed`).
 *   - **`ordnance-spent`** — one real space of `move_token` AFTER `activate_unit`, i.e. the gesture
 *     the developer actually made. The Howitzer's row is disabled (`aria-disabled`) with a reason,
 *     and clicking it no longer arms anything — while the Assault Rifle's row on the SAME card is
 *     still enabled and still arms.
 *
 * **The hollow-negative discipline** (`CLAUDE.md`, assertion-race shape (c)). "The Howitzer is not
 * clickable" is an ABSENCE, so each case establishes its window with positives first: the Skirmish
 * card is genuinely open with exactly two named mount rows, and the *other* row is enabled. Only
 * then is the Howitzer's absence read — as the absence of what an enabled row actually does (a
 * forced click opens no targeting mode and leaves the menu on its card, read after React has
 * committed), never the absence of a word chosen to describe the defect; the rifle's row then arms
 * on the same gesture. The `ordnance-open` case is the paired opposite that rules out "the row is
 * simply always dead".
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { firePanel, gotoStage, loginAsGm, menuAction, menuCard, targetingBanner } from "./steps";

const chrome = resolveChrome();

const OPEN_ENCOUNTER = "ordnance-open";
const SPENT_ENCOUNTER = "ordnance-spent";
const EVEREST = "mf_standard_pattern_i_everest";
const OPEN_MECH_NAME = "Ordnance Open";
const SPENT_MECH_NAME = "Ordnance Spent";
/** The real GMS Heavy cannon the whole project was reported against. */
const ORDNANCE_NAME = "Howitzer";
/** Its no-Ordnance neighbour on the same mech — the control card in every pair below. */
const PLAIN_NAME = "Assault Rifle";
const MOUNTS = [
  { type: "Heavy", slots: [{ weaponId: "mw_howitzer" }] },
  { type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] },
];

function everestPilot(mechName: string): PilotData {
  return {
    id: "p1",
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
    mechs: [{ id: "m1", name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: MOUNTS }] }],
    owner: "gm",
  };
}

/**
 * A 12×12 square encounter with one real, placed, ACTIVATED Everest carrying the Howitzer + the
 * rifle. `spendMove` decides which side of the window the fixture sits on: false leaves the turn
 * virgin; true drives one real `move_token` AFTER `activate_unit`, which is what closes the
 * cost-keyed window (`TurnBudget.spent.move`). Both land the token on (4,4), so the one
 * double-click coordinate below is shared.
 */
function seededEncounter(args: { id: string; title: string; mechName: string; spendMove: boolean }): EncounterState {
  const { id, title, mechName, spendMove } = args;
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: everestPilot(mechName), mechIdx: 0, compendium, combatantId: "atk" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  // Pre-activation placement is free (no turn ⇒ unconstrained), so the spent fixture starts one
  // space short and pays for the last step out of its real movement budget.
  const start = spendMove ? { grid: "square" as const, x: 3, y: 4 } : { grid: "square" as const, x: 4, y: 4 };
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: start })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  if (spendMove) {
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: 4, y: 4 } })).state;
  }
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app Ordnance window greying (ordnance-window-hud)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [OPEN_ENCOUNTER]: { snapshot: { state: seededEncounter({ id: OPEN_ENCOUNTER, title: "Ordnance Open", mechName: OPEN_MECH_NAME, spendMove: false }) } },
        [SPENT_ENCOUNTER]: { snapshot: { state: seededEncounter({ id: SPENT_ENCOUNTER, title: "Ordnance Spent", mechName: SPENT_MECH_NAME, spendMove: true }) } },
      },
    });
  }, 120000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Drive to a combat surface as the GM and open the mech's command menu on its Skirmish card
   * (Attack → Skirmish): the mount rows the player picks from. Both seeds leave the Everest ACTIVE,
   * so its menu shows unasked. Wide: the docked menu covers the canvas top-left. No sheet window
   * opens (it would cover the board beside the menu).
   */
  async function openSkirmishCard(encounterId: string, boardTitle: string) {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, encounterId);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    const menu = await menuAction(page, "atk", ["Attack", "Skirmish"]);
    const card = menuCard(menu, "skirmish");
    await card.waitFor({ timeout: 8000 });
    const mountRow = (weapon: string) => card.locator(".tcm-row.is-mount").filter({ has: page.locator(".tcm-weapon .tcm-label", { hasText: weapon }) });
    return { page, menu, card, mountRow };
  }

  /** Let React commit whatever a click set (two animation frames), so an absence read after it is measured, not raced. */
  const settleFrames = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

  test("virgin turn: the Howitzer's mount is armable and really ARMS on click, exactly like the rifle beside it", async () => {
    const { page, card, mountRow } = await openSkirmishCard(OPEN_ENCOUNTER, "Ordnance Open");

    // The authoritative server budget agrees the window is open — nothing spent this turn.
    const turn = stack.world.resolveEncounter(OPEN_ENCOUNTER).state.activation.turn;
    expect(turn.phase === "acting" && (turn.budget.spent?.move ?? 0)).toBe(0);

    // The window: a genuinely open Skirmish card with both real mount rows mounted.
    expect(await card.locator(".tcm-row.is-mount").count()).toBe(2);
    const ordnance = mountRow(ORDNANCE_NAME);
    const plain = mountRow(PLAIN_NAME);
    expect(await ordnance.count()).toBe(1);
    expect(await plain.count()).toBe(1);

    // Both enabled (no reason line), and the Ordnance row carries its real damage line.
    expect(await ordnance.getAttribute("aria-disabled")).toBeNull();
    expect(await plain.getAttribute("aria-disabled")).toBeNull();
    // `.is-reach` is the hostiles-in-reach count every live mount row carries since bb13dd2e (command-menu-sections), not a reason line.
    expect(await ordnance.locator(".tcm-sub:not(.is-reach)").count()).toBe(0);
    expect(((await ordnance.locator(".tcm-stats > span").last().textContent()) ?? "").trim()).toBe("2d6 EXP");

    // …and it genuinely arms: targeting mode opens with the Howitzer the selected weapon. This is
    // the positive the SPENT case's absence is measured against.
    expect(await targetingBanner(page).count()).toBe(0);
    await ordnance.click();
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const selected = firePanel(page).locator(".tcm-row.is-weapon.is-selected");
    await selected.waitFor({ timeout: 8000 });
    expect(((await selected.locator(".tcm-label").textContent()) ?? "").trim()).toBe(ORDNANCE_NAME);
    expect(await selected.getAttribute("aria-pressed")).toBe("true");

    await page.close();
  }, 45000);

  test("after one real space of movement the Howitzer's mount is DISABLED + annotated and no longer arms; the rifle on the same card still does", async () => {
    const { page, menu, card, mountRow } = await openSkirmishCard(SPENT_ENCOUNTER, "Ordnance Spent");

    // The server-side fact the greying is mirroring: movement was really spent, and the Full/Quick
    // action budget is untouched — so nothing but the Ordnance window can explain a greyed row.
    const turn = stack.world.resolveEncounter(SPENT_ENCOUNTER).state.activation.turn;
    expect(turn.phase === "acting" && (turn.budget.spent?.move ?? 0)).toBe(1);
    expect(turn.phase === "acting" && turn.budget.actions).toBe(2);

    // The window, established with positives before any absence is read.
    expect(await card.locator(".tcm-row.is-mount").count()).toBe(2);
    const ordnance = mountRow(ORDNANCE_NAME);
    const plain = mountRow(PLAIN_NAME);
    expect(await ordnance.count()).toBe(1);
    expect(await plain.count()).toBe(1);
    expect(await plain.getAttribute("aria-disabled")).toBeNull();
    expect(await plain.locator(".tcm-sub:not(.is-reach)").count()).toBe(0); // see the virgin-turn test on `.is-reach`

    // The Ordnance row is greyed and annotated: disabled, its reason in the title and on a reason
    // line (the reason's wording is not pinned while the menu's disabled-reason copy is under review).
    expect(await ordnance.getAttribute("aria-disabled")).toBe("true");
    expect(((await ordnance.getAttribute("title")) ?? "").length).toBeGreaterThan(0);
    expect(await ordnance.locator(".tcm-sub:not(.is-reach)").count()).toBe(1);

    // The absence, asserted as the absence of what a live row DOES (arm targeting mode), not the
    // absence of a word: a forced click leaves no banner and the menu on its Skirmish card.
    await ordnance.click({ force: true });
    await settleFrames(page);
    expect(await targetingBanner(page).count()).toBe(0);
    expect(await menuCard(menu, "skirmish").count()).toBe(1);

    // The rifle on the same card is live AND provably arms — the same gesture, the positive.
    await plain.click();
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const selected = firePanel(page).locator(".tcm-row.is-weapon.is-selected");
    await selected.waitFor({ timeout: 8000 });
    expect(((await selected.locator(".tcm-label").textContent()) ?? "").trim()).toBe(PLAIN_NAME);
    expect(await firePanel(page).locator(".tcm-row.is-weapon").filter({ hasText: ORDNANCE_NAME }).count()).toBe(0);

    await page.close();
  }, 45000);
});
