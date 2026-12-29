/**
 * Flow — **the Inspect rail tool** (developer, 2026-09-28). The readout's content and the group
 * filter are unit-tested (`inspectCell.test.ts`, `terrainMechanics.test.ts`); this proves the real
 * board wires them, reading the readout from the DOM and the outlined groups from
 * `__combatBoardDebug.getTerrainMechanics()` (Pixi content is not in the DOM):
 *
 *   - **I arms it**; hovering thick brush reads "Thick brush" and outlines only its group, the
 *     overlay itself staying off. Mud outlines only its own group, open ground none.
 *   - **A unit's cell** names the unit and its HP; the landing zone is named.
 *   - **A click on a unit does not select it** (no command menu opens).
 *   - **Esc** hides the readout and its outline, and a second Esc disarms.
 *   - **Fog**: a player hovering a concealed hostile's cell learns nothing of it; the GM does.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type TileTypeId } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { PLAYER_SLOT, bootStack, resolveChrome, waitFor, waitForAppBoot } from "./harness";
import { boardCellPoint, gotoStage, signInWithToken } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENC = "inspect-tool";

function unit(id: string, name: string, pos: [number, number]): Combatant {
  return {
    id,
    kind: "pilot",
    name,
    pos: squareCell(pos[0], pos[1]),
    base: { maxHp: 10, armor: 0, evasion: 10, edef: 10, speed: 4, size: 1, allegiance: "pc", destructionOutcome: "downAndOut" },
    current: { hp: 7 },
    statuses: [],
  };
}

/** A hostile the GM has concealed from the players. */
function lurker(): Combatant {
  const c = unit("lurker", "Lurker", [9, 2]);
  return { ...c, concealed: true, base: { ...c.base, allegiance: "npc" } };
}

