/**
 * Flow — token-label placement geometry, against the LIVE renderer. Board token labels collide once
 * the local cluster is dense: two size-1 tokens in adjacent columns put their under-token labels
 * ~40px apart while each ~11-char label (`Cover (1/2)`) renders ~66px wide — tens of px of overlap
 * before `frontend/src/routes/home/labelLayout.ts`'s solver was wired into `pixiCombatBoard.ts`.
 * The flow was written as the RED WITNESS for that defect and is now the permanent regression guard
 * for the solver; it IS registered in `scripts/e2e-flows.ts`'s `FLOWS` list and expected green.
 *
 * Two fixtures, two tests, one stack:
 *
 *   - **The dense pair** (`label-layout-dense`) — two adjacent SIZE-1 "Cover" deployable sections
 *     (`spawnObjectGroup`, the SAME engine helper a real deploy uses — `Cover (1/2)`/`Cover (2/2)`)
 *     plus a mech, in one 2x2 neighbourhood. Placed straight into the seed rather than driven
 *     through the deploy gesture: this flow's only concern is label GEOMETRY, and
 *     `deployables.e2e.ts` covers the deploy flow itself.
 *   - **The crowded cluster** (`label-layout-cluster`) — a size-3 and a size-4 unit standing side by
 *     side, ringed by six size-1 units and a size-1/2 drone. The browser twin of
 *     `labelLayout.test.ts`'s `CLUSTER` fixture, on the same anchor cells, so a disagreement
 *     between the two tiers is a renderer-wiring defect rather than a fixture difference.
 *   - **The boxed-in unit** (`label-layout-boxed`) — four size-4 units walling one size-1 unit in
 *     north and south, with a size-1 unit on each flank closing the two side candidates in the gap
 *     between those walls. The browser twin of `labelLayout.test.ts`'s `BOXED` fixture. Nothing the
 *     solver can do places that unit's label, so it HIDES — and hovering or selecting the token
 *     reveals it on a raised layer (Phase 3.1/3.2 of `projects/crowded-label-placement.md`).
 *
 * Assertions (all via `__combatBoardDebug.getTokenBounds`/`getLabelBounds`/`getLabelStates` — never
 * scraped pixels):
 *   - **Positive control**: one label per placed token (proves the read isn't silently empty).
 *   - **Pairwise label-vs-label non-overlap**, 2px tolerance (the solver's own `GAP`).
 *   - **Label-vs-token non-occlusion**, for every token that is NOT the label's own. A label may sit
 *     on its own token — that is the size-2+ inside placement, asserted positively below.
 *   - **Inside placement**: every size-2+ unit's label rect lies wholly within its own token rect.
 *   - **Suffix survival**: both cover labels' actual rendered text ends `(n/m)`.
 *   - **Hiding**: the boxed-in unit's label reports `where: "hidden"`, is NOT drawn, and contributes
 *     no rect to `getLabelBounds` at all — which is what keeps the non-occlusion check above honest
 *     rather than quietly measuring a rect nobody can see.
 *   - **Reveal**: a real `page.mouse.move` onto that token's centre makes the label drawn, revealed
 *     and rect-reporting; moving off puts it back. Clicking the token does the same via SELECTION,
 *     proven with the pointer parked far away so hover can't be what's holding it open.
 *
 * WIDE (2400px) viewport, so the fixed top-left panel can't occlude tokens. SKIPs cleanly on a
 * browserless machine (`resolveChrome() === null`).
 *
 * Three screenshots (dense fixture, a mid-zoom view of it, and the crowded cluster) land in
 * `$E2E_SHOT_DIR`. All go through `shootPaintedFrame`, which waits for a genuinely painted canvas (a
 * pixel readback, not a fixed sleep) before writing the PNG — see the "Screenshot reliability +
 * mid-zoom gesture" section below for why. The mid-zoom shot is a real `page.mouse.wheel` gesture
 * anchored on the dense fixture's own mech; there is no debug-seam zoom setter to reach for instead.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { spawnObjectGroup } from "@lancer-vtt/rules";
import type { Page } from "playwright-core";
import type { Rect } from "../src/routes/home/labelLayout";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, waitForAppBoot } from "./harness";
import { gotoStage, loginAsGm } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "label-layout-dense";
const ENCOUNTER_NAME = "Label Cluster";
const MECH_NAME = "Warden";
const MECH_ID = "warden";
const SHOT_DIR = shotDir();
const DENSE_SHOT = process.env.LABEL_LAYOUT_SHOT ?? `${SHOT_DIR}/label-layout-dense.png`;
/** The mid-zoom shot — same dense cluster, after a real wheel-zoom gesture. */
const MID_ZOOM_SHOT = `${SHOT_DIR}/label-layout-mid-zoom.png`;

// The defect shape: two adjacent cover sections + a mech, one 2×2 cluster. Small, origin-adjacent
// coordinates so they land inside the default board regardless of how `mapRadius` centers the
// square grid.
const COVER_A = squareCell(2, 2);
const COVER_B = squareCell(3, 2);
const MECH_POS = squareCell(2, 3);

/** The crowded-cluster fixture's own encounter — seeded into the SAME stack as the dense pair. */
const CLUSTER_ENCOUNTER_ID = "label-layout-cluster";
const CLUSTER_ENCOUNTER_NAME = "Crowded Cluster";
const CLUSTER_SHOT = `${SHOT_DIR}/label-layout-cluster.png`;
/** The boxed-in fixture's shot — the hidden label's tick mark, with nothing hovered. */
const BOXED_SHOT = `${SHOT_DIR}/label-layout-boxed.png`;

