/**
 * Flow — **the terrain mechanics overlay** (`projects/terrain-mechanics-overlay.md`). The pieces and
 * labels are unit-tested (`terrainRegions.test.ts`, `terrainMechanics.test.ts`); this proves the real
 * board draws them behind the rail's VIEW toggle O, read off `__combatBoardDebug.getTerrainMechanics()`
 * since Pixi content is not in the DOM:
 *
 *   - **O in EDIT draws thick brush beside mud as two pieces**, each labelled with its whole set.
 *   - **A terrain change redraws it** without a toggle.
 *   - **O again turns it off** and clears every piece.
 *   - **The choice is remembered** across a reload into PLAY, and Esc does not flip it.
 *   - **A player's overlay is its own**: the player's client starts off while the GM's is on, and
 *     toggling it leaves the GM's alone.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type EncounterState, type TileTypeId } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, waitForAppBoot } from "./harness";
import { gotoStage, signInWithToken, setBoardMode, editMapToggle } from "./steps";

const chrome = resolveChrome();
const ENC = "terrain-mechanics";

function paint(s: EncounterState, [x, y]: [number, number], tile: TileTypeId): EncounterState {
  return unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(x, y), terrain: { tile } })).state;
}

/** Mud at (0..1, 4), thick brush beside it at (2..3, 4). */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENC, "Terrain Mechanics", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = paint(s, [0, 4], "mud");
  s = paint(s, [1, 4], "mud");
  s = paint(s, [2, 4], "thick-brush");
  return paint(s, [3, 4], "thick-brush");
}

type Overlay = { on: boolean; pieces: { label: string; cells: string[] }[] };

describe.skipIf(chrome === null)("COMBAT.app — the terrain mechanics overlay", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENC]: { snapshot: { state: seededEncounter() } } } });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** A fresh page for `role` on the board. Each page is its own browser context, so its own store. */
  async function boardPage(role: "gm" | "player"): Promise<Page> {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1600, height: 900 });
    await signInWithToken(page, role);
    await gotoStage(page, stack, ENC);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), `the ${role}'s combat board`);
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    return page;
  }

  /** Press a bare key with focus on no control, as a viewer does over the board. */
  async function key(page: Page, k: string): Promise<void> {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(k);
  }

  const overlay = (page: Page): Promise<Overlay | null> => page.evaluate(() => window.__combatBoardDebug?.getTerrainMechanics() ?? null);
  const labels = (o: Overlay | null): string[] => (o?.pieces ?? []).map((p) => p.label).sort();

  async function until(page: Page, pred: (o: Overlay | null) => boolean, label: string): Promise<Overlay> {
    await waitFor(async () => pred(await overlay(page)), label, { timeoutMs: 5000 });
    return (await overlay(page))!;
  }

  test("O draws the pieces in EDIT, follows a terrain change, turns off, survives a reload into PLAY and ignores Esc", async () => {
    const page = await boardPage("gm");
    await setBoardMode(page, "edit");
    expect((await overlay(page))?.on).toBe(false);

    // ── O: brush beside mud is two pieces, each labelled with its whole set ──────────────
    await key(page, "o");
    const drawn = await until(page, (o) => o?.on === true && o.pieces.length === 2, "O to draw two pieces");
    expect(labels(drawn)).toEqual(["DIFFICULT", "DIFFICULT · SOFT COVER"]);

    // ── one more brush cell redraws the brush piece, no toggle ───────────────────────────
    stack.world.resolveEncounter(ENC).handle("gm", {
      type: "encounter_command",
      seq: 1,
      command: { type: "set_terrain", actorId: "gm", cell: squareCell(4, 4), terrain: { tile: "thick-brush" } },
    });
    const grown = await until(page, (o) => o?.pieces.some((p) => p.cells.length === 3) === true, "the brush piece to grow to three cells");
    expect(grown.pieces.find((p) => p.label === "DIFFICULT · SOFT COVER")?.cells).toEqual(["2,4", "3,4", "4,4"]);

    // ── O again: off, nothing drawn ──────────────────────────────────────────────────────
    await key(page, "o");
    const off = await until(page, (o) => o?.on === false, "O to turn the overlay off");
    expect(off.pieces).toEqual([]);

    // ── on again, reload: PLAY, still on; Esc leaves it on ───────────────────────────────
    await key(page, "o");
    await until(page, (o) => o?.on === true, "O to turn it back on");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "the GM's board after a reload");
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    await editMapToggle(page).waitFor({ timeout: 5000 });
    const reloaded = await until(page, (o) => o?.on === true && o.pieces.length === 2, "the overlay to come back on after the reload");
    expect(labels(reloaded)).toEqual(["DIFFICULT", "DIFFICULT · SOFT COVER"]);
    // The rail's toggle reads it, and Esc leaves it on: the overlay is a view, not a layer.
    expect(await page.locator('.combat-tool-rail [data-view-row="terrain-mechanics"]').getAttribute("aria-pressed")).toBe("true");
    await key(page, "Escape");
    expect((await overlay(page))?.on).toBe(true);
    await page.close();
  }, 45000);

  test("a player's overlay is its own", async () => {
    const [gm, player] = await Promise.all([boardPage("gm"), boardPage("player")]);
    await key(gm, "o");
    await until(gm, (o) => o?.on === true, "the GM's overlay on");
    expect((await overlay(player))?.on).toBe(false);

    await key(player, "o");
    const mine = await until(player, (o) => o?.on === true && o.pieces.length > 0, "the player's overlay on");
    expect(labels(mine)).toContain("DIFFICULT · SOFT COVER");
    await key(player, "o");
    await until(player, (o) => o?.on === false, "the player's overlay off");
    expect((await overlay(gm))?.on).toBe(true);
    await Promise.all([gm.close(), player.close()]);
  }, 45000);
});
