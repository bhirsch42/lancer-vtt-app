/**
 * Flow — **a round header "to act" row selects its unit AND pans the camera to it**
 * (`turn-state-on-the-map` 1.5, Decision 4 Q2). The GM's NEXT ROUND tab reads `{n} TO ACT` while
 * units still owe turns; clicking it lists them. A unit named there may sit anywhere on the board,
 * including well outside the viewport, or not on the board at all. A row selects the unit (its unit
 * panel shows it, and END TURN is on its menu; `projects/unit-panel.md` Phase 3) and pans the map
 * so the unit is actually visible. This was the TURN rail chip's double-click until the rail was retired
 * (`decisions/0190`); the file keeps its name.
 *
 * Seeds a 16×12 board with ONE placed mech pinned at a far corner (1,1) — deliberately far from the
 * board's centred initial view, so a genuine pan is a large, unambiguous pixel delta, not noise — plus
 * one UNPLACED hostile (`pos: null`; it still owes a turn, which is why the list is the only PLAY
 * route to it). It asserts:
 *
 *   - opening the list moves nothing (the camera stays put), and it lists both units;
 *   - clicking the mech's row selects it (the unit panel shows it) AND re-centres the live
 *     board view so the mech's rendered position lands at the canvas centre (read via the
 *     `__combatBoardDebug.getTokenScreenPos` test hook — no visual eyeballing needed);
 *   - clicking the UNPLACED hostile's row still selects it, and the
 *     camera pan is a no-op (no board position to pan to) — the view stays exactly where it was.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome()` → null).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, nextRoundTab, roundReadout, unitPanel } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "chip-focus-fight";
const ENCOUNTER_NAME = "Chip Focus Drill";
const CELL = 40;
const MECH_NAME = "Corner Lancer";
const MECH_ID = "cornermech";
const HOSTILE_NAME = "Backline Ghost";
const HOSTILE_ID = "unplaced-hostile";
// Deliberately a far corner of the 16×12 board (not near the centre) so the pre-pan screen position is
// well clear of the canvas centre — the pan the flow proves is a large, unambiguous delta.
const MECH_CELL = squareCell(1, 1);

/** A Size-1 GM-controlled mech, placed in a far corner. */
function cornerMech(): Combatant {
  return {
    id: MECH_ID,
    kind: "mech",
    name: MECH_NAME,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: MECH_CELL,
    controllerSlotId: null,
  };
}

/** A GM-owned NPC that owes a turn (the able-unacted pool ignores placement) but was never deployed
 *  to the board (`pos: null`) — the no-op-pan edge case. */