/**
 * The crowded cluster, by ANCHOR cell — the browser twin of `labelLayout.test.ts`'s `CLUSTER`, on
 * the same cells at the same sizes. `pos` is the anchor and the renderer derives the footprint box
 * from it (`combatCells.ts`'s `footprintBox`: an even-size unit anchors at its min corner, an odd
 * one at its centre), so the size-3 at (4,4) covers cols 3-5 / rows 3-5 and the size-4 at (6,3)
 * covers cols 6-9 / rows 3-6 — side by side, with every size-1 orthogonally adjacent to the size-3.
 * All of it sits well inside the default 17x17 board (`mapRadius: 8` ⇒ cells 0..16 on both axes).
 *
 * Names are 9 characters or fewer, but that is no longer a CONSTRAINT — it was one under the Phase-1
 * solver, which cleared this cluster up to ~80px of label width and not at the ~88px a full
 * 14-character name reaches (label width is measured off the rendered text,
 * `text.width + 2 * TOKEN_LABEL_PAD_X`). Phase 2's edge-sliding candidates and cost solve closed
 * that: the unit fixture now solves the same cluster clean at 88px and on past it, swept to 104px
 * (`labelLayout.test.ts`, "it still clears at FULL-width labels"). The names are left as they are
 * because lengthening one would change what this flow asserts without testing anything new, not
 * because a longer one would redden it.
 */
const CLUSTER_UNITS: { id: string; name: string; size: number; col: number; row: number }[] = [
  { id: "big-3", name: "Bulwark", size: 3, col: 4, row: 4 },
  { id: "big-4", name: "Leviathan", size: 4, col: 6, row: 3 },
  { id: "s1-n-a", name: "Scout", size: 1, col: 3, row: 2 },
  { id: "s1-n-b", name: "Sentry", size: 1, col: 4, row: 2 },
  { id: "s1-n-c", name: "Picket", size: 1, col: 5, row: 2 },
  { id: "s1-w", name: "Warden", size: 1, col: 2, row: 4 },
  { id: "s1-s-a", name: "Vandal", size: 1, col: 3, row: 6 },
  { id: "s1-s-b", name: "Lancer", size: 1, col: 5, row: 6 },
  { id: "drone", name: "Mite", size: 0.5, col: 2, row: 6 },
];

/** Every size-2+ unit in {@link CLUSTER_UNITS} — the ones whose labels must land INSIDE their own
 *  footprint. `Math.ceil` is the footprint rule's own rounding, so the size-1/2 drone counts as a
 *  1-cell unit here exactly as the renderer treats it. */
const CLUSTER_BIG_IDS = CLUSTER_UNITS.filter((u) => Math.max(1, Math.ceil(u.size)) >= 2).map((u) => u.id);

/** The boxed-in fixture's own encounter — seeded into the SAME stack as the other two. */
const BOXED_ENCOUNTER_ID = "label-layout-boxed";
const BOXED_ENCOUNTER_NAME = "Boxed In";
/** The one unit in {@link BOXED_UNITS} whose label the solver cannot place anywhere. */
const BOXED_ID = "boxed";
/** The cell {@link BOXED_ID} stands on, keyed the way `getCellScreenPos` wants it. */
const BOXED_CELL_KEY = "8,8";
/** The west flank's id and cell. The selection case hovers it as a CONTROL — a label the pointer
 *  demonstrably raises and lowers — so that "the boxed label is still revealed" is read inside a
 *  window the board has provably processed, rather than immediately after a move that may not have
 *  been handled yet. */
const FLANK_W_ID = "flank-w";
const FLANK_W_CELL_KEY = "7,8";
/** An empty cell well clear of every unit in the fixture — where the pointer parks to prove a reveal
 *  ENDED, and to prove the selection reveal isn't secretly a hover one. */
const EMPTY_CELL_KEY = "14,14";

/**
 * One size-1 unit with nowhere at all to put its name, and six units making sure of it. The browser
 * twin of `labelLayout.test.ts`'s `BOXED` fixture, on the same anchor cells at the same sizes — the
 * unit tier proves the hiding is forced at every label width the renderer can produce (40-104px), so
 * a disagreement here is a renderer-wiring defect rather than a fixture difference.
 *
 * `pos` is the ANCHOR cell and the renderer derives the footprint box from it (`combatCells.ts`'s
 * `footprintBox`: an even-size unit anchors at its min corner), so the four size-4s cover
 * `cols 4-11 / rows 4-7` and `cols 4-11 / rows 9-12` — two solid walls with row 8 between them. The
 * walls are deliberately WIDER than the candidate list can slide (±80px = two cells either way from
 * the token's own column), which is what makes the hiding hold at any label width instead of only at
 * the one this fixture's names happen to render at. The two flanks then close the E and W compass
 * candidates, the only two that sit in the row-8 gap. All of it fits the default 17x17 board.
 */
const BOXED_UNITS: { id: string; name: string; size: number; col: number; row: number }[] = [
  { id: "big-nw", name: "Rampart", size: 4, col: 4, row: 4 },
  { id: "big-ne", name: "Bastion", size: 4, col: 8, row: 4 },
  { id: "big-sw", name: "Redoubt", size: 4, col: 4, row: 9 },
  { id: "big-se", name: "Barbican", size: 4, col: 8, row: 9 },
  { id: FLANK_W_ID, name: "Hasp", size: 1, col: 7, row: 8 },
  { id: "flank-e", name: "Latch", size: 1, col: 9, row: 8 },
  { id: BOXED_ID, name: "Wedge", size: 1, col: 8, row: 8 },
];

function boxedEncounter(): EncounterState {
  let s = emptyEncounter(BOXED_ENCOUNTER_ID, BOXED_ENCOUNTER_NAME, "2d-square");
  for (const u of BOXED_UNITS) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: clusterCombatant(u) })).state;
  }
  return s;
}

