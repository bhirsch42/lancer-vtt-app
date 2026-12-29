/**
 * Flow — **auto-wall mode**. Committing a room with the Room tool's **Auto-wall** toggle ON
 * walls the room's perimeter (and clears its interior) in the SAME undo step; OFF gives the
 * room-only commit; one Undo reverts room AND walls together. The pure edge geometry, the
 * multi-room/erase fold, and the one-batch atomicity are unit-tested through the real reducer
 * (`combatAuthoring.test.ts`); this guards the canvas → ws → server path those can't reach.
 *
 * Rooms are drawn by a real `page.mouse` drag-a-box on the canvas, in the board's lower rows, clear
 * of the Room panel beside the rail. Assertions read the
 * backend's authoritative `state.edges` / `state.rooms`.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { edgeKey, squareSpace } from "@lancer-vtt/space";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { armBuildTool, gotoStage, loginAsGm, roundReadout, setBoardMode } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "autowall";
const CELL = 40;

/** A bare 12×12 square encounter — no rooms, no walls; the drag authors everything. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Vault", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  return s;
}

/** The server's authoritative encounter state (the real source of truth). */
function serverState(stack: Stack): EncounterState {
  return stack.world.resolveEncounter(ENCOUNTER_ID).state;
}

/** Whether the server's edge layer carries a full barrier on the edge straddling cells a/b. */
function isWalled(stack: Stack, a: [number, number], b: [number, number]): boolean {
  const f = serverState(stack).edges[edgeKey(squareSpace, squareCell(a[0], a[1]), squareCell(b[0], b[1]))];
  return Boolean(f?.blocksMovement) && Boolean(f?.blocksSight);
}

