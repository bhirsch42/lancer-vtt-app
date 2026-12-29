/**
 * Flow — **right-click-and-drag pans the combat board**, the way space-held + left-drag and
 * middle-drag already do. All the routes share ONE implementation
 * (`CombatStage.tsx`'s `beginPan`/`onPanMove`/`onPanEnd`); the only thing that varies is which
 * button opens it, and that rule is `combatPan.ts`'s `startsPan` (unit-pinned in
 * `frontend/src/routes/home/combatPan.test.ts`). What a unit test can't reach is the browser half —
 * that a real right-button gesture reaches the handler at all, that the board moves under it by the
 * same amount the spacebar gesture moves it, that the native context menu is suppressed over the
 * canvas and nowhere else, and that a pan doesn't poison the click after it. That's this flow.
 *
 * The pan is read non-visually off the live board: a token's `getTokenScreenPos`
 * (`__combatBoardDebug`, canvas-relative CSS px — the view transform already applied) shifts by the
 * drag delta, while its `getTokenPos` (container-local world px) does NOT. That pair is the whole
 * proof — a pan moves the camera, not the piece — and it's exact rather than approximate, because
 * `onPanMove` writes `view.x = startViewX + dx` in raw client px, so the screen-space shift equals
 * the mouse delta at any zoom.
 *
 * Seeds a 16×12 board with two Size-1 mechs — a mover at (2,2) and a never-touched anchor at (10,8)
 * — and drives it as GM in PLAY mode (the default; pan is tool-agnostic, so the plainest mode is the
 * honest one to prove it in), except for the mid-drag test, which needs EDIT. It asserts:
 *
 *   1. a right-drag on empty board pans: the token's SCREEN position shifts by exactly the drag
 *      delta while its WORLD position and the server's authoritative `pos` are untouched;
 *   2. a right-drag started ON the token pans too, rather than grabbing the token — the same
 *      "pan wins over the token" rule middle-drag already has (a native-DOM middle/right press only
 *      ever reaches `beginPan`);
 *   3. **displacement parity**: the identical gesture driven by space+left, middle and right moves
 *      the board by the identical sub-pixel amount. This is the assertion that makes "right-drag
 *      pans *equivalently* to spacebar-drag" a measured fact rather than "something moved";
 *   4. a non-primary pan doesn't swallow the NEXT left click, for BOTH the middle and right buttons.
 *      `onPanEnd` swallows the trailing click after a pan, but `click` fires for the primary button
 *      only, so arming that swallow after a middle/right drag left it set with nothing to consume it
 *      — and it then ate the user's next genuine left click on the board. **Note which click this
 *      has to be:** a click *on a token* selects from `onMouseDown` and would pass either way; the
 *      stuck flag is only ever read in `onStageClick`, so the only gesture that can witness the bug
 *      is one of that handler's own paths — here the empty-board deselect;
 *   5. a right press arriving *mid-token-drag* is declined outright (`opensPan`'s open-gesture
 *      guard): the drag still commits its move and the camera never moves;
 *   6. the native context menu is `preventDefault`ed over the Pixi host — and NOT over the rest of
 *      the app, so right-click still works normally in the panels/windows. Read as the real
 *      `contextmenu` event's `defaultPrevented` at the document level (the host's own listener has
 *      already run by the time it bubbles there), not by trying to observe a native menu.
 *   7. **the camera bound at the pan writer** (`combatView.ts`'s `clampView`). The invariant: the
 *      viewport's centre point, in world coordinates, stays inside the board rect. An absurd ~5000px
 *      CUMULATIVE drag (ten repeated near-corner-to-corner right-drags — a single one-shot 5000px
 *      motion is undeliverable, see `escapeDrag`'s doc comment) cannot push the board off screen: a
 *      token at a known board cell stays inside the canvas bounds afterward. Read off
 *      `getTokenScreenPos`, never off `view` itself, since reading back the value the clamp wrote and
 *      re-checking the clamp's own rule would be tautological.
 *   8. **the case that tells a pan-only clamp apart from one applied at every write site: an
 *      off-centre-anchored wheel-zoom, either direction, with no pan at all.** Zoom-to-cursor holds
 *      the world point under the pointer fixed; at the canvas CENTRE that point IS the constrained
 *      quantity, so a centre-anchored zoom can never escape at any scale — escaping needs the cursor
 *      off-centre. A pan-only clamp leaves the wheel writer's x/y raw, so zooming in or out with the
 *      cursor parked near a canvas corner drives the viewport centre's world coordinates outside the
 *      board rect while the clamp reports nothing wrong. Measured directly off the derived view
 *      transform (`assertCentreInsideBoard`), not inferred from a token staying on canvas — the
 *      fixture board renders far smaller than the viewport at `MIN_SCALE`, so a token-inside-canvas
 *      assertion is too coarse to catch it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { commandMenu, gotoStage, loginAsGm, openCommandMenu, roundReadout, setBoardMode } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "rmb-pan-fight";
const ENCOUNTER_NAME = "Pan Deck";
const CELL = 40;
/** The seeded board's grid, in cells — used both to build the encounter and to derive `BOARD_W`/
 *  `BOARD_H` (world px) for the camera-bound assertion below, rather than hardcoding 640/480 twice. */