/** The cluster unit that carries five statuses (`turn-state-on-the-map` 3.1): at size 1 its status
 *  letters sit in a row above the cell (its peak mark hangs from the hex's peak), capped at three boxes, and
 *  that row is an obstacle every label must stay off. */
const STATUSED_ID = "s1-n-b";
const FIVE_STATUSES = ["Impaired", "Slowed", "Jammed", "Lock On", "Shredded"];

function clusterCombatant(u: { id: string; name: string; size: number; col: number; row: number }): Combatant {
  return {
    id: u.id,
    kind: "npc",
    name: u.name,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: u.size, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: u.id === STATUSED_ID ? FIVE_STATUSES.map((name) => ({ name, expiry: { kind: "until_removed" } })) : [],
    pos: squareCell(u.col, u.row),
    controllerSlotId: null,
  };
}

function clusterEncounter(): EncounterState {
  let s = emptyEncounter(CLUSTER_ENCOUNTER_ID, CLUSTER_ENCOUNTER_NAME, "2d-square");
  for (const u of CLUSTER_UNITS) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: clusterCombatant(u) })).state;
  }
  return s;
}

function mechCombatant(): Combatant {
  return {
    id: MECH_ID,
    kind: "mech",
    name: MECH_NAME,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: MECH_POS,
    controllerSlotId: null,
  };
}

/** Two adjacent SIZE-1 "Cover" deployable sections + one mech, placed directly via `add_combatant`
 *  with `pos` already set — `add_combatant` has no occupancy check, that's
 *  `move_token`/`place_token`'s job. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  const sections = unwrap(
    spawnObjectGroup({
      groupId: "cover",
      name: "Cover",
      sectionCount: 2,
      kind: "deployable",
      objectProfile: { cover: "hard", blocksMovement: true, blocksSight: true },
    }),
  );
  const placed = sections.map((section, i) => ({ ...section, pos: i === 0 ? COVER_A : COVER_B }));
  for (const section of placed) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: section })).state;
  }
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mechCombatant() })).state;
  return s;
}

/** Put the encounter on the table server-side (the real `set_table_scene` game command). */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

/** Signed AABB intersection extents. Positive on both axes ⇒ the rects genuinely intersect; the
 *  magnitudes are the evidence (how many px of overlap, not just "some"). */
function intersection(a: Rect, b: Rect): { ix: number; iy: number } {
  return {
    ix: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x),
    iy: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y),
  };
}

/** AABB overlap with a small tolerance — the solver's own 2px `GAP` between adjacent rects, so a
 *  hairline touch from sub-pixel rendering doesn't misfire as a collision. */
function overlaps(a: Rect, b: Rect, tolerance = 2): boolean {
  const { ix, iy } = intersection(a, b);
  return ix > tolerance && iy > tolerance;
}

/** True when `inner` lies wholly within `outer`. The 1px slack absorbs the sub-pixel difference
 *  between the pill's measured `text.width + padding` and what Pixi actually laid out; the claim
 *  under test is "the label is inside its own footprint", and a size-3 footprint is 120px against a
 *  label tens of px narrower, so a hairline tolerance cannot let a genuinely-outside label pass. */
function containsWithin(outer: Rect, inner: Rect, tolerance = 1): boolean {
  return (
    inner.x >= outer.x - tolerance &&
    inner.y >= outer.y - tolerance &&
    inner.x + inner.w <= outer.x + outer.w + tolerance &&
    inner.y + inner.h <= outer.y + outer.h + tolerance
  );
}

// ── Screenshot reliability + mid-zoom gesture ───────────────────────────────────────────────────
//
// `window.__combatBoardDebug` is installed by `CombatStage.tsx` BEFORE Pixi paints its first frame,
// so a screenshot gated only on that debug seam existing — or on it reporting the right token/label
// COUNTS, as the positive-control `waitFor` below does — can race a still-unpainted canvas and
// produce a fully blank board while every geometry assertion passes, because those assertions read
// JS state, never pixels. `shootPaintedFrame` below is the one path every screenshot in this flow
// goes through, so a blank PNG can never silently land in `$E2E_SHOT_DIR`.

/** A token's live world-space position (container-local, unaffected by pan/zoom) — via the debug seam. */
function tokenWorldPos(page: Page, id: string): Promise<{ x: number; y: number } | null> {
  return page.evaluate((tokenId) => window.__combatBoardDebug?.getTokenPos(tokenId) ?? null, id);
}

/** A token's live CANVAS-RELATIVE screen position (the view transform already applied) — moves
 *  with pan/zoom, unlike {@link tokenWorldPos}. */
function tokenScreenPos(page: Page, id: string): Promise<{ x: number; y: number } | null> {
  return page.evaluate((tokenId) => window.__combatBoardDebug?.getTokenScreenPos(tokenId) ?? null, id);
}

/** The board's own `<canvas>` element bounding box, in viewport px — `tokenScreenPos` is
 *  canvas-relative, so a real mouse gesture needs this offset added to land on the right pixel. */
async function canvasBox(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
  if (!box) throw new Error("combat canvas not found");
  return box;
}

/** `id`'s live rendered point in VIEWPORT px — where a real mouse gesture has to land to anchor a
 *  zoom on it. */
async function tokenViewportPoint(page: Page, id: string): Promise<{ x: number; y: number }> {
  const [box, s] = await Promise.all([canvasBox(page), tokenScreenPos(page, id)]);
  if (!s) throw new Error(`token screen position unavailable: ${id}`);
  return { x: box.x + s.x, y: box.y + s.y };
}

/** Derive the board's live camera scale off two known tokens' world-vs-screen positions. Reading
 *  React's own `view` state directly would be tautological (it's the very state a zoom gesture is
 *  supposed to move); this reads what the renderer actually did with it. */