function unplacedHostile(): Combatant {
  return {
    id: HOSTILE_ID,
    kind: "npc",
    name: HOSTILE_NAME,
    base: { maxHp: 8, armor: 1, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc" },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** A 16×12 square encounter seeded with the placed mech + the unplaced hostile. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: cornerMech() })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: unplacedHostile() })).state;
  return s;
}

/** The unit the unit panel shows (the selection's card), or `null` with nothing selected. */
function panelUnit(page: Page): Promise<string | null> {
  return unitPanel(page).getAttribute("data-unit-id", { timeout: 200 }).catch(() => null);
}

/** The mech token's LIVE rendered top-left, canvas-relative CSS px, off `__combatBoardDebug`'s test hook. */
async function mechScreenPos(page: Page): Promise<{ x: number; y: number } | null> {
  return page.evaluate((id) => window.__combatBoardDebug?.getTokenScreenPos(id) ?? null, MECH_ID);
}

/** Waits two animation frames before a "the camera did NOT move" read.
 *
 * A pan is never applied synchronously in the click handler: a "to act" row's `findUnit`
 * (`CombatApp.tsx`) calls `focusOnCombatant`, which only sets `focusPoint` state; the actual
 * `boardHandle.setView(...)` call lands two passive-effect passes later, chained through
 * `CombatStage.tsx` (`focusPoint` → an intermediate effect → `setView`). Nothing here guarantees
 * those effects have run in the same JS turn as the click. The two negative assertions below
 * (opening the list must not pan; an unplaced unit's row must not pan) only read the right
 * answer today because `mechScreenPos`'s own `page.evaluate()` is itself a CDP round-trip, which
 * incidentally gives React enough time to flush — an accident of latency, not a guarantee. This
 * makes the window explicit instead: two `requestAnimationFrame` ticks is enough for both chained
 * effects (each a browser paint apart) to have committed, so a hypothetical regression that made
 * either path pan asynchronously would show up here rather than racing past a still-mid-flight read. */
async function settleRenderFrames(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

/** Open the GM's "to act" list from the NEXT ROUND tab (it reads `{n} TO ACT` mid-round). */
async function openToAct(page: Page) {
  const tab = nextRoundTab(page);
  await tab.waitFor({ timeout: 8000 });
  expect(await tab.innerText()).toContain("TO ACT");
  await tab.click();
  const list = page.getByTestId("round-header-toact");
  await list.waitFor({ timeout: 8000 });
  return list;
}

describe.skipIf(chrome === null)("COMBAT.app round header to-act row opens the inspector + pans the camera", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("a placed unit's to-act row selects it and centres the camera on it; opening the list moves nothing", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER_ID);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY default
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    await waitFor(async () => (await mechScreenPos(page)) !== null, "mech screen position available");

    const canvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
    if (!canvas) throw new Error("combat canvas not found");
    // Sanity: the corner mech starts well clear of the canvas centre (proves there's a real pan to make).
    const before = await mechScreenPos(page);
    if (!before) throw new Error("mech screen position unavailable before focus");
    const centerDistBefore = Math.hypot(before.x + CELL / 2 - canvas.width / 2, before.y + CELL / 2 - canvas.height / 2);
    expect(centerDistBefore).toBeGreaterThan(150);

    // ── opening the list: both units listed — no selection, no camera move ───────────────────────
    const list = await openToAct(page);
    expect(await list.locator("[role='menuitem']").count()).toBe(2);
    expect(await panelUnit(page)).toBeNull();
    // Establish the window this negative needs — see `settleRenderFrames`'s docblock.
    await settleRenderFrames(page);
    expect(await mechScreenPos(page)).toEqual(before);

    // ── the mech's row: selects it (its unit panel shows it) AND pans the camera to centre it ─────
    await list.locator(`[data-combatant-id="${MECH_ID}"]`).click();
    await waitFor(async () => (await panelUnit(page)) === MECH_ID, "the mech's unit panel shows");

    // A Size-1 token's rendered anchor is its footprint's min-corner (`footprintBox`'s odd/even rule);
    // centring the footprint puts that corner half a cell up-left of the canvas centre.
    const expected = { x: Math.round(canvas.width / 2 - CELL / 2), y: Math.round(canvas.height / 2 - CELL / 2) };
    await waitFor(async () => {
      const pos = await mechScreenPos(page);
      return pos !== null && Math.abs(pos.x - expected.x) <= 2 && Math.abs(pos.y - expected.y) <= 2;
    }, "camera pans to centre the mech token");

    await page.close();
  }, 30000);

  test("the unplaced unit's to-act row selects it but leaves the camera untouched (no board position to pan to)", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER_ID);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await roundReadout(page).waitFor({ timeout: 8000 });
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    await waitFor(async () => (await mechScreenPos(page)) !== null, "mech screen position available");

    const before = await mechScreenPos(page); // the PLACED mech's pos — the no-op-pan witness

    const list = await openToAct(page);
    await list.locator(`[data-combatant-id="${HOSTILE_ID}"]`).click();

    await waitFor(async () => (await panelUnit(page)) === HOSTILE_ID, "the hostile's unit panel shows");

    // The camera never moved: the placed mech's screen position is unchanged (an unplaced unit's
    // `focusOnCombatant` bails on `!c.pos` before ever calling `setView`).
    // Establish the window this negative needs — see `settleRenderFrames`'s docblock.
    await settleRenderFrames(page);
    expect(await mechScreenPos(page)).toEqual(before);

    await page.close();
  }, 30000);
});