const BOARD_COLS = 16;
const BOARD_ROWS = 12;
const BOARD_W = BOARD_COLS * CELL;
const BOARD_H = BOARD_ROWS * CELL;
const MECH_ID = "panner";
const MECH_NAME = "Panner";
// A second, never-touched token. It is the independent CAMERA witness for the mid-drag guard test:
// while the first token is being dragged its own screen position is meaningless as a camera read
// (it moves with the drag), so the proof that the board did NOT pan has to come off a stationary
// piece. Its known 8×6-cell offset from the first token also yields the live board scale.
const ANCHOR_ID = "anchor";
const ANCHOR_NAME = "Anchor";
const ANCHOR_CELL = squareCell(10, 8);
// Near the top-left of the 16×12 board, so every drag below has room to move the camera without
// walking the token (or the drag's own start point, pinned 4×3 cells off it) off the canvas.
const ORIGIN = squareCell(2, 2);
/** The drag every pan assertion uses — deliberately asymmetric (dx ≠ dy) so a transposed axis fails. */
const DRAG = { dx: -90, dy: 60 };

/** The three ways to open a pan that this flow drives. `space` is the reference gesture the other
 *  two are measured against; a bare left-drag (no space held) is not a pan and isn't tested here. */
type PanGesture = "space" | "middle" | "right";

/** A Size-1 GM-controlled mech, placed — the camera witness for every pan assertion. */
function mechCombatant(): Combatant {
  return placedMech(MECH_ID, MECH_NAME, ORIGIN);
}

/** The stationary second token (see {@link ANCHOR_ID}). */
function anchorCombatant(): Combatant {
  return placedMech(ANCHOR_ID, ANCHOR_NAME, ANCHOR_CELL);
}

function placedMech(id: string, name: string, pos: typeof ORIGIN): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
    controllerSlotId: null,
  };
}

/** A 16×12 square encounter seeded with the mover + the stationary anchor. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: BOARD_COLS, height: BOARD_ROWS })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mechCombatant() })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: anchorCombatant() })).state;
  return s;
}

/** The server's authoritative encounter state (the real source of truth). */
function serverState(stack: Stack): EncounterState {
  return stack.world.resolveEncounter(ENCOUNTER_ID).state;
}

/** A combatant's authoritative anchor, narrowed to the square arm — `Combatant.pos` is the `Cell`
 *  union, and this surface is square-only, so a hex cell here would be a bug. Returns null for an
 *  unplaced (or unknown) combatant. */
function serverCell(stack: Stack, id: string): { x: number; y: number } | null {
  const pos = serverState(stack).combatants[id]?.pos;
  return pos && pos.grid === "square" ? { x: pos.x, y: pos.y } : null;
}

/** A token's live CANVAS-RELATIVE screen position (view transform applied) — moves with the camera. */
function screenPos(page: Page, id: string = MECH_ID): Promise<{ x: number; y: number } | null> {
  return page.evaluate((tokenId) => window.__combatBoardDebug?.getTokenScreenPos(tokenId) ?? null, id);
}

