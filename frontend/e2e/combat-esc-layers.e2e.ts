/**
 * Flow — **COMBAT.app's one Esc route** (`decisions/0189`, `board-modes-and-esc`). Esc walks fixed
 * layers, top first, and each press does exactly one thing. The pure ordering is unit-tested
 * (`escLayers.test.ts`) and the wiring flow-tested (`combatEscLayers.flow.test.tsx`); this flow
 * proves the real app in a real browser:
 *
 *   - **Layers, not recency.** Arm Bravo's Skirmish, then open the Map key. Esc disarms the aim
 *     (layer 3, even though a window opened after it), then steps Bravo's menu back to its root
 *     (layer 4, one screen a press). Expand Bravo's unit panel into its sheet: Esc collapses it
 *     (layer 5, opened most recently), then closes the Map key, then deselects (the floor).
 *   - **Layer 0.** Esc in the GM ruling palette's reason field cancels the ruling and nothing else:
 *     the sheet it lives in stays open.
 *   - **Layer 2 (gestures).** Esc mid-polyline drops it (nothing reaches the server) and Draw stays
 *     armed; Esc mid token drag snaps the token back and the server position is unchanged. Each
 *     carries a positive control: the same gesture without Esc does commit.
 *   - **Layer 1.** Esc closes the round header's "to act" list, and only that (the room switcher that
 *     used to prove this retired with COMBAT's top bar, `website-shell` 4.3).
 *   - **Layer 6.** Esc with an annotation's inspector open deselects it and nothing else: the
 *     selected unit's command menu stays.
 *
 * Phase 7's board rules close the file (the fire test last: it activates Alpha, which the earlier
 * tests' menu arming must not meet):
 *
 *   - **An empty-board click mid-aim never deselects:** the menu and the fire card stay.
 *   - **A stationary right-click on the board disarms** the armed thing; one over a window does not.
 *   - **The tool rail (`board-tool-rail` 3.2):** with Draw armed from the rail and its colour strip
 *     open, one Esc disarms Draw and closes the strip; arming Draw from the rail disarms an armed
 *     Skirmish.
 *   - **One armed thing:** arming an area attack disarms Draw, so an empty-cell click goes to the
 *     attack's commit (the aim is consumed, no stroke is started) instead of drawing.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, waitForAppBoot } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { polylineAnnotationCommand } from "../src/routes/home/combatDrawing";
import { armPen, armRailTool, boardCellPoint, commandMenu, firePanel, gmTray, loginAsGm, mapKey, menuAction, menuCard, nextRoundTab, openCombat, openCommandMenu, openMapKey, openUnitSheet, railTool, roundReadout, targetingBanner, tokenPoint, unitSheet, setBoardMode } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "esc-layers";
const ALPHA_CELL = { x: 18, y: 2 } as const;
const BRAVO_CELL = { x: 19, y: 9 } as const;
const BRAVO_WEAPON = { id: "mw_pistol", name: "Pistol" } as const;
/** Alpha's area weapon (Blast 1, Range 10), for the one-armed-thing test. */
const ALPHA_AREA_WEAPON = { id: "mw_missile_rack", name: "Missile Rack" } as const;
/** A seeded GM stroke across row 5 (world px, cell centres), for the layer-6 test. */
const SEEDED_STROKE = [{ x: 4 * 40 + 20, y: 5 * 40 + 20 }, { x: 8 * 40 + 20, y: 5 * 40 + 20 }];

function pilot(weaponId: string): PilotData {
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
    mechs: [
      {
        id: "m1",
        name: "Everest One",
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Flex", slots: [{ weaponId }] }] }],
      },
    ],
    owner: "gm",
  };
}