async function liveScale(page: Page): Promise<number> {
  const [aWorld, bWorld, aScreen, bScreen] = await Promise.all([
    tokenWorldPos(page, "cover:0"),
    tokenWorldPos(page, "cover:1"),
    tokenScreenPos(page, "cover:0"),
    tokenScreenPos(page, "cover:1"),
  ]);
  if (!aWorld || !bWorld || !aScreen || !bScreen) throw new Error("cover:0/cover:1 position(s) unavailable for scale derivation");
  const worldDx = bWorld.x - aWorld.x;
  if (Math.abs(worldDx) < 1) throw new Error("cover:0/cover:1 coincide in world x — cannot derive scale from this pair");
  return (bScreen.x - aScreen.x) / worldDx;
}

/** Zoom IN at a screen point via real wheel notches — `deltaY < 0` zooms IN per
 *  `CombatStage.tsx`'s `onWheel`. Anchoring on the fixture's own mech (rather than the canvas
 *  centre) keeps the dense cluster on screen after zooming, since the fixture is seeded near the
 *  board's origin, not necessarily its geometric centre. There is no debug-seam zoom setter to
 *  reach for instead — `__combatBoardDebug` has no `setView`/`setZoom`, so real wheel input is the
 *  only way to drive zoom from a test. */
async function zoomInAt(page: Page, at: { x: number; y: number }, notches: number): Promise<void> {
  await page.mouse.move(at.x, at.y);
  for (let i = 0; i < notches; i++) {
    await page.mouse.wheel(0, -120);
  }
}

/**
 * Read back whether the board canvas has actually painted non-blank content.
 *
 * Draws the live canvas onto an offscreen 2D canvas — the source has no `preserveDrawingBuffer`,
 * so reading it back directly risks a browser-cleared WebGL backbuffer, whereas `drawImage` samples
 * the canvas's current composited bitmap, which is stable to read from synchronously right after.
 * Scans for any pixel that differs from the first: a genuinely blank/unpainted frame is perfectly
 * uniform (just the solid stage background, nothing else), so this is discriminating — it
 * fails on exactly the race it exists to catch, not merely on "canvas element missing."
 */
async function isCanvasPainted(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const canvas = document.querySelector(".combat-stage-pixi-host canvas") as HTMLCanvasElement | null;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return false;
    const off = document.createElement("canvas");
    off.width = canvas.width;
    off.height = canvas.height;
    const ctx = off.getContext("2d");
    if (!ctx) return false;
    ctx.drawImage(canvas, 0, 0);
    const { data } = ctx.getImageData(0, 0, off.width, off.height);
    const r0 = data[0];
    const g0 = data[1];
    const b0 = data[2];
    const a0 = data[3];
    for (let i = 4; i < data.length; i += 4) {
      if (data[i] !== r0 || data[i + 1] !== g0 || data[i + 2] !== b0 || data[i + 3] !== a0) return true;
    }
    return false;
  });
}

/** Wait for a real painted frame, THEN shoot — see the section header above for why the wait is
 *  necessary (a debug-state-only gate can race the paint) and why the check is a pixel readback,
 *  not a fixed sleep. */
/**
 * Screenshots are a SIDE ARTIFACT of this flow, never part of its contract — the contract is the
 * label geometry asserted above. So a shot that can't be proven painted is **skipped loudly, not
 * thrown**: this flow is registered in the serial gate, and a screenshot helper must never be able
 * to redden the suite. The failure mode that motivates this is portability, not flakiness — the
 * paint check reads pixels back via `drawImage` + `getImageData`, which works here because Pixi
 * falls back to Canvas2D under headless Chrome (WebGPU unavailable), but a GPU-backed chromium
 * taking Pixi's WebGL path can read back blank when `preserveDrawingBuffer` isn't set (and
 * `pixiCombatBoard.ts`'s `app.init()` never sets it). On such a machine the honest outcome is "no
 * PNG plus a visible warning", never a red gate and never a silently-blank PNG.
 */
async function shootPaintedFrame(page: Page, path: string, label: string): Promise<void> {
  try {
    await waitFor(() => isCanvasPainted(page), `${label}: canvas painted a non-blank frame before screenshot`);
  } catch {
    console.warn(`[label-layout] SKIPPED screenshot ${path} — could not confirm a painted frame (${label}). No PNG written; the geometry assertions are unaffected.`);
    return;
  }
  await page.screenshot({ path });
}


/** Every live label's placement KIND + whether it is drawn + whether it is in the raised
 *  hover/selection layer — the seam Phase 3.1/3.2 added (`pixiCombatBoard.ts`'s
 *  `debugLabelStates`). `getLabelBounds` deliberately omits a label that isn't drawn, so this is the
 *  read that distinguishes "hidden" from "this token has no label at all". */
function labelStates(page: Page): Promise<Record<string, { where: string; drawn: boolean; revealed: boolean }>> {
  return page.evaluate(() => window.__combatBoardDebug!.getLabelStates());
}

/**
 * A cell's centre in VIEWPORT px, once the board's transform has stopped moving.
 *
 * `getCellScreenPos` is canvas-relative and already carries the live pan/zoom, so this is the
 * accurate way to aim a real mouse gesture at a known square — `getTokenScreenPos` hands back the
 * token container's TOP-LEFT, which for a 40px token is a corner, and turning that into a centre
 * needs the camera scale the accessor exists to spare the caller.
 *
 * The settle loop is not decoration and not a sleep: the board centres itself on its first
 * `ResizeObserver` measure, so a position read before that lands describes a transform that is about
 * to change and the gesture misses. Two consecutive identical reads is the observable form of "the
 * camera has stopped".
 */
