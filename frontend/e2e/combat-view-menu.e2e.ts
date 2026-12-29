/**
 * Flow — **the VIEW toggles and the Map key** (`board-tool-rail` Phase 4, `decisions/0191` Rulings
 * 3–4). The toggles sit in the tool rail's VIEW section since COMBAT's top bar and its VIEW menu
 * retired (`website-shell` 4.3). The row registry and the stored preferences are unit-tested
 * (`viewRows.test.ts`, `viewPrefs.test.ts`); this proves the real app:
 *
 *   - **K shows and hides the Map key**, and the rail's Map key toggle does the same.
 *   - **Its hovered-tile section follows the cursor** across two board cells.
 *   - **G toggles the full grid**, read off the board's own state (`getFullGrid`), and the rail's
 *     Grid toggle reads pressed; pressing it turns the grid off.
 *   - **O toggles the terrain mechanics overlay** (`terrain-mechanics-overlay`), read off the board's
 *     own state (`getTerrainMechanics`), and the rail's toggle reads it.
 *   - **Esc closes the Map key (layer 5).**
 *   - **The Map key choice is remembered** across a reload.
 *
 * WIDE (2400px) so the centred board sits clear of the Map key at the stage's bottom right.
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { loginAsGm, mapKey, openCombat, openMapKey } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "view-menu";

function seededEncounter(): EncounterState {
  const s = emptyEncounter(ENCOUNTER_ID, "View Menu", "2d-square");
  return unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
}

describe.skipIf(chrome === null)("COMBAT.app — the VIEW toggles and the Map key (board-tool-rail Phase 4, website-shell 4.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  async function open(page: Page): Promise<void> {
    await page.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await openCombat(page, stack, { encounterId: ENCOUNTER_ID, boardDebug: true, settleMs: 300 });
  }

  /** Press a bare key with focus on no control, as a viewer does over the board. */
  async function key(page: Page, k: string): Promise<void> {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(k);
  }

  async function hoverCell(page: Page, cell: string): Promise<void> {
    const p = await page.evaluate((k) => window.__combatBoardDebug?.getCellScreenPos(k) ?? null, cell);
    const canvas = await page.locator(".combat-stage-wrap canvas").boundingBox();
    if (!p || !canvas) throw new Error(`no screen position for cell ${cell}`);
    await page.mouse.move(canvas.x + p.x, canvas.y + p.y);
  }

  const fullGrid = (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getFullGrid() ?? null);
  const mechanicsOn = (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getTerrainMechanics().on ?? null);
  const viewToggle = (page: Page, row: string) => page.locator(`.combat-tool-rail [data-view-row="${row}"]`);

  test("K and the rail toggle the Map key; its tile follows the cursor; G and O toggle; Esc closes the Map key", async () => {
    const page = await stack.newPage();
    await open(page);

    // ── K shows and hides the Map key (off by default) ──────────────────────────────────
    expect(await mapKey(page).count()).toBe(0);
    await key(page, "k");
    await mapKey(page).waitFor({ timeout: 5000 });
    await key(page, "k");
    await mapKey(page).waitFor({ state: "detached", timeout: 5000 });

    // ── the rail's toggle opens it; the hovered tile follows the cursor ──────────────────
    await openMapKey(page);
    await hoverCell(page, "2,2");
    await mapKey(page).locator('[data-tile-key="2,2"]').waitFor({ timeout: 5000 });
    await hoverCell(page, "8,5");
    await mapKey(page).locator('[data-tile-key="8,5"]').waitFor({ timeout: 5000 });

    // ── G toggles the full grid; the rail's toggle reads it ──────────────────────────────
    expect(await fullGrid(page)).toBe(false);
    await key(page, "g");
    await waitFor(async () => (await fullGrid(page)) === true, "G turns the full grid on", { timeoutMs: 5000 });
    await waitFor(async () => (await viewToggle(page, "grid").getAttribute("aria-pressed")) === "true", "the Grid toggle reads pressed", { timeoutMs: 5000 });
    await viewToggle(page, "grid").click();
    await waitFor(async () => (await fullGrid(page)) === false, "the Grid toggle turns it off", { timeoutMs: 5000 });

    // ── O toggles the terrain mechanics overlay; the rail's toggle reads it ──────────────
    expect(await mechanicsOn(page)).toBe(false);
    await key(page, "o");
    await waitFor(async () => (await mechanicsOn(page)) === true, "O turns the terrain mechanics overlay on", { timeoutMs: 5000 });
    expect(await viewToggle(page, "terrain-mechanics").getAttribute("aria-pressed")).toBe("true");
    await viewToggle(page, "terrain-mechanics").click();
    await waitFor(async () => (await mechanicsOn(page)) === false, "the Terrain mechanics toggle turns it off", { timeoutMs: 5000 });

    // ── Esc closes the Map key (layer 5) ─────────────────────────────────────────────────
    await key(page, "Escape");
    await mapKey(page).waitFor({ state: "detached", timeout: 5000 });
    await page.close();
  }, 45000);

  test("the Map key choice is remembered across a reload", async () => {
    const page = await stack.newPage();
    await open(page);
    await key(page, "k");
    await mapKey(page).waitFor({ timeout: 5000 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await mapKey(page).waitFor({ timeout: 20000 });
    // Leave it off for the next viewer of this browser profile.
    await key(page, "k");
    await mapKey(page).waitFor({ state: "detached", timeout: 5000 });
    await page.close();
  }, 45000);
});