/** A token's live CONTAINER-LOCAL world position — does NOT move with the camera, only with the token. */
function worldPos(page: Page, id: string = MECH_ID): Promise<{ x: number; y: number } | null> {
  return page.evaluate((tokenId) => window.__combatBoardDebug?.getTokenPos(tokenId) ?? null, id);
}

/** {@link screenPos}, but throwing instead of returning null — for reads already gated on the token
 *  existing, where a null is a broken flow rather than a legitimate state. */
async function requireScreenPos(page: Page, id: string = MECH_ID): Promise<{ x: number; y: number }> {
  const s = await screenPos(page, id);
  if (!s) throw new Error(`token screen position unavailable: ${id}`);
  return s;
}

/** The board's live zoom, read off the two seeded tokens rather than assumed to be 1: they sit a
 *  known 8 cells apart in x, so the ratio of their screen separation to their world separation IS
 *  the scale. Lets a gesture be expressed in CELLS and converted to screen px correctly at whatever
 *  zoom the initial centring happened to choose. */
async function boardScale(page: Page): Promise<number> {
  const mover = await requireScreenPos(page, MECH_ID);
  const anchor = await requireScreenPos(page, ANCHOR_ID);
  const cellsApartX = 10 - 2;
  return (anchor.x - mover.x) / (cellsApartX * CELL);
}

/** The token's rendered centre in VIEWPORT px — where a real mouse gesture has to land to hit it. */
async function tokenViewportCenter(page: Page): Promise<{ x: number; y: number }> {
  const canvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
  if (!canvas) throw new Error("combat canvas not found");
  const s = await requireScreenPos(page);
  return { x: canvas.x + s.x + CELL / 2, y: canvas.y + s.y + CELL / 2 };
}

/** A point on empty board in VIEWPORT px: 4 cells right + 3 down of the token, i.e. cell (6,5) of the
 *  16×12 board. Pinned to the token's LIVE position, so it tracks the camera and stays both on-canvas
 *  and off-token however far the board has already been panned. */
async function emptyBoardPoint(page: Page): Promise<{ x: number; y: number }> {
  const center = await tokenViewportCenter(page);
  return { x: center.x + 4 * CELL, y: center.y + 3 * CELL };
}

/** Open the encounter as GM and wait for the live board (and its token) to exist. */
async function openBoard(stack: Stack): Promise<Page> {
  const page = await stack.newPage();
  await page.setViewportSize({ width: 1600, height: 900 });
  await loginAsGm(page, stack.frontendUrl);
  await gotoStage(page, stack, ENCOUNTER_ID);
  await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
  await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY is the default mode
  await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
  await waitFor(async () => (await screenPos(page)) !== null, "token rendered on the live board");
  return page;
}

/** Drive one pan gesture by `DRAG` starting at `from`. Multi-step so `onPanMove` runs for real (and
 *  clears the 2px "did it actually move" threshold) rather than as one teleporting jump. The three
 *  gestures differ ONLY in what opens and closes them — the drag itself is identical, which is what
 *  makes the displacement-parity assertion meaningful. */
async function panBy(page: Page, gesture: PanGesture, from: { x: number; y: number }): Promise<void> {
  if (gesture === "space") await page.keyboard.down("Space");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button: gesture === "space" ? "left" : gesture });
  await page.mouse.move(from.x + DRAG.dx, from.y + DRAG.dy, { steps: 8 });
  await page.mouse.up({ button: gesture === "space" ? "left" : gesture });
  if (gesture === "space") await page.keyboard.up("Space");
}

/** Waits for the camera to land `DRAG` away from `before`, then returns the settled screen position
 *  (the caller's measured displacement). A poll, not a bare read: `onPanMove` writes React state, so
 *  the committed render is a paint away from the mouse events resolving. ±1px absorbs float error in
 *  the Pixi global-position read. */
async function waitForPannedBy(page: Page, before: { x: number; y: number }): Promise<{ x: number; y: number }> {
  await waitFor(async () => {
    const now = await screenPos(page);
    return now !== null && Math.abs(now.x - (before.x + DRAG.dx)) <= 1 && Math.abs(now.y - (before.y + DRAG.dy)) <= 1;
  }, "board pans by the drag delta");
  return requireScreenPos(page);
}