async function settledCellViewportPoint(page: Page, key: string): Promise<{ x: number; y: number }> {
  const seen: { last: { x: number; y: number } | null; stable: { x: number; y: number } | null } = { last: null, stable: null };
  await waitFor(
    async () => {
      const p = await page.evaluate((k) => window.__combatBoardDebug?.getCellScreenPos(k) ?? null, key);
      if (!p) {
        seen.last = null;
        return false;
      }
      const prev = seen.last;
      seen.last = p;
      if (!prev || Math.abs(prev.x - p.x) > 0.5 || Math.abs(prev.y - p.y) > 0.5) return false;
      seen.stable = p;
      return true;
    },
    `cell ${key} screen position settled (board finished centring)`,
  );
  const box = await canvasBox(page);
  const stable = seen.stable!;
  return { x: box.x + stable.x, y: box.y + stable.y };
}

/** Boot a GM page onto one seeded encounter and wait until every one of its tokens is mounted.
 *  Returns the page; the caller closes it. */
async function openBoxedBoard(stack: Stack): Promise<Page> {
  const page = await stack.newPage();
  await page.setViewportSize({ width: 2400, height: 1400 });
  await loginAsGm(page, stack.frontendUrl);
  await setActive(stack, BOXED_ENCOUNTER_ID);
  await gotoStage(page, stack, BOXED_ENCOUNTER_ID);
  await waitForAppBoot(page.locator(".combat-stage-wrap"), "boxed fixture: board rendered");
  await waitForAppBoot(page.locator(".combat-stage-wrap"), "boxed fixture: combat stage mounted");
  await waitFor(() => page.evaluate(() => window.__combatBoardDebug !== undefined), "boxed fixture: board debug seam installed");
  // The positive window every assertion below sits inside: all 7 tokens built. Deliberately counted
  // off `getTokenBounds` and NOT `getLabelBounds` — one of the 7 labels is expected to be absent
  // from the latter, which is the whole point of the fixture.
  await waitFor(
    async () => {
      const tokens = await page.evaluate(() => Object.keys(window.__combatBoardDebug?.getTokenBounds() ?? {}).length);
      return tokens === BOXED_UNITS.length;
    },
    `boxed fixture: all ${BOXED_UNITS.length} tokens mounted`,
  );
  // ...and every one of them has a solved label STATE, drawn or not, so a read below can never
  // sample a board mid-solve.
  await waitFor(
    async () => Object.keys(await labelStates(page)).length === BOXED_UNITS.length,
    `boxed fixture: all ${BOXED_UNITS.length} label states solved`,
  );
  return page;
}

