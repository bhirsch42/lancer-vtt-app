/**
 * Flow — room rename round-trip. The room name is edited in the floating per-room inspector's
 * `NameField` (`lib/encounter/CombatWindows.tsx`), opened by double-clicking a room's floor. The
 * field is **focus-guarded** so a sync broadcast / undo landing mid-edit can't clobber keystrokes —
 * a plain `useEffect(() => setDraft(name), [name])` would. What this covers that unit tests can't
 * without a DOM:
 *
 *   - **rename commits** through `set_room` — the SERVER's authoritative room name changes;
 *   - **undoes / redoes** — Undo restores the prior name; Redo re-applies it (server-authoritative,
 *     same session — undo stacks are memory-only and reset on reconnect, so this precedes the reload);
 *   - **idle resync** — after Undo the open inspector field (not focused) reflects the reverted name,
 *     proving the focus guard adopts external changes when the field isn't being edited;
 *   - **survives reload** — a fresh client load re-reads the persisted name into the inspector field.
 *
 * A room is SEEDED (`set_room`) into an otherwise empty 12×12 board so the test needn't drive the
 * on-canvas room-draw drag (that gesture's pure decisions are unit-tested in `combatAuthoring.test.ts`).
 * The room sits lower-right (cell 8,8) so its floor double-click and the spawned inspector window don't
 * collide. Konva has no per-room DOM node, so the floor pixel is computed from the board's captured
 * centred view.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { gotoStage, loginAsGm, roundReadout, setBoardMode } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "arena";
const ROOM_ID = "r1";
const CELL = 40;
const ROOM_CELL = { x: 8, y: 8 } as const; // a floor cell of the seeded room, lower-right of the board

/** A 12×12 square encounter with ONE seeded room ("ROOM 1") at rect (8,8) 2×2 — no units. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "set_room", actorId: "gm", room: { id: ROOM_ID, name: "ROOM 1", rects: [{ x: 8, y: 8, w: 2, h: 2 }] } })).state;
  return s;
}

/** The server's authoritative name for the seeded room (the real source of truth). */
function roomName(stack: Stack): string | undefined {
  return stack.world.resolveEncounter(ENCOUNTER_ID).state.rooms?.[ROOM_ID]?.name;
}

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("room rename round-trip (Phase 2)", () => {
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

  /** Login, open the combat surface, capture the one-time board centring, and flip to EDIT (rooms editable). */
  async function openCombatEdit(page: import("playwright-core").Page): Promise<void> {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER_ID);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY default
    await page.waitForTimeout(150); // let the first ResizeObserver measure + centre settle
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
    viewByPage.set(page, {
      x: Math.round((wrap.width - ext.width * CELL) / 2),
      y: Math.round((wrap.height - ext.height * CELL) / 2),
    });
    // EDIT desktop: the default Select tool leaves the rooms layer LISTENING, so a floor double-click
    // opens the room inspector, and the inspector's NameField is enabled (tools not disabled).
    await setBoardMode(page, "edit");
  }

  /** Double-click the seeded room's floor → open its inspector window. */
  async function openRoomInspector(page: import("playwright-core").Page): Promise<void> {
    const c = await cellCenter(page, ROOM_CELL);
    await page.mouse.dblclick(c.x, c.y);
  }

  test("renaming a room commits (set_room), undoes/redoes, and survives reload", async () => {
    const page = await stack.newPage();
    await openCombatEdit(page);

    // Open the room inspector and confirm it loaded the seeded name.
    await openRoomInspector(page);
    await page.getByText("ROOM · ROOM 1").first().waitFor({ timeout: 10000 });
    const field = () => page.locator(".gms-window").filter({ hasText: /ROOM · / }).getByLabel("unit name");
    await field().waitFor({ timeout: 10000 });
    expect(await field().inputValue()).toBe("ROOM 1");

    // Rename → commit on Enter (NameField blurs itself on Enter). NameField reads the live draft off
    // a ref updated synchronously in onChange, so a single fill→Enter reliably commits — no retry.
    await field().fill("Engine Room");
    await field().press("Enter");
    await waitFor(() => roomName(stack) === "Engine Room");
    expect(roomName(stack)).toBe("Engine Room"); // set_room carried the new name, server-authoritative
    await page.getByText("ROOM · Engine Room").first().waitFor({ timeout: 10000 });

    // UNDO (same session — undo stacks are memory-only) restores the prior name. Drop focus first so
    // the field isn't being edited, which is what makes the idle-resync assertion below honest. Blur
    // directly rather than clicking `body`: a body click lands at the body's CENTRE and is received
    // by whatever happens to render there, so its meaning depends on today's layout.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.getByRole("button", { name: /Undo/ }).click();
    await waitFor(() => roomName(stack) === "ROOM 1");
    // IDLE RESYNC: the still-open inspector field (not focused) reflects the reverted name — the focus
    // guard adopts external changes when the field isn't being edited.
    await page.getByText("ROOM · ROOM 1").first().waitFor({ timeout: 10000 });
    expect(await field().inputValue()).toBe("ROOM 1");

    // REDO re-applies the rename (server-authoritative).
    await page.getByRole("button", { name: /Redo/ }).click();
    await waitFor(() => roomName(stack) === "Engine Room");

    // SURVIVES RELOAD: a fresh client load re-reads the persisted name. Re-open the inspector and
    // assert the field shows "Engine Room" (the server kept it; the new client renders it).
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await roundReadout(page).waitFor({ timeout: 8000 });
    await setBoardMode(page, "edit");
    await openRoomInspector(page);
    await page.getByText("ROOM · Engine Room").first().waitFor({ timeout: 10000 });
    expect(await field().inputValue()).toBe("Engine Room");

    await page.close();
  }, 60000);
});