/** The board's own `<canvas>` element bounding box, in viewport px — both the frame a token's
 *  `getTokenScreenPos` (canvas-relative) has to land inside to be "on screen", and the drivable area
 *  {@link escapeDrag} presses/drags within. Queried live rather than assumed, since EDIT mode's
 *  authoring rail shrinks it. */
async function canvasBox(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
  if (!box) throw new Error("combat canvas not found");
  return box;
}

/** Waits for a token's live screen position to stop changing (two reads `intervalMs` apart agree
 *  within half a pixel), then returns that settled position. Distinct from {@link waitForPannedBy}:
 *  a camera-bound test doesn't know in advance where the CLAMPED position will land (that's the
 *  point — an unbounded drag would never settle inside the board at all), so it can't wait for a
 *  specific delta. Polling for "stopped moving" is a real settle condition, not a fixed sleep, and
 *  it's independent of the bounds assertion that follows it — a camera that settled somewhere
 *  off-screen still satisfies this predicate; the SEPARATE bounds check is what proves the clamp. */
async function waitForSettled(page: Page, id: string): Promise<{ x: number; y: number }> {
  let last: { x: number; y: number } | null = null;
  await waitFor(
    async () => {
      const now = await screenPos(page, id);
      if (!now) return false;
      const settled = last !== null && Math.abs(now.x - last.x) < 0.5 && Math.abs(now.y - last.y) < 0.5;
      last = now;
      return settled;
    },
    `${id}'s screen position settles`,
    { intervalMs: 60 },
  );
  return requireScreenPos(page, id);
}

/** An intentionally absurd cumulative escape: many repeated in-bounds right-drags rather than one
 *  giant motion. A single `page.mouse.move` to a point thousands of px past the real browser
 *  viewport is silently UNDELIVERABLE — Chrome/CDP drops a synthetic `mousemove` dispatch whose
 *  coordinates fall outside the actual viewport rather than clamping or firing it, so a one-shot
 *  "drag 5000px" never reaches `onPanMove` at all (confirmed empirically: a raw `window.mousemove`
 *  listener sees only the first interpolated step that still lands in-bounds, then nothing). Real
 *  users can't move a physical mouse 5000px in one motion either — they flick repeatedly — so this is
 *  also the more realistic simulation of "a player keeps dragging the camera away": press near one
 *  corner of the canvas, drag to the opposite corner, release, repeat. Each individual gesture stays
 *  safely inside the viewport (so Chrome actually delivers it); `beginPan` re-reads `view.x/y` as
 *  `startViewX/Y` on every new press, so the requested displacement still ACCUMULATES across
 *  gestures — unbounded without the clamp, pinned at the board rect with it. Ten repeats of a
 *  same-canvas near-corner-to-corner drag comfortably exceeds ~5000px of cumulative requested travel. */
const ESCAPE_REPEATS = 10;
async function escapeDrag(page: Page, canvas: { x: number; y: number; width: number; height: number }): Promise<void> {
  // Fixed near-corner points, always the SAME direction (top-left -> bottom-right) every repeat —
  // the mouse is explicitly repositioned back to `from` (a plain in-bounds move, no button held)
  // before each press, so the requested camera displacement keeps accumulating in one direction
  // across all ten gestures rather than round-tripping to a net no-op.
  const from = { x: canvas.x + 60, y: canvas.y + 60 };
  const to = { x: canvas.x + canvas.width - 60, y: canvas.y + canvas.height - 60 };
  for (let i = 0; i < ESCAPE_REPEATS; i++) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button: "right" });
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up({ button: "right" });
  }
}

/** `CombatStage.tsx`'s `MIN_SCALE`/`MAX_SCALE` — not exported, so pinned here as plain literals
 *  (mirroring how `DRAG`/`CELL` above are already independent constants, not imports from the
 *  component). Repeated zoom notches (`ZOOM_STEP = 1.08` there) converge on either rail; the waits
 *  below confirm arrival rather than assuming the notch count was enough. */
const MIN_SCALE = 0.25;
const MAX_SCALE = 4;