/** Mud at (1..2, 4), thick brush at (3..4, 4), a player's pilot at (7, 7), a concealed hostile at (9, 2), and a landing zone over the top-left. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENC, "Inspect Tool", "2d-square");
  const apply = (command: Parameters<typeof applyEncounter>[1]) => {
    s = unwrap(applyEncounter(s, command)).state;
  };
  const paint = (x: number, y: number, tile: TileTypeId) => apply({ type: "set_terrain", actorId: "gm", cell: squareCell(x, y), terrain: { tile } });
  apply({ type: "resize_grid", actorId: "gm", width: 12, height: 12 });
  paint(1, 4, "mud");
  paint(2, 4, "mud");
  paint(3, 4, "thick-brush");
  paint(4, 4, "thick-brush");
  apply({ type: "add_combatant", actorId: "gm", combatant: { ...unit("scout", "Scout", [7, 7]), controllerSlotId: PLAYER_SLOT } });
  apply({ type: "add_combatant", actorId: "gm", combatant: lurker() });
  return { ...s, sitrep: { type: "clear", zones: [{ id: "lz", kind: "clear", rects: [{ x: 0, y: 0, w: 6, h: 6 }] }], roundLimit: 6 } };
}

type Mechanics = { on: boolean; focus: string | null; pieces: { label: string }[] };

describe.skipIf(chrome === null)("COMBAT.app — the Inspect tool", () => {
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

  async function boardPage(role: "gm" | "player"): Promise<Page> {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1600, height: 900 });
    await signInWithToken(page, role);
    await gotoStage(page, stack, ENC);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), `the ${role}'s combat board`);
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    return page;
  }

  async function key(page: Page, k: string): Promise<void> {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(k);
  }

  const mechanics = (page: Page): Promise<Mechanics | null> => page.evaluate(() => window.__combatBoardDebug?.getTerrainMechanics() ?? null);
  const readout = (page: Page) => page.locator(".combat-inspect-readout");

  /** Hover a cell and wait for the readout and the outline to follow it. */
  async function hover(page: Page, x: number, y: number): Promise<{ text: string; outlined: string[] }> {
    const p = await boardCellPoint(page, { x, y });
    await page.mouse.move(p.x, p.y);
    await waitFor(async () => (await readout(page).getAttribute("data-inspect-cell").catch(() => null)) === `${x},${y}` && (await mechanics(page))?.focus === `${x},${y}`, `the readout on ${x},${y}`, { timeoutMs: 5000 });
    const m = (await mechanics(page))!;
    expect(m.on).toBe(false);
    return { text: (await readout(page).textContent()) ?? "", outlined: m.pieces.map((q) => q.label) };
  }

  test("I arms it; the readout and the group outline follow the hovered cell; a click selects nothing; Esc clears, then disarms", async () => {
    const page = await boardPage("gm");
    const button = page.locator('.combat-tool-rail button[aria-label="Inspect"]');
    expect(await button.getAttribute("aria-pressed")).toBe("false");
    await key(page, "i");
    await waitFor(async () => (await button.getAttribute("aria-pressed")) === "true", "I to arm Inspect", { timeoutMs: 5000 });

    const brush = await hover(page, 3, 4);
    expect(brush.text).toContain("Thick brush");
    expect(brush.text).toContain("Difficult terrain: costs 2 spaces of movement to enter.");
    expect(brush.text).toContain("LANDING ZONE");
    expect(brush.outlined).toEqual(["DIFFICULT · SOFT COVER"]);
    await page.screenshot({ path: `${shotDir()}/inspect-tool-brush.png` });

    const mud = await hover(page, 1, 4);
    expect(mud.text).toContain("Mud");
    expect(mud.outlined).toEqual(["DIFFICULT"]);

    const open = await hover(page, 9, 9);
    expect(open.text).toContain("Open ground");
    expect(open.outlined).toEqual([]);

    const scout = await hover(page, 7, 7);
    expect(scout.text).toContain("Scout");
    expect(scout.text).toContain("HP 7/10");
    await page.screenshot({ path: `${shotDir()}/inspect-tool-unit.png` });

    // The readout sits beside the cell, never over it.
    const cell = await boardCellPoint(page, { x: 7, y: 7 });
    const box = (await readout(page).boundingBox())!;
    expect(cell.x < box.x || cell.x > box.x + box.width).toBe(true);

    // Read-only: a click on the unit opens no command menu. The window: the readout still shows it.
    await page.mouse.down();
    await page.mouse.up();
    expect(await readout(page).getAttribute("data-inspect-cell")).toBe("7,7");
    expect(await page.locator('.tcm-presence[data-unit-id="scout"]').count()).toBe(0);

    await key(page, "Escape");
    await readout(page).waitFor({ state: "detached", timeout: 5000 });
    await waitFor(async () => (await mechanics(page))?.focus === null, "Esc to drop the outline", { timeoutMs: 5000 });
    expect((await mechanics(page))!.pieces).toEqual([]);
    expect(await button.getAttribute("aria-pressed")).toBe("true");
    await key(page, "Escape");
    await waitFor(async () => (await button.getAttribute("aria-pressed")) === "false", "a second Esc to disarm Inspect", { timeoutMs: 5000 });

    // Disarmed, the select tool is back: the same click opens the unit's menu.
    await page.mouse.click(cell.x, cell.y);
    await page.locator('.tcm-presence[data-unit-id="scout"]').waitFor({ state: "attached", timeout: 5000 });
    await page.close();
  }, 45000);

  test("fog: a player's readout says nothing of a hostile concealed from them", async () => {
    const [gm, player] = await Promise.all([boardPage("gm"), boardPage("player")]);
    await key(gm, "i");
    await key(player, "i");
    expect((await hover(gm, 9, 2)).text).toContain("Lurker");
    const seen = await hover(player, 9, 2);
    expect(seen.text).toContain("Open ground");
    expect(seen.text).not.toContain("Lurker");
    await Promise.all([gm.close(), player.close()]);
  }, 45000);
});