/** A 20×12 square encounter with two placed Everests, Alpha and Bravo, on the far-right columns. */
function twoUnitEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Esc Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 20, height: 12 })).state;
  const units = [
    ["c1", "Alpha", ALPHA_CELL, ALPHA_AREA_WEAPON.id],
    ["c2", "Bravo", BRAVO_CELL, BRAVO_WEAPON.id],
  ] as const;
  for (const [id, name, cell, weaponId] of units) {
    const d = deployMech({ actorId: "gm", pilot: pilot(weaponId), mechIdx: 0, compendium, combatantId: id });
    if (!d.ok) throw new Error(d.error);
    s = unwrap(applyEncounter(s, d.value)).state;
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: id, to: { grid: "square", x: cell.x, y: cell.y } })).state;
    s = unwrap(applyEncounter(s, { type: "set_combatant_name", actorId: "gm", combatantId: id, name })).state;
  }
  const stroke = polylineAnnotationCommand({ actorId: "gm", color: "green", points: SEEDED_STROKE, id: "seeded-stroke" });
  if (!stroke) throw new Error("seeded stroke has too few points");
  s = unwrap(applyEncounter(s, stroke)).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app — Esc walks fixed layers (decisions/0189)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: twoUnitEncounter() } } } });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** A fresh page, logged in as the GM, on the board in PLAY. */
  async function open(): Promise<Page> {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    // No centring sleep: every board point below comes from `boardCellPoint` / `tokenPoint`, which wait for a still camera.
    await openCombat(page, stack, { encounterId: ENCOUNTER_ID, boardDebug: true, settleMs: 0 });
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");
    return page;
  }

  // The Map key: a layer-5 member like a window (`MapKeyPanel.tsx`).
  const legend = (page: Page) => mapKey(page);

  /**
   * A window a press wrongly closed stays in the DOM through its exit motion (`WindowFrame`'s 160ms
   * under `AnimatePresence`), so a "the other windows stayed" count waits this long after the press.
   */
  const EXIT_MOTION_MS = 200;

  /**
   * Press Esc from the page body, so the press reaches the root listener rather than a focused row.
   * `window` holds the negative window ({@link EXIT_MOTION_MS}) for a press followed by an
   * "everything else stayed" read; a press followed only by a poll on its own effect skips it.
   */
  async function escFromBody(page: Page, opts: { window: boolean }): Promise<void> {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Escape");
    if (opts.window) await page.waitForTimeout(EXIT_MOTION_MS);
  }

  test("Esc disarms, steps the menu back, collapses the unit sheet opened last, closes the Map key, then deselects", async () => {
    const page = await open();

    await menuAction(page, "c2", ["Attack", "Skirmish", BRAVO_WEAPON.name]);
    await targetingBanner(page).waitFor({ timeout: 10000 });

    // A layer-5 member opened after the aim (a board double-click would be read as a shot, so the Map key).
    await openMapKey(page);
    expect(await targetingBanner(page).count()).toBe(1); // opening a window leaves the aim armed

    // Esc #1 — layer 3: the aim disarms, the Map key stays.
    await escFromBody(page, { window: true });
    await targetingBanner(page).waitFor({ state: "detached", timeout: 5000 });
    expect(await legend(page).count()).toBe(1);

    // Esc #2–#4 — layer 4: Bravo's menu steps back from the fire card to its root, one screen a press.
    for (const screen of ["skirmish", "attack", "root"]) {
      await escFromBody(page, { window: true });
      await menuCard(commandMenu(page, "c2"), screen).waitFor({ timeout: 5000 });
      expect(await legend(page).count()).toBe(1);
    }

    // Bravo's panel expands into its sheet: a layer-5 member, the most recent.
    await page.locator(".uic-expand").click();
    await unitSheet(page).waitFor({ timeout: 5000 });

    // Esc #5 — layer 5, most recent: the sheet collapses; the Map key and the selection stay.
    await escFromBody(page, { window: true });
    expect(await unitSheet(page).count()).toBe(0);
    expect(await legend(page).count()).toBe(1);
    expect(await commandMenu(page, "c2").count()).toBe(1);

    // Esc #6 — the Map key.
    await escFromBody(page, { window: false });
    await legend(page).first().waitFor({ state: "detached", timeout: 5000 });

    // Esc #7 — the selection floor: the menu goes with it.
    await escFromBody(page, { window: false });
    await commandMenu(page, "c2").waitFor({ state: "detached", timeout: 5000 });
    await page.close();
  }, 45000);

  test("Esc in the ruling palette's reason field cancels the ruling and keeps the sheet open", async () => {
    const page = await open();

    const alpha = await openUnitSheet(page, "c1");
    // The RULE tray is part of its window and registers no Esc layer of its own (6.5).
    await gmTray(alpha, "RULE");
    await alpha.locator(".unit-sheet-rulings").first().waitFor({ timeout: 15000 });

    await alpha.locator(".unit-sheet-ruling-preset").first().click();
    const reason = alpha.locator(".unit-sheet-ruling-reason");
    await reason.waitFor({ timeout: 5000 });
    await reason.focus();
    await page.keyboard.press("Escape");

    await reason.waitFor({ state: "detached", timeout: 5000 }); // the field's own cancel ran
    await page.waitForTimeout(200);
    expect(await alpha.count()).toBe(1); // and the press went no further
    await page.close();
  }, 30000);

  const annotationCount = () => Object.keys(stack.world.resolveEncounter(ENCOUNTER_ID).state.annotations ?? {}).length;
  // The rail's Pen, armed in Polygon (the old Line tool) by `armPen`.
  const lineButton = (page: Page) => railTool(page, "pen");

  /**
   * The first empty cell whose centre shows bare board (the Pixi canvas), not a window, the docked
   * menu or targeting mode's panel — so a click there is a board click.
   */
  async function bareBoardPoint(page: Page): Promise<{ x: number; y: number }> {
    const occupied = new Set([`${ALPHA_CELL.x},${ALPHA_CELL.y}`, `${BRAVO_CELL.x},${BRAVO_CELL.y}`]);
    const cells = Array.from({ length: 20 * 12 }, (_, i) => ({ x: 19 - (i % 20), y: 11 - Math.floor(i / 20) })).filter((c) => !occupied.has(`${c.x},${c.y}`) && c.y !== 5);
    for (const cell of cells) {
      const p = await boardCellPoint(page, cell);
      const bare = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.parentElement?.classList.contains("combat-stage-pixi-host") ?? false, p);
      if (bare) return p;
    }
    throw new Error("no bare board cell is showing");
  }

  async function clickCells(page: Page, cells: { x: number; y: number }[]): Promise<void> {
    for (const c of cells) {
      const p = await boardCellPoint(page, c);
      await page.mouse.click(p.x, p.y);
    }
  }

  test("Esc drops a half-drawn polyline and leaves Draw armed; Enter still finishes one", async () => {
    const page = await open();
    const before = annotationCount();

    await armPen(page, "polyline");
    await clickCells(page, [{ x: 2, y: 8 }, { x: 5, y: 8 }]);
    await escFromBody(page, { window: false }); // the 300ms after the Enter below is this press's window too
    // The polyline is gone, so a following Enter has nothing to finish.
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    expect(annotationCount()).toBe(before);
    expect(await lineButton(page).getAttribute("aria-pressed")).toBe("true");

    // Positive control: the same vertices finished with Enter reach the server.
    await clickCells(page, [{ x: 2, y: 8 }, { x: 5, y: 8 }]);
    await page.keyboard.press("Enter");
    await waitFor(() => annotationCount() === before + 1, "the Enter-finished polyline reaches the server", { timeoutMs: 5000 });

    // The next Esc disarms Draw (layer 3).
    await escFromBody(page, { window: false });
    await waitFor(async () => (await lineButton(page).getAttribute("aria-pressed")) === "false", "the next Esc disarms Draw", { timeoutMs: 5000 });
    await page.close();
  }, 30000);

  test("Esc mid token drag snaps the token back and sends no move", async () => {
    const page = await open();
    // EDIT's place_token commits any drop, so the drag below would move the token without the Esc.
    await setBoardMode(page, "edit");
    await page.locator('.combat-tool-rail [data-tool-id="wall"]').waitFor({ timeout: 10000 });
    const posOf = () => stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["c2"]?.pos;
    // Bravo, not Alpha: the tests after this one find Alpha at its seeded cell.
    const home = posOf();

    const drag = async (to: { x: number; y: number }, escMidway: boolean) => {
      const from = await boardCellPoint(page, BRAVO_CELL);
      const dest = await boardCellPoint(page, to);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move((from.x + dest.x) / 2, (from.y + dest.y) / 2, { steps: 4 });
      await page.mouse.move(dest.x, dest.y, { steps: 4 });
      if (escMidway) await page.keyboard.press("Escape");
      await page.mouse.up();
    };

    await drag({ x: 14, y: 9 }, true);
    await page.waitForTimeout(400);
    expect(posOf()).toEqual(home);

    // Positive control: the same drag without Esc places the token.
    await drag({ x: 14, y: 9 }, false);
    await waitFor(() => JSON.stringify(posOf()) !== JSON.stringify(home), "the un-cancelled drag places Bravo", { timeoutMs: 5000 });
    await page.close();
  }, 30000);

  test("Esc closes the round header's to-act list and nothing under it", async () => {
    const page = await open();
    await armPen(page, "polyline"); // an armed Draw sits under the list, in layer 3
    await nextRoundTab(page).click();
    const menu = page.getByTestId("round-header-toact");
    await menu.waitFor({ timeout: 5000 });

    await escFromBody(page, { window: true });
    await menu.waitFor({ state: "detached", timeout: 5000 });
    expect(await lineButton(page).getAttribute("aria-pressed")).toBe("true");
    await page.close();
  }, 30000);

  test("Esc with an annotation's inspector open deselects it and keeps the selected unit", async () => {
    const page = await open();

    // Select Alpha: its command menu shows.
    await openCommandMenu(page, "c1");
    const menu = commandMenu(page, "c1");
    await menu.waitFor({ timeout: 10000 });

    // Open the seeded stroke's inspector (a double-click on its first vertex).
    const vertex = await boardCellPoint(page, { x: 4, y: 5 });
    await page.mouse.dblclick(vertex.x, vertex.y);
    await page.locator(".combat-annot-inspector").waitFor({ timeout: 5000 });
    expect(await menu.count()).toBe(1);

    await escFromBody(page, { window: true });
    await page.locator(".combat-annot-inspector").waitFor({ state: "detached", timeout: 5000 });
    expect(await menu.count()).toBe(1); // the floor was not reached
    expect(annotationCount()).toBeGreaterThan(0); // and Esc erased nothing
    await page.close();
  }, 30000);
  test("an empty-board click mid-aim keeps the selection, the menu and the fire card", async () => {
    const page = await open();
    await menuAction(page, "c2", ["Attack", "Skirmish", BRAVO_WEAPON.name]);
    await targetingBanner(page).waitFor({ timeout: 10000 });
    const bare = await bareBoardPoint(page);
    await page.mouse.click(bare.x, bare.y);
    await page.waitForTimeout(300);
    expect(await targetingBanner(page).count()).toBe(1);
    expect(await commandMenu(page, "c2").count()).toBe(1);
    expect(await firePanel(page).count()).toBe(1);
    await page.close();
  }, 30000);

  test("a stationary right-click on the board disarms; one over a window does not", async () => {
    const page = await open();
    await menuAction(page, "c2", ["Attack", "Skirmish", BRAVO_WEAPON.name]);
    await targetingBanner(page).waitFor({ timeout: 10000 });
    // A layer-5 member, opened over the board after the aim (the Map key: a board double-click
    // would be read as a shot).
    await openMapKey(page);

    const card = await legend(page).boundingBox();
    const canvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
    if (!card || !canvas) throw new Error("no Map key or canvas box");
    const over = { x: card.x + card.width / 2, y: card.y + card.height / 2 };
    // Over the board, so the window, not where the click lands, is what keeps the aim.
    expect(over.x > canvas.x && over.x < canvas.x + canvas.width && over.y > canvas.y && over.y < canvas.y + canvas.height).toBe(true);
    await page.mouse.click(over.x, over.y, { button: "right" });
    await page.waitForTimeout(300);
    expect(await targetingBanner(page).count()).toBe(1);

    const empty = await bareBoardPoint(page);
    await page.mouse.click(empty.x, empty.y, { button: "right" });
    await targetingBanner(page).waitFor({ state: "detached", timeout: 5000 });

    // Draw is a layer-3 member too, and right-click never commits: a half-drawn polyline is dropped.
    const before = annotationCount();
    await armPen(page, "polyline");
    await clickCells(page, [{ x: 2, y: 8 }, { x: 5, y: 8 }]);
    // Re-pick: Draw's colour strip now opens beside the rail and can cover the first bare cell.
    const stillBare = await bareBoardPoint(page);
    await page.mouse.click(stillBare.x, stillBare.y, { button: "right" });
    await waitFor(async () => (await lineButton(page).getAttribute("aria-pressed")) === "false", "a right-click on the board disarms Draw", { timeoutMs: 5000 });
    await page.waitForTimeout(300);
    expect(annotationCount()).toBe(before);
    await page.close();
  }, 30000);

  test("the rail: one Esc disarms Draw and closes its strip; arming Draw disarms an armed Skirmish", async () => {
    const page = await open();
    const strip = page.locator(".combat-tool-rail .combat-tool-strip");

    await armRailTool(page, "pen");
    await strip.waitFor({ timeout: 5000 });
    await escFromBody(page, { window: false });
    await strip.waitFor({ state: "detached", timeout: 5000 });
    expect(await railTool(page, "pen").getAttribute("aria-pressed")).toBe("false");

    // Nothing is sent: Bravo's aim is disarmed locally when Draw arms.
    await menuAction(page, "c2", ["Attack", "Skirmish", BRAVO_WEAPON.name]);
    await targetingBanner(page).waitFor({ timeout: 10000 });
    await armRailTool(page, "pen");
    await targetingBanner(page).waitFor({ state: "detached", timeout: 5000 });
    expect(await railTool(page, "pen").getAttribute("aria-pressed")).toBe("true");
    await page.close();
  }, 30000);

  test("arming an area attack disarms Draw, so an empty-cell click commits the attack", async () => {
    const page = await open();
    const before = annotationCount();
    // Select Alpha before arming Draw: with Draw armed a token click draws, and a token click is the
    // only way to select a unit now the TURN rail is retired (`decisions/0190`).
    await openCommandMenu(page, "c1");
    await armPen(page, "polyline");
    expect(await lineButton(page).getAttribute("aria-pressed")).toBe("true");

    await menuAction(page, "c1", ["Attack", "Skirmish", ALPHA_AREA_WEAPON.name]);
    await targetingBanner(page).waitFor({ timeout: 10000 });
    await waitFor(async () => (await lineButton(page).getAttribute("aria-pressed")) === "false", "arming the aim disarms Draw", { timeoutMs: 5000 });

    // The empty-cell click is the area attack's commit (it consumes the aim), not a Draw vertex.
    await clickCells(page, [{ x: 14, y: 2 }]);
    await targetingBanner(page).waitFor({ state: "detached", timeout: 5000 });
    await page.keyboard.press("Enter"); // would finish a polyline, had the click started one
    await page.waitForTimeout(300);
    expect(annotationCount()).toBe(before);
    await page.close();
  }, 30000);
});