/** The board's live view transform — `scale` plus the `view.x`/`view.y` a real pan/zoom sequence has
 *  actually produced — derived from the two seeded tokens' screen-vs-world separation, NOT read off
 *  React's `view` state (that would be tautological: the state IS the thing under test). `getTokenPos`
 *  is container-local world px and does not move with the camera; `getTokenScreenPos` is canvas-
 *  relative CSS px with the camera's transform already applied by Pixi. Since Pixi computes
 *  `screen = view + world * scale` (the same relation `onPanMove`'s doc comment states), two tokens'
 *  separation gives `scale` independent of `view`, and one token's own pair then solves for `view`:
 *
 *    scale = (screenB.x - screenA.x) / (worldB.x - worldA.x)
 *    viewX = screenA.x - worldA.x * scale        (and likewise viewY off the y components)
 *
 *  This is the measurement channel `assertCentreInsideBoard` needs: an independent read of what the
 *  camera actually did, not a restatement of `clampView`'s own formula. Unlike `boardScale` it does
 *  NOT assume {@link MECH_ID} still sits at {@link ORIGIN} — the "mid-token-drag" test earlier in
 *  this file force-places it three cells over via EDIT mode, permanently, for every test that runs
 *  after it in file order (this one included). */
async function deriveView(page: Page): Promise<{ scale: number; viewX: number; viewY: number }> {
  const moverScreen = await requireScreenPos(page, MECH_ID);
  const anchorScreen = await requireScreenPos(page, ANCHOR_ID);
  const moverWorld = await worldPos(page, MECH_ID);
  const anchorWorld = await worldPos(page, ANCHOR_ID);
  if (!moverWorld || !anchorWorld) throw new Error("token world position unavailable");
  const worldDx = anchorWorld.x - moverWorld.x;
  if (Math.abs(worldDx) < 1) throw new Error("mover and anchor coincide in world x — cannot derive scale from this pair");
  const scale = (anchorScreen.x - moverScreen.x) / worldDx;
  return { scale, viewX: moverScreen.x - moverWorld.x * scale, viewY: moverScreen.y - moverWorld.y * scale };
}

/** {@link deriveView}'s `scale` alone — used by the zoom-to-rail waits below, which only need to know
 *  when the board has arrived at a target zoom, not the full transform. */
async function liveScale(page: Page): Promise<number> {
  return (await deriveView(page)).scale;
}

/** Zoom (at `at`) via repeated wheel notches until the board's live scale reaches `target` (within a
 *  small tolerance). `deltaY > 0` zooms OUT, `deltaY < 0` zooms IN — `onWheel`'s own mapping. Enough
 *  notches to reach either rail from any starting scale, then a real wait for the board to report it
 *  landed — not a fixed sleep, and not a re-derivation of the zoom formula. */
async function zoomAtToScale(page: Page, at: { x: number; y: number }, rail: { target: number; deltaY: number }): Promise<void> {
  await page.mouse.move(at.x, at.y);
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, rail.deltaY);
  }
  await waitFor(async () => Math.abs((await liveScale(page)) - rail.target) < 0.02, `board zoomed to ~${rail.target} at (${Math.round(at.x)}, ${Math.round(at.y)})`);
}

/** A point near the canvas's bottom-right corner — deliberately OFF-CENTRE, which is the whole point
 *  (see item 8 in the flow docblock): zoom-to-cursor holds the world point under the cursor fixed, and
 *  only an off-centre cursor can make that fixed point diverge from the viewport's own centre — the
 *  quantity the clamp actually constrains. A small inset keeps the point inside the canvas (so the
 *  wheel event actually lands on the Pixi host) without landing literally on the edge. */
function cornerPoint(canvas: { x: number; y: number; width: number; height: number }): { x: number; y: number } {
  const inset = 20;
  return { x: canvas.x + canvas.width - inset, y: canvas.y + canvas.height - inset };
}