/** The number of authored rooms on the server. */
function roomCount(stack: Stack): number {
  return Object.keys(serverState(stack).rooms ?? {}).length;
}

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("auto-wall mode (Phase 3)", () => {
  let stack: Stack;
  const viewByPage = new Map<import("playwright-core").Page, { x: number; y: number }>();

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** The page-pixel centre of a board cell, from the captured (scale-1) view + the wrap's screen offset. */
  async function cellCenter(page: import("playwright-core").Page, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const view = viewByPage.get(page);
    if (!view) throw new Error("cellCenter: openCombat must run first (no captured board view)");
    return { x: wrap.x + view.x + cell.x * CELL + CELL / 2, y: wrap.y + view.y + cell.y * CELL + CELL / 2 };
  }

  /** Drag a rubber-band room box from cell `start` to cell `end` (Room tool must be armed). */
  async function dragRoom(page: import("playwright-core").Page, start: { x: number; y: number }, end: { x: number; y: number }): Promise<void> {
    const a = await cellCenter(page, start);
    const b = await cellCenter(page, end);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2);
    await page.mouse.move(b.x, b.y);
    await page.mouse.up();
  }

  /** Login, open the combat surface, capture the one-time board centring, flip to EDIT, arm the rail's Room tool. */
  async function openRoomTool(page: import("playwright-core").Page): Promise<void> {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER_ID);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY default
    await page.waitForTimeout(150); // let the first ResizeObserver measure + centre settle
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(serverState(stack));
    viewByPage.set(page, {
      x: Math.round((wrap.width - ext.width * CELL) / 2),
      y: Math.round((wrap.height - ext.height * CELL) / 2),
    });
    await setBoardMode(page, "edit");
    await armBuildTool(page, "room");
  }

  test("toggle ON walls perimeter / clears-and-rewalls on extend / OFF places no walls / one undo reverts both", async () => {
    const page = await stack.newPage();
    await openRoomTool(page);

    // The Auto-wall toggle renders, default ON (the "on" chip is pressed).
    const onChip = page.locator('[aria-label="auto-wall"]').getByRole("button", { name: "on", exact: true });
    const offChip = page.locator('[aria-label="auto-wall"]').getByRole("button", { name: "off", exact: true });
    await onChip.waitFor({ timeout: 10000 });
    expect(await onChip.getAttribute("aria-pressed")).toBe("true");

    // All drawing happens in the LOWER region (y≥8), clear of the Room panel beside the rail. (1) Draw a 3×3 room at (7,8)..(9,10). Auto-wall ON ⇒ the perimeter is walled
    // on the server, the interior is not (an in-footprint↔in-footprint edge is never walled).
    await dragRoom(page, { x: 7, y: 8 }, { x: 9, y: 10 });
    await waitFor(() => roomCount(stack) === 1);
    await waitFor(() => isWalled(stack, [7, 8], [6, 8])); // a left perimeter edge
    expect(isWalled(stack, [7, 8], [6, 8])).toBe(true);
    expect(isWalled(stack, [9, 10], [10, 10])).toBe(true); // a right perimeter edge
    expect(isWalled(stack, [7, 10], [7, 11])).toBe(true); // a bottom perimeter edge
    expect(isWalled(stack, [7, 8], [8, 8])).toBe(false); // an interior edge — never walled

    // (2) Extend the room DOWN over its own bottom wall: drag from inside (7,10) to (9,11). The absorbed
    //     old bottom perimeter (7,10)|(7,11) becomes interior ⇒ CLEARED ("wall moves out"); the new bottom
    //     perimeter (7,11)|(7,12) ⇒ walled. Still one room (union, not a new one).
    await dragRoom(page, { x: 7, y: 10 }, { x: 9, y: 11 });
    await waitFor(() => !isWalled(stack, [7, 10], [7, 11])); // old wall cleared
    expect(roomCount(stack)).toBe(1);
    expect(isWalled(stack, [7, 10], [7, 11])).toBe(false); // absorbed perimeter cleared
    expect(isWalled(stack, [7, 11], [7, 12])).toBe(true); // new perimeter walled

    // (3) ONE undo reverts the EXTENSION and its wall changes together: the old wall is restored and
    //     the new perimeter is removed — room + edges revert atomically.
    // Drop any field focus before pressing Undo. NOT `page.locator("body").click()` — that dispatches a
    // real click at the BODY's centre (800,500 at this viewport), which is coordinate-blind: whatever
    // happens to render there receives it. That bit here once: a TERRAIN rail grew wide enough that its
    // last brush button sat exactly under that point, so the "blur" armed the pit brush, disarming the
    // Room tool and unmounting the whole `[aria-label="auto-wall"]` group, and step (4)'s `off` chip
    // could never be found. Blur the focused element directly: it depends on no layout at all.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.getByRole("button", { name: /Undo/ }).click();
    await waitFor(() => isWalled(stack, [7, 10], [7, 11])); // old bottom wall back
    expect(isWalled(stack, [7, 10], [7, 11])).toBe(true);
    expect(isWalled(stack, [7, 11], [7, 12])).toBe(false); // the extension's new wall is gone

    // (4) Toggle Auto-wall OFF, then draw a separate room at (8,8)..(9,9): the room commits but NO walls
    //     are placed (behaviour is exactly today's room-only commit).
    await offChip.click();
    await page.waitForFunction(
      () => {
        const grp = document.querySelector('[aria-label="auto-wall"]');
        const off = Array.from(grp?.querySelectorAll("button") ?? []).find((b) => b.textContent?.trim() === "off");
        return off?.getAttribute("aria-pressed") === "true";
      },
      { timeout: 5000 },
    );
    expect(await offChip.getAttribute("aria-pressed")).toBe("true");
    await dragRoom(page, { x: 10, y: 8 }, { x: 11, y: 10 });
    await waitFor(() => roomCount(stack) === 2);
    // Edges unique to room 2 (room 1 never touched them) carry no wall — auto-wall OFF skipped the fold.
    expect(isWalled(stack, [11, 8], [12, 8])).toBe(false); // right (off-board) perimeter, not walled
    expect(isWalled(stack, [10, 10], [10, 11])).toBe(false); // bottom perimeter, not walled

    await page.close();
  }, 60000);
});