describe.skipIf(chrome === null)("token label placement on a crowded board", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } },
        [CLUSTER_ENCOUNTER_ID]: { snapshot: { state: clusterEncounter() } },
        [BOXED_ENCOUNTER_ID]: { snapshot: { state: boxedEncounter() } },
      },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("labels don't overlap each other, don't occlude tokens, and every section keeps its (n/m) suffix", async () => {
    const gmPage = await stack.newPage();
    await gmPage.setViewportSize({ width: 2400, height: 1400 });
    await loginAsGm(gmPage, stack.frontendUrl);
    await setActive(stack, ENCOUNTER_ID);
    await gotoStage(gmPage, stack, ENCOUNTER_ID);
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gmPage.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });

    // Establish the positive window before reading anything — a fresh page can sample
    // `__combatBoardDebug` before `setTokens`'s first CREATE pass has built all 3 tokens/labels.
    await waitFor(
      async () => {
        const counts = await gmPage.evaluate(() => ({
          tokens: Object.keys(window.__combatBoardDebug?.getTokenBounds() ?? {}).length,
          labels: Object.keys(window.__combatBoardDebug?.getLabelBounds() ?? {}).length,
        }));
        return counts.tokens === 3 && counts.labels === 3;
      },
      "all 3 tokens + labels mounted",
    );

    const tokenBounds = await gmPage.evaluate(() => window.__combatBoardDebug!.getTokenBounds());
    const labelBounds = await gmPage.evaluate(() => window.__combatBoardDebug!.getLabelBounds());

    if (process.env.LABEL_LAYOUT_SHOT !== "0") {
      await shootPaintedFrame(gmPage, DENSE_SHOT, "dense fixture");
    }

    const labelList = Object.entries(labelBounds);
    const tokenList = Object.entries(tokenBounds);

    // Positive control — the read isn't silently empty (one label per placed token).
    expect(labelList.length).toBe(tokenList.length);

    // BOTH collision sets are computed BEFORE either is asserted, and the measured geometry is
    // dumped to the transcript first. A failing `expect` throws and aborts the test, so an
    // assert-then-compute shape would let the label-vs-label red shadow the label-vs-token red and
    // the second defect would never be witnessed at all — a red e2e is only one assertion deep.
    // Computing and logging up front means one run yields the evidence for both, whichever
    // assertion happens to throw.
    const overlappingLabelPairs: string[] = [];
    const labelOverlapDetail: string[] = [];
    for (const [i, [idA, rectA]] of labelList.entries()) {
      for (const [idB, rectB] of labelList.slice(i + 1)) {
        if (!overlaps(rectA, rectB)) continue;
        overlappingLabelPairs.push(`${idA}×${idB}`);
        const { ix, iy } = intersection(rectA, rectB);
        labelOverlapDetail.push(`${idA}×${idB}: ${ix.toFixed(1)}px horizontal × ${iy.toFixed(1)}px vertical`);
      }
    }

    const occludedPairs: string[] = [];
    const occlusionDetail: string[] = [];
    for (const [labelId, labelRect] of labelList) {
      for (const [tokenId, tokenRect] of tokenList) {
        if (!overlaps(labelRect, tokenRect)) continue;
        occludedPairs.push(`${labelId} over ${tokenId}`);
        const { ix, iy } = intersection(labelRect, tokenRect);
        occlusionDetail.push(`${labelId} over ${tokenId}: ${ix.toFixed(1)}px horizontal × ${iy.toFixed(1)}px vertical`);
      }
    }

    console.log("[label-layout] measured label rects:");
    for (const [id, r] of labelList) {
      console.log(`  ${id}  x=${r.x.toFixed(1)} y=${r.y.toFixed(1)} w=${r.w.toFixed(1)} h=${r.h.toFixed(1)}  text=${JSON.stringify(r.text)}`);
    }
    console.log("[label-layout] measured token rects:");
    for (const [id, r] of tokenList) {
      console.log(`  ${id}  x=${r.x.toFixed(1)} y=${r.y.toFixed(1)} w=${r.w.toFixed(1)} h=${r.h.toFixed(1)}`);
    }
    console.log(`[label-layout] label-vs-label overlaps (${overlappingLabelPairs.length}):`);
    for (const line of labelOverlapDetail) console.log(`  ${line}`);
    console.log(`[label-layout] label-vs-token occlusions (${occludedPairs.length}):`);
    for (const line of occlusionDetail) console.log(`  ${line}`);

    // Pairwise label-vs-label non-overlap. Today's static under-token layout is expected to fail
    // this (~26px of overlap) until `labelLayout.ts`'s solver is wired into the renderer.
    expect(overlappingLabelPairs).toEqual([]);

    // Label-vs-token non-occlusion — a displaced/oversized label must never sit on top of a token.
    expect(occludedPairs).toEqual([]);

    // Suffix survival — both cover sections' ACTUAL rendered text still ends `(n/m)`.
    const coverLabels = labelList.filter(([id]) => id.startsWith("cover:"));
    expect(coverLabels.length).toBe(2);
    for (const [, rect] of coverLabels) {
      expect(rect.text).toMatch(/\(\d+\/\d+\)$/);
    }

    // Mid-zoom screenshot — the SAME dense cluster, after a real wheel-zoom gesture.
    // `tokenBounds`/`labelBounds` above are world-space (unaffected by
    // pan/zoom — see `pixiCombatBoard.ts`'s `debugTokenBounds`/`debugLabelBounds`), so zooming here,
    // after every geometry assertion has already run, cannot retroactively affect them.
    if (process.env.LABEL_LAYOUT_SHOT !== "0") {
      const anchor = await tokenViewportPoint(gmPage, MECH_ID);
      await zoomInAt(gmPage, anchor, 9); // 1.08^9 ≈ 2.0x from the default 1.0x — comfortably mid-zoom, nowhere near MAX_SCALE=4
      await waitFor(async () => (await liveScale(gmPage)) > 1.7, "board zoomed to a mid-level scale (>1.7x)");
      await shootPaintedFrame(gmPage, MID_ZOOM_SHOT, "mid-zoom");
    }

    await gmPage.close();
  }, 60000);

  test("the crowded cluster: no label occludes a token that isn't its own, and every size 2+ unit labels inside its own footprint", async () => {
    const gmPage = await stack.newPage();
    await gmPage.setViewportSize({ width: 2400, height: 1400 });
    await loginAsGm(gmPage, stack.frontendUrl);
    await setActive(stack, CLUSTER_ENCOUNTER_ID);
    await gotoStage(gmPage, stack, CLUSTER_ENCOUNTER_ID);
    await waitForAppBoot(gmPage.locator(".combat-stage-wrap"), "crowded cluster: board rendered");
    await waitForAppBoot(gmPage.locator(".combat-stage-wrap"), "crowded cluster: combat stage mounted");
    await waitFor(() => gmPage.evaluate(() => window.__combatBoardDebug !== undefined), "crowded cluster: board debug seam installed");

    // Establish the positive window before reading anything — a fresh page can sample
    // `__combatBoardDebug` before `setTokens`'s first CREATE pass has built every token/label.
    await waitFor(
      async () => {
        const counts = await gmPage.evaluate(() => ({
          tokens: Object.keys(window.__combatBoardDebug?.getTokenBounds() ?? {}).length,
          labels: Object.keys(window.__combatBoardDebug?.getLabelBounds() ?? {}).length,
        }));
        return counts.tokens === CLUSTER_UNITS.length && counts.labels === CLUSTER_UNITS.length;
      },
      `crowded cluster: all ${CLUSTER_UNITS.length} tokens + labels mounted`,
    );

    const tokenBounds = await gmPage.evaluate(() => window.__combatBoardDebug!.getTokenBounds());
    const labelBounds = await gmPage.evaluate(() => window.__combatBoardDebug!.getLabelBounds());

    if (process.env.LABEL_LAYOUT_SHOT !== "0") {
      await shootPaintedFrame(gmPage, CLUSTER_SHOT, "crowded cluster");
    }

    const labelList = Object.entries(labelBounds);
    const tokenList = Object.entries(tokenBounds);

    // Positive control — the read isn't silently empty (one label per placed token).
    expect(labelList.length).toBe(tokenList.length);

    // Every defect set is computed BEFORE any of them is asserted, and the measured geometry is
    // dumped first — a failing `expect` throws and aborts the test, so an assert-as-you-go shape
    // would let the first red hide the others and a red e2e is only one assertion deep.
    const occludedPairs: string[] = [];
    const occlusionDetail: string[] = [];
    for (const [labelId, labelRect] of labelList) {
      for (const [tokenId, tokenRect] of tokenList) {
        // A label sitting on its OWN token is the size-2+ inside placement, asserted positively
        // below — it is the fix, not a defect.
        if (labelId === tokenId) continue;
        if (!overlaps(labelRect, tokenRect)) continue;
        occludedPairs.push(`${labelId} over ${tokenId}`);
        const { ix, iy } = intersection(labelRect, tokenRect);
        occlusionDetail.push(`${labelId} over ${tokenId}: ${ix.toFixed(1)}px horizontal x ${iy.toFixed(1)}px vertical`);
      }
    }

    const overlappingLabelPairs: string[] = [];
    const labelOverlapDetail: string[] = [];
    for (const [i, [idA, rectA]] of labelList.entries()) {
      for (const [idB, rectB] of labelList.slice(i + 1)) {
        if (!overlaps(rectA, rectB)) continue;
        overlappingLabelPairs.push(`${idA}x${idB}`);
        const { ix, iy } = intersection(rectA, rectB);
        labelOverlapDetail.push(`${idA}x${idB}: ${ix.toFixed(1)}px horizontal x ${iy.toFixed(1)}px vertical`);
      }
    }

    // The status rows above size-1 cells (here the statused unit's letters) are obstacles: no drawn
    // label may sit on one, its own included.
    const chromeRows = await gmPage.evaluate(() => window.__combatBoardDebug!.getChromeRowBounds());
    const labelsOnChromeRows: string[] = [];
    for (const [labelId, labelRect] of labelList) {
      for (const [rowId, rowRect] of Object.entries(chromeRows)) {
        if (overlaps(labelRect, rowRect)) labelsOnChromeRows.push(`${labelId} over ${rowId}'s status row`);
      }
    }

    // The size-2+ units: each label must lie wholly within its OWN footprint rect.
    const notInsideOwnFootprint: string[] = [];
    for (const id of CLUSTER_BIG_IDS) {
      const labelRect = labelBounds[id];
      const tokenRect = tokenBounds[id];
      if (!labelRect || !tokenRect) {
        notInsideOwnFootprint.push(`${id}: no ${labelRect ? "token" : "label"} bounds reported`);
        continue;
      }
      if (containsWithin(tokenRect, labelRect)) continue;
      notInsideOwnFootprint.push(
        `${id}: label (${labelRect.x.toFixed(1)},${labelRect.y.toFixed(1)} ${labelRect.w.toFixed(1)}x${labelRect.h.toFixed(1)}) not inside token (${tokenRect.x.toFixed(1)},${tokenRect.y.toFixed(1)} ${tokenRect.w.toFixed(1)}x${tokenRect.h.toFixed(1)})`,
      );
    }

    console.log("[label-layout] crowded cluster — measured label rects:");
    for (const [id, r] of labelList) {
      console.log(`  ${id}  x=${r.x.toFixed(1)} y=${r.y.toFixed(1)} w=${r.w.toFixed(1)} h=${r.h.toFixed(1)}  text=${JSON.stringify(r.text)}`);
    }
    console.log("[label-layout] crowded cluster — measured token rects:");
    for (const [id, r] of tokenList) {
      console.log(`  ${id}  x=${r.x.toFixed(1)} y=${r.y.toFixed(1)} w=${r.w.toFixed(1)} h=${r.h.toFixed(1)}`);
    }
    console.log(`[label-layout] crowded cluster — label-vs-token occlusions (${occludedPairs.length}):`);
    for (const line of occlusionDetail) console.log(`  ${line}`);
    console.log(`[label-layout] crowded cluster — label-vs-label overlaps (${overlappingLabelPairs.length}):`);
    for (const line of labelOverlapDetail) console.log(`  ${line}`);
    console.log(`[label-layout] crowded cluster — size 2+ labels NOT inside their own footprint (${notInsideOwnFootprint.length}):`);
    for (const line of notInsideOwnFootprint) console.log(`  ${line}`);

    // The property that must survive every phase of `projects/crowded-label-placement.md`.
    expect(occludedPairs).toEqual([]);
    expect(overlappingLabelPairs).toEqual([]);
    // Positive controls first: only the statused size-1 unit wears a row above its cell (every
    // peak mark hangs from its hex's peak, inside the drawn extent, `decisions/0197`), and its chrome carries
    // its five statuses. Then the obstacle claim.
    expect(Object.keys(chromeRows)).toEqual([STATUSED_ID]);
    const statused = await gmPage.evaluate((id) => window.__combatBoardDebug!.getTokenChrome(id), STATUSED_ID);
    expect(statused?.statuses).toEqual(["I", "S", "J", "L", "X"]);
    expect(labelsOnChromeRows).toEqual([]);
    // Phase 1's own claim: a size-2+ unit hosts its label inside its footprint.
    expect(notInsideOwnFootprint).toEqual([]);
    expect(CLUSTER_BIG_IDS).toEqual(["big-3", "big-4"]);

    await gmPage.close();
  }, 60000);

  test("the boxed-in unit: its label is hidden, reports no rect at all, and hovering the token reveals it on the raised layer", async () => {
    const gmPage = await openBoxedBoard(stack);

    // ── The hidden state ───────────────────────────────────────────────────────────────────────
    const before = await labelStates(gmPage);
    const hiddenIds = Object.entries(before).filter(([, st]) => st.where === "hidden").map(([id]) => id);
    console.log("[label-layout] boxed fixture — label states:");
    for (const [id, st] of Object.entries(before)) {
      console.log(`  ${id}  where=${st.where} drawn=${st.drawn} revealed=${st.revealed}`);
    }
    // Exactly the one unit the fixture boxes in, and no collateral damage to its two flanks. The
    // unit tier (`labelLayout.test.ts`, "a unit walled in on every side has its label HIDDEN")
    // proves this holds across every label width the renderer can produce, so a disagreement here
    // is a renderer-wiring defect.
    expect(hiddenIds).toEqual([BOXED_ID]);
    expect(before[BOXED_ID]).toEqual({ where: "hidden", drawn: false, revealed: false });

    // ...and it contributes NO rect. That is what keeps this flow's "no label occludes a foreign
    // token" checks honest — a hidden label occupies no pixels, so reporting its anchor rect would
    // be measuring geometry nobody can see.
    const hiddenBounds = await gmPage.evaluate(() => window.__combatBoardDebug!.getLabelBounds());
    expect(Object.keys(hiddenBounds)).not.toContain(BOXED_ID);
    // The read isn't empty for some unrelated reason — the other six labels are all there.
    expect(Object.keys(hiddenBounds).length).toBe(BOXED_UNITS.length - 1);

    // ── Hover reveals it ───────────────────────────────────────────────────────────────────────
    const tokenPoint = await settledCellViewportPoint(gmPage, BOXED_CELL_KEY);
    await gmPage.mouse.move(tokenPoint.x, tokenPoint.y);
    await waitFor(async () => (await labelStates(gmPage))[BOXED_ID]?.revealed === true, "hovering the boxed token raised its label");

    const revealed = await labelStates(gmPage);
    // `where` is unchanged — the reveal is a display-list move plus a visibility flip, NOT a
    // re-solve. If hovering re-solved the board this would read "attached" and the whole cluster's
    // geometry would be free to shift under the pointer.
    expect(revealed[BOXED_ID]).toEqual({ where: "hidden", drawn: true, revealed: true });
    const revealedBounds = await gmPage.evaluate(() => window.__combatBoardDebug!.getLabelBounds());
    expect(Object.keys(revealedBounds)).toContain(BOXED_ID);
    expect(revealedBounds[BOXED_ID]!.w).toBeGreaterThan(0);
    // It is drawn at the label ANCHOR — just under the token's bottom edge, horizontally centred on
    // it — since a hidden entry's solved offset is candidate 0's.
    const tokenRect = (await gmPage.evaluate(() => window.__combatBoardDebug!.getTokenBounds()))[BOXED_ID]!;
    const pill = revealedBounds[BOXED_ID]!;
    expect(pill.y).toBeGreaterThanOrEqual(tokenRect.y + tokenRect.h);
    expect(Math.abs(pill.x + pill.w / 2 - (tokenRect.x + tokenRect.w / 2))).toBeLessThan(1);

    // ── Leaving hover puts it back ─────────────────────────────────────────────────────────────
    const emptyPoint = await settledCellViewportPoint(gmPage, EMPTY_CELL_KEY);
    await gmPage.mouse.move(emptyPoint.x, emptyPoint.y);
    await waitFor(async () => (await labelStates(gmPage))[BOXED_ID]?.revealed === false, "leaving the boxed token lowered its label again");
    expect((await labelStates(gmPage))[BOXED_ID]).toEqual({ where: "hidden", drawn: false, revealed: false });
    const afterBounds = await gmPage.evaluate(() => window.__combatBoardDebug!.getLabelBounds());
    expect(Object.keys(afterBounds)).not.toContain(BOXED_ID);

    if (process.env.LABEL_LAYOUT_SHOT !== "0") {
      await shootPaintedFrame(gmPage, BOXED_SHOT, "boxed fixture");
    }

    await gmPage.close();
  }, 60000);

  test("the boxed-in unit: SELECTING the token reveals its label, and it stays revealed with the pointer parked on an empty cell", async () => {
    const gmPage = await openBoxedBoard(stack);
    expect((await labelStates(gmPage))[BOXED_ID]).toEqual({ where: "hidden", drawn: false, revealed: false });

    // Select by a real click on the token — the same press-to-select the select tool has always
    // done (`CombatStage.tsx`'s `hitTestToken` branch); nothing about this flow arms another tool.
    const tokenPoint = await settledCellViewportPoint(gmPage, BOXED_CELL_KEY);
    await gmPage.mouse.click(tokenPoint.x, tokenPoint.y);
    await waitFor(async () => (await labelStates(gmPage))[BOXED_ID]?.revealed === true, "clicking the boxed token raised its label");

    // The click leaves the pointer ON the token, so the reveal so far could be hover's doing. The
    // claim to prove is that it SURVIVES the pointer moving away — and reading the states straight
    // after a `mouse.move` to an empty cell would pass whether or not the board had processed that
    // move yet (a hollow positive, shape (c) in `CLAUDE.md`'s "Assertion races": nothing establishes
    // the window in which "still revealed" means anything). So establish the window with a label the
    // pointer demonstrably owns: hover the west flank, wait for its label to come up, then park on
    // the empty cell and wait for it to go back down. Once a hover reveal has risen and fallen, the
    // board has provably handled both moves, and anything still revealed is revealed by SELECTION.
    const flankPoint = await settledCellViewportPoint(gmPage, FLANK_W_CELL_KEY);
    await gmPage.mouse.move(flankPoint.x, flankPoint.y);
    await waitFor(async () => (await labelStates(gmPage))[FLANK_W_ID]?.revealed === true, "hovering the west flank raised its label");

    const emptyPoint = await settledCellViewportPoint(gmPage, EMPTY_CELL_KEY);
    await gmPage.mouse.move(emptyPoint.x, emptyPoint.y);
    await waitFor(async () => (await labelStates(gmPage))[FLANK_W_ID]?.revealed === false, "leaving the west flank lowered its label again");

    const states = await labelStates(gmPage);
    expect(states[BOXED_ID]).toEqual({ where: "hidden", drawn: true, revealed: true });
    // Discriminating control: the neighbours are neither selected nor hovered, so nothing about
    // moving the pointer raises a label on its own.
    expect(states[FLANK_W_ID]!.revealed).toBe(false);
    expect(states["flank-e"]!.revealed).toBe(false);
    expect(Object.keys(await gmPage.evaluate(() => window.__combatBoardDebug!.getLabelBounds()))).toContain(BOXED_ID);

    await gmPage.close();
  }, 60000);
});