/** **The discriminating camera-bound read.** Asserts the viewport's centre point, in world
 *  coordinates, lies inside the board rect — the invariant stated directly, not inferred from where a
 *  token happens to land. That distinction matters: at `MIN_SCALE` the 640×480 world-px fixture board
 *  renders roughly 160px wide inside a 1600×900 viewport, so the camera can walk tens of world-px past
 *  the board edge while every token — anywhere on the board — still reads comfortably inside the
 *  canvas's pixel bounds. A token-inside-canvas assertion (see the two tests above this one) is too
 *  coarse to catch that; this reads the transform itself. `wx`/`wy` are the textbook inverse of the
 *  view transform (`world = (screen - view) / scale`), evaluated at the canvas's own centre —
 *  `combatView.ts`'s header states the same formula as the clamp's derivation. `eps` absorbs float
 *  noise from the two-token derivation but is far short of the tens-of-px an escaped camera produces;
 *  a correct clamp lands the value exactly ON the edge (0 or `BOARD_W`/`BOARD_H`), not with margin. */
async function assertCentreInsideBoard(page: Page, canvas: { width: number; height: number }): Promise<void> {
  const { scale, viewX, viewY } = await deriveView(page);
  const wx = (canvas.width / 2 - viewX) / scale;
  const wy = (canvas.height / 2 - viewY) / scale;
  const eps = 3;
  expect(wx).toBeGreaterThanOrEqual(-eps);
  expect(wx).toBeLessThanOrEqual(BOARD_W + eps);
  expect(wy).toBeGreaterThanOrEqual(-eps);
  expect(wy).toBeLessThanOrEqual(BOARD_H + eps);
}

/** Whether the mech is selected. The command menu shows exactly the selection (the GM controls
 *  this GM-owned mech), and an empty-board click clears the selection (`CombatStage.tsx`'s
 *  `onSelect(null)`), so the menu's presence is the cheapest observable for "did that click land". */
async function mechSelected(page: Page): Promise<boolean> {
  return (await commandMenu(page, MECH_ID).count()) > 0;
}

describe.skipIf(chrome === null)("right-click-and-drag pans the combat board", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
  });

  // Every test below opens a page through `stack.newPage()` and closes it on the happy path — but a
  // test that THROWS never reaches its own `page.close()`, and the leaked page keeps holding the
  // seeded GM slot, so the next test's login blocks on a disabled-slot timeout that buries the real
  // assertion failure. The harness sweep runs after each test regardless of outcome, keeping a
  // genuine failure readable.
  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("a right-drag on empty board moves the camera, not the token", async () => {
    const page = await openBoard(stack);

    const before = await requireScreenPos(page);
    const worldBefore = await worldPos(page);
    expect(worldBefore).not.toBeNull();

    await panBy(page, "right", await emptyBoardPoint(page));

    await waitForPannedBy(page, before);
    // The camera moved; the piece did not — neither on the live board nor on the server.
    expect(await worldPos(page)).toEqual(worldBefore);
    expect(serverState(stack).combatants[MECH_ID]?.pos).toEqual(ORIGIN);

    await page.close();
  }, 45000);

  test("a right-drag started ON a token still pans instead of grabbing it", async () => {
    const page = await openBoard(stack);

    const before = await requireScreenPos(page);
    const worldBefore = await worldPos(page);
    expect(worldBefore).not.toBeNull();

    await panBy(page, "right", await tokenViewportCenter(page));

    await waitForPannedBy(page, before);
    expect(await worldPos(page)).toEqual(worldBefore);
    expect(serverState(stack).combatants[MECH_ID]?.pos).toEqual(ORIGIN);

    await page.close();
  }, 45000);

  test("right-drag, middle-drag and space+left-drag displace the board identically", async () => {
    const page = await openBoard(stack);

    // The same gesture three ways, measured. Each iteration starts from wherever the previous one
    // left the board — the displacement is a delta, so the accumulating offset is irrelevant, and
    // `emptyBoardPoint` is pinned to the token so the press point tracks the camera with it.
    const gestures = ["space", "middle", "right"] as const;
    const displacement: Partial<Record<PanGesture, { x: number; y: number }>> = {};
    for (const gesture of gestures) {
      const before = await requireScreenPos(page);
      await panBy(page, gesture, await emptyBoardPoint(page));
      const after = await waitForPannedBy(page, before);
      displacement[gesture] = { x: after.x - before.x, y: after.y - before.y };
    }

    const space = displacement.space;
    if (!space) throw new Error("the space+left-drag reference displacement was never measured");
    // Every route is the one `beginPan` implementation, so these are not merely "all nonzero in the
    // right direction" — they are the same number as the mouse delta, to sub-pixel precision.
    for (const gesture of gestures) {
      const d = displacement[gesture];
      if (!d) throw new Error(`the ${gesture} displacement was never measured`);
      expect(Math.abs(d.x - DRAG.dx)).toBeLessThanOrEqual(0.01);
      expect(Math.abs(d.y - DRAG.dy)).toBeLessThanOrEqual(0.01);
      expect(Math.abs(d.x - space.x)).toBeLessThanOrEqual(0.01);
      expect(Math.abs(d.y - space.y)).toBeLessThanOrEqual(0.01);
    }

    // And none of it moved the piece.
    expect(serverState(stack).combatants[MECH_ID]?.pos).toEqual(ORIGIN);

    await page.close();
  }, 60000);

  // Both non-primary buttons, because both are exposed to the same stuck-flag hazard. The click
  // asserted here is an EMPTY-BOARD click on purpose — see the flow docblock, assertion 4.
  for (const gesture of ["middle", "right"] as const) {
    test(`a ${gesture}-drag doesn't swallow the next left click on the board`, async () => {
      const page = await openBoard(stack);

      await openCommandMenu(page, MECH_ID); // selects the mech by clicking its token
      expect(await mechSelected(page)).toBe(true);

      const before = await requireScreenPos(page);
      await panBy(page, gesture, await emptyBoardPoint(page));
      // Establish the window: the pan has fully landed (so `onPanEnd` has run) before the click a
      // wrongly-armed swallow would eat. Without this the click could precede the release handler
      // and pass for the wrong reason.
      await waitForPannedBy(page, before);

      const target = await emptyBoardPoint(page);
      await page.mouse.click(target.x, target.y);

      await waitFor(async () => !(await mechSelected(page)), `the left click after a ${gesture}-drag still deselects`);

      await page.close();
    }, 45000);
  }

  test("a right-press mid-token-drag is declined — the drag survives and the board never pans", async () => {
    const page = await openBoard(stack);
    // EDIT mode: the drag issues `place_token`, so it's free of the activation/budget gate and the
    // drop lands deterministically (`token-snapback.e2e.ts`'s reason for the same flip). The rail
    // resizes the canvas, so every coordinate below is read AFTER the flip.
    await setBoardMode(page, "edit");
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    await waitFor(async () => (await screenPos(page)) !== null, "token rendered after the EDIT flip");

    const anchorBefore = await requireScreenPos(page, ANCHOR_ID);
    const scale = await boardScale(page);
    const start = await tokenViewportCenter(page);
    const threeCells = 3 * CELL * scale;

    // ── a real left token-drag, interrupted mid-flight by a right press ───────────────────────────
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + threeCells / 2, start.y, { steps: 4 }); // drag genuinely open
    // The interruption: without the open-gesture guard this opens a pan on top of the live drag.
    await page.mouse.down({ button: "right" });
    await page.mouse.move(start.x + threeCells / 2 + DRAG.dx, start.y + DRAG.dy, { steps: 8 });
    await page.mouse.up({ button: "right" });
    // Finish the original drag at its intended cell and drop.
    await page.mouse.move(start.x + threeCells, start.y, { steps: 4 });
    await page.mouse.up();

    // The drag SURVIVED: the server took the move, three cells right of where it started. This is
    // the positive event that makes the camera assertion below meaningful — it proves the right
    // press really did land mid-drag, rather than the whole gesture having failed to start.
    const dropped = { x: ORIGIN.x + 3, y: ORIGIN.y };
    await waitFor(async () => serverCell(stack, MECH_ID)?.x === dropped.x, "the interrupted drag still commits its move, at the DROP cell");
    expect(serverCell(stack, MECH_ID)).toEqual(dropped);

    // And the camera never moved — read off the token that was never touched. Pre-guard the right
    // press would have panned the board by `DRAG` underneath the drag.
    const anchorAfter = await requireScreenPos(page, ANCHOR_ID);
    expect(Math.abs(anchorAfter.x - anchorBefore.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(anchorAfter.y - anchorBefore.y)).toBeLessThanOrEqual(1);

    await page.close();
  }, 60000);

  test("the context menu is suppressed over the board and nowhere else", async () => {
    const page = await openBoard(stack);

    /** Arms a one-shot document-level `contextmenu` listener and reports whether the event was
     *  already default-prevented by the time it bubbled up. The board's own listener sits on the
     *  Pixi host, which is in this event's path, so it has run by then. */
    const nextContextMenuPrevented = () =>
      page.evaluate(
        () =>
          new Promise<boolean>((resolve) => {
            document.addEventListener("contextmenu", (e) => resolve(e.defaultPrevented), { once: true });
          }),
      );

    // ── over the board: suppressed, or the drag would be interrupted by a native menu ─────────────
    const onBoard = nextContextMenuPrevented();
    const center = await tokenViewportCenter(page);
    await page.mouse.move(center.x, center.y);
    await page.mouse.down({ button: "right" });
    await page.mouse.up({ button: "right" });
    expect(await onBoard).toBe(true);

    // ── outside the board: untouched, so right-click still behaves normally in the app chrome ─────
    const comms = await page.locator(".shell-comms-body").boundingBox();
    if (!comms) throw new Error("COMMS sidebar not visible");
    const offBoard = nextContextMenuPrevented();
    await page.mouse.move(comms.x + comms.width / 2, comms.y + comms.height / 2);
    await page.mouse.down({ button: "right" });
    await page.mouse.up({ button: "right" });
    expect(await offBoard).toBe(false);

    await page.close();
  }, 45000);

  // ── the camera bound (`combatView.ts`'s `clampView`) ──────────────────────────────────────────
  test("an absurd ~5000px cumulative drag cannot push the board off screen", async () => {
    const page = await openBoard(stack);

    const canvas = await canvasBox(page);
    await escapeDrag(page, canvas);
    const settled = await waitForSettled(page, ANCHOR_ID);

    // A generous tolerance (2 cells) absorbs the ordinary "viewport centre is inside the board, not
    // the whole board" slack the clamp allows near an edge — nowhere close to the thousands of px an
    // unbounded drag would produce. Read off the anchor token's REAL Pixi screen position, never off
    // `view` (see the module docblock's non-tautology note).
    const tolerance = 2 * CELL;
    expect(settled.x).toBeGreaterThanOrEqual(-tolerance);
    expect(settled.x).toBeLessThanOrEqual(canvas.width + tolerance);
    expect(settled.y).toBeGreaterThanOrEqual(-tolerance);
    expect(settled.y).toBeLessThanOrEqual(canvas.height + tolerance);

    // And the piece itself never moved — this is purely a camera test.
    expect(serverState(stack).combatants[ANCHOR_ID]?.pos).toEqual(ANCHOR_CELL);

    await page.close();
  }, 45000);

  // ── the case that discriminates a pan-only clamp from one applied at every write site (see item 8
  // in the flow docblock, and `assertCentreInsideBoard`'s own comment for why the token-inside-canvas
  // assertion above this one is too coarse to catch it). No pan gesture in either test below — the
  // escape is pure wheel-zoom, cursor parked off-centre near a canvas corner.
  test("a corner-anchored wheel-zoom IN cannot push the viewport centre outside the board", async () => {
    const page = await openBoard(stack);

    const canvas = await canvasBox(page);
    const corner = cornerPoint(canvas);
    await zoomAtToScale(page, corner, { target: MAX_SCALE, deltaY: -120 }); // deltaY < 0 -> zoom IN per `onWheel`

    await assertCentreInsideBoard(page, canvas);

    // Purely a camera test — the piece never moved.
    expect(serverState(stack).combatants[ANCHOR_ID]?.pos).toEqual(ANCHOR_CELL);

    await page.close();
  }, 45000);

  test("a corner-anchored wheel-zoom OUT cannot push the viewport centre outside the board", async () => {
    const page = await openBoard(stack);

    const canvas = await canvasBox(page);
    const corner = cornerPoint(canvas);
    await zoomAtToScale(page, corner, { target: MIN_SCALE, deltaY: 120 }); // deltaY > 0 -> zoom OUT per `onWheel`

    await assertCentreInsideBoard(page, canvas);

    expect(serverState(stack).combatants[ANCHOR_ID]?.pos).toEqual(ANCHOR_CELL);

    await page.close();
  }, 45000);
});
