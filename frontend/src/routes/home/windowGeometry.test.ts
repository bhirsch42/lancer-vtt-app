import { describe, expect, it } from "bun:test";
import {
  DEFAULT_MIN,
  TOP_INSET,
  PAD_LEFT,
  PAD_TOP,
  SNAP_THRESHOLD,
  dock,
  expandDock,
  expandSpec,
  isPctGeometry,
  posToPct,
  pctToPx,
  px,
  pxToPct,
  resizeGeometry,
  resolveDockZone,
  resolveResizeSnap,
  resolveSnap,
  sizeToPct,
  zoneGeometry,
  type PxGeometry,
  type Rect,
  type PctGeometry,
  type Viewport,
} from "./windowGeometry";

const VP: Viewport = { w: 1440, h: 900 };

describe("pctToPx / pxToPct round-trip", () => {
  it("is identity for an in-bounds, above-min geometry", () => {
    const pct: PctGeometry = { x: 0.1, y: 0.1, w: 0.4, h: 0.4 };
    const back = pxToPct(pctToPx(pct, VP, DEFAULT_MIN), VP);
    expect(back.x).toBeCloseTo(pct.x, 10);
    expect(back.y).toBeCloseTo(pct.y, 10);
    expect(back.w).toBeCloseTo(pct.w, 10);
    expect(back.h).toBeCloseTo(pct.h, 10);
  });

  it("round-trips an arbitrary pixel rect through px→pct→px", () => {
    const rect = { pos: { x: 110, y: 28 }, size: { w: 660, h: 520 } };
    const back = pctToPx(pxToPct(rect, VP), VP, DEFAULT_MIN);
    expect(back.pos.x).toBeCloseTo(110, 6);
    expect(back.pos.y).toBeCloseTo(28, 6);
    expect(back.size.w).toBeCloseTo(660, 6);
    expect(back.size.h).toBeCloseTo(520, 6);
  });
});

describe("min-size clamp on restore", () => {
  it("floors width/height at the pixel minimum even when the percentage computes smaller", () => {
    const tiny: PctGeometry = { x: 0.1, y: 0.1, w: 0.05, h: 0.05 }; // 72px x 45px raw
    const out = pctToPx(tiny, VP, DEFAULT_MIN);
    expect(out.size.w).toBe(DEFAULT_MIN.w);
    expect(out.size.h).toBe(DEFAULT_MIN.h);
  });

  it("honors a custom min (e.g. COMPENDIUM 420x320)", () => {
    const min = { w: 420, h: 320 };
    const out = pctToPx({ x: 0.1, y: 0.1, w: 0.01, h: 0.01 }, VP, min);
    expect(out.size.w).toBe(420);
    expect(out.size.h).toBe(320);
  });

  it("leaves an above-min size untouched", () => {
    const out = pctToPx({ x: 0, y: 0.1, w: 0.5, h: 0.5 }, VP, DEFAULT_MIN);
    expect(out.size.w).toBeCloseTo(720, 6);
    expect(out.size.h).toBeCloseTo(450, 6);
  });
});

describe("position clamp keeps the card on-screen", () => {
  it("never lets the card slide under the top inset (top clamp)", () => {
    const out = pctToPx({ x: 0.1, y: -1, w: 0.3, h: 0.3 }, VP, DEFAULT_MIN);
    expect(out.pos.y).toBe(TOP_INSET - PAD_TOP); // card top == TOP_INSET
  });

  it("clamps a far-left position to the left edge", () => {
    const out = pctToPx({ x: -1, y: 0.1, w: 0.3, h: 0.3 }, VP, DEFAULT_MIN);
    expect(out.pos.x).toBe(-PAD_LEFT); // card left == 0
  });

  it("keeps a window reachable when reflowed onto a much smaller viewport", () => {
    // A window placed in the right half at desktop size, viewport shrinks to a phone-ish width.
    const small: Viewport = { w: 480, h: 640 };
    const out = pctToPx({ x: 0.7, y: 0.7, w: 0.4, h: 0.4 }, small, DEFAULT_MIN);
    expect(out.pos.x).toBeLessThanOrEqual(small.w - 128);
    expect(out.pos.y).toBeLessThanOrEqual(small.h - 108);
    expect(out.pos.x).toBeGreaterThanOrEqual(-PAD_LEFT);
  });
});

describe("expandSpec — pixel defaults", () => {
  it("expands a pixel default that re-derives to the same pixels at the same viewport", () => {
    const spec = px({ x: 110, y: 28, w: 660, h: 520 });
    const pct = expandSpec(spec, VP);
    const back = pctToPx(pct, VP, DEFAULT_MIN);
    expect(back.pos.x).toBeCloseTo(110, 6);
    expect(back.pos.y).toBeCloseTo(28, 6);
    expect(back.size.w).toBeCloseTo(660, 6);
    expect(back.size.h).toBeCloseTo(520, 6);
  });

  it("scales fluidly to a larger viewport (the whole point of percentages)", () => {
    const pct = expandSpec(px({ x: 0, y: 100, w: 720, h: 450 }), VP); // 50% wide on a 1440 viewport
    const wide: Viewport = { w: 2880, h: 1800 };
    const out = pctToPx(pct, wide, DEFAULT_MIN);
    expect(out.size.w).toBeCloseTo(1440, 6); // still 50% → twice the pixels
    expect(out.size.h).toBeCloseTo(900, 6);
  });
});

describe("expandDock — edge-dock sugar (Phase 2 math)", () => {
  it("right-docks to a full-height rail pinned to the right edge", () => {
    const rect = expandDock({ kind: "dock", edge: "right", w: 380, margin: 0 }, VP);
    expect(rect.size.w).toBe(380);
    // card right edge sits at the viewport right edge
    const cardLeft = rect.pos.x + PAD_LEFT;
    expect(cardLeft + rect.size.w).toBeCloseTo(VP.w, 6);
    // card top sits just under the top inset, height fills to the bottom
    expect(rect.pos.y + PAD_TOP).toBe(TOP_INSET);
    expect(rect.size.h).toBe(VP.h - TOP_INSET);
  });

  it("left-docks to the left edge", () => {
    const rect = expandDock({ kind: "dock", edge: "left", w: 300, margin: 12 }, VP);
    expect(rect.size.w).toBe(300);
    expect(rect.pos.x + PAD_LEFT).toBe(12); // card left == margin
  });

  it("top-docks to a full-width strip", () => {
    const rect = expandDock({ kind: "dock", edge: "top", h: 200, margin: 0 }, VP);
    expect(rect.size.h).toBe(200);
    expect(rect.size.w).toBe(VP.w);
    expect(rect.pos.y + PAD_TOP).toBe(TOP_INSET);
  });

  it("expandSpec(dock) yields percentages that re-derive to the docked rail", () => {
    const pct = expandSpec({ kind: "dock", edge: "right", w: 420 }, VP);
    const back = pctToPx(pct, VP, DEFAULT_MIN);
    expect(back.size.w).toBeCloseTo(420, 6);
    expect(back.pos.x + PAD_LEFT + back.size.w).toBeCloseTo(VP.w, 6);
  });
});

describe("dock — edge-dock authoring sugar (Phase 2 preset config)", () => {
  it("tags a dock spec the manager expands to a right rail (same as the raw spec)", () => {
    const spec = dock({ edge: "right" });
    expect(spec).toEqual({ kind: "dock", edge: "right" });
    const back = pctToPx(expandSpec(spec, VP), VP, DEFAULT_MIN);
    // Default thickness, pinned to the right edge under the top inset.
    expect(back.size.w).toBeCloseTo(380, 6);
    expect(back.pos.x + PAD_LEFT + back.size.w).toBeCloseTo(VP.w, 6);
    expect(back.pos.y + PAD_TOP).toBeCloseTo(TOP_INSET, 6);
  });

  it("carries through an explicit width / margin", () => {
    expect(dock({ edge: "left", w: 300, margin: 12 })).toEqual({ kind: "dock", edge: "left", w: 300, margin: 12 });
  });
});

describe("field-wise conversions (drag/resize → store)", () => {
  it("posToPct / sizeToPct match the full codec", () => {
    expect(posToPct({ x: 144, y: 90 }, VP)).toEqual({ x: 0.1, y: 0.1 });
    expect(sizeToPct({ w: 576, h: 360 }, VP)).toEqual({ w: 0.4, h: 0.4 });
  });
});

describe("resolveSnap — snap-during-drag (viewport edges)", () => {
  const card: Rect = { x: 200, y: 200, w: 400, h: 300 };

  it("snaps the left edge to the viewport left edge within threshold", () => {
    const out = resolveSnap({ ...card, x: 5 }, [], VP); // left edge 5px from 0
    expect(out.x).toBe(0);
    expect(out.w).toBe(400); // size unchanged
  });

  it("snaps the top edge to the top-inset line (workspace top)", () => {
    const out = resolveSnap({ ...card, y: TOP_INSET + 6 }, [], VP);
    expect(out.y).toBe(TOP_INSET);
  });

  it("snaps the right edge to the viewport right edge", () => {
    // right edge at vp.w - 4 → pull the whole card right by 4
    const out = resolveSnap({ ...card, x: VP.w - card.w - 4 }, [], VP);
    expect(out.x + out.w).toBe(VP.w);
  });

  it("leaves a rect untouched when no edge is within threshold", () => {
    const out = resolveSnap(card, [], VP);
    expect(out).toEqual(card);
  });

  it("does not snap an edge just beyond the threshold", () => {
    const out = resolveSnap({ ...card, x: SNAP_THRESHOLD + 1 }, [], VP);
    expect(out.x).toBe(SNAP_THRESHOLD + 1);
  });

  it("snaps each axis independently (left edge to 0, top stays free)", () => {
    const out = resolveSnap({ x: 3, y: 400, w: 400, h: 300 }, [], VP);
    expect(out.x).toBe(0);
    expect(out.y).toBe(400);
  });
});

describe("resolveSnap — window-to-window alignment", () => {
  const neighbor: Rect = { x: 500, y: 250, w: 300, h: 400 };

  it("aligns the dragged left edge to a neighbour's left edge", () => {
    const out = resolveSnap({ x: 503, y: 700, w: 200, h: 150 }, [neighbor], VP);
    expect(out.x).toBe(500); // left-aligned
  });

  it("abuts the dragged left edge against a neighbour's right edge", () => {
    const rightEdge = neighbor.x + neighbor.w; // 800
    const out = resolveSnap({ x: rightEdge + 5, y: 700, w: 200, h: 150 }, [neighbor], VP);
    expect(out.x).toBe(rightEdge); // sits flush to the right of the neighbour
  });

  it("aligns the dragged top edge to a neighbour's top edge", () => {
    const out = resolveSnap({ x: 100, y: neighbor.y + 4, w: 200, h: 150 }, [neighbor], VP);
    expect(out.y).toBe(neighbor.y);
  });

  it("picks the nearest of several candidate lines", () => {
    const a: Rect = { x: 300, y: 0, w: 100, h: 100 }; // right edge 400
    const b: Rect = { x: 600, y: 0, w: 100, h: 100 }; // left edge 600
    // dragged left edge at 404 → nearest line is a.right (400), 4px away
    const out = resolveSnap({ x: 404, y: 500, w: 120, h: 120 }, [a, b], VP);
    expect(out.x).toBe(400);
  });
});

describe("resolveDockZone — halves + maximize", () => {
  it("returns maximize for a cursor at the top edge", () => {
    expect(resolveDockZone({ x: 700, y: TOP_INSET + 4 }, VP)).toBe("maximize");
    expect(resolveDockZone({ x: 700, y: 0 }, VP)).toBe("maximize");
  });

  it("returns left for a cursor at the left edge", () => {
    expect(resolveDockZone({ x: 4, y: 500 }, VP)).toBe("left");
  });

  it("returns right for a cursor at the right edge", () => {
    expect(resolveDockZone({ x: VP.w - 3, y: 500 }, VP)).toBe("right");
  });

  it("top edge wins the top corners (maximize beats left/right)", () => {
    expect(resolveDockZone({ x: 2, y: 2 }, VP)).toBe("maximize");
    expect(resolveDockZone({ x: VP.w - 2, y: 2 }, VP)).toBe("maximize");
  });

  it("returns null in the interior", () => {
    expect(resolveDockZone({ x: 700, y: 450 }, VP)).toBe(null);
  });
});

describe("zoneGeometry — the rectangle a dock zone fills", () => {
  it("left half fills the left half of the workspace under the top inset", () => {
    const g = zoneGeometry("left", VP);
    expect(g.size.w).toBe(VP.w / 2);
    expect(g.size.h).toBe(VP.h - TOP_INSET);
    expect(g.pos.x + PAD_LEFT).toBe(0); // card left at the screen left
    expect(g.pos.y + PAD_TOP).toBe(TOP_INSET); // card top under the top inset
  });

  it("right half fills the right half, pinned to the right edge", () => {
    const g = zoneGeometry("right", VP);
    expect(g.size.w).toBe(VP.w / 2);
    expect(g.pos.x + PAD_LEFT + g.size.w).toBe(VP.w); // card right at the screen right
    expect(g.pos.x + PAD_LEFT).toBe(VP.w / 2);
  });

  it("maximize fills the whole workspace below the top inset", () => {
    const g = zoneGeometry("maximize", VP);
    expect(g.size.w).toBe(VP.w);
    expect(g.size.h).toBe(VP.h - TOP_INSET);
    expect(g.pos.x + PAD_LEFT).toBe(0);
    expect(g.pos.y + PAD_TOP).toBe(TOP_INSET);
  });

  it("a zone geometry round-trips through the %-codec back to the same rect", () => {
    const g = zoneGeometry("right", VP);
    const back = pctToPx(pxToPct(g, VP), VP, DEFAULT_MIN);
    expect(back.pos.x + PAD_LEFT + back.size.w).toBeCloseTo(VP.w, 6);
  });
});

describe("resizeGeometry — per-handle delta → geometry (Phase 4)", () => {
  // A 400×300 card whose top-left sits at (200,100): right edge 600, bottom edge 400.
  const base: PxGeometry = { pos: { x: 200, y: 100 }, size: { w: 400, h: 300 } };

  it("E grows width only, origin (left edge) pinned", () => {
    const out = resizeGeometry({ handle: "e", base, delta: { dx: 40, dy: 0 } });
    expect(out.pos).toEqual({ x: 200, y: 100 }); // origin unchanged
    expect(out.size).toEqual({ w: 440, h: 300 });
  });

  it("S grows height only, origin (top edge) pinned", () => {
    const out = resizeGeometry({ handle: "s", base, delta: { dx: 0, dy: 30 } });
    expect(out.pos).toEqual({ x: 200, y: 100 });
    expect(out.size).toEqual({ w: 400, h: 330 });
  });

  it("SE reduces to the old single-grip behaviour (size only, origin pinned)", () => {
    const out = resizeGeometry({ handle: "se", base, delta: { dx: 50, dy: 50 } });
    expect(out.pos).toEqual({ x: 200, y: 100 });
    expect(out.size).toEqual({ w: 450, h: 350 });
  });

  it("W MOVES the origin and pins the right edge", () => {
    // Drag the left edge 50px to the RIGHT → narrower, origin shifts right, right edge stays at 600.
    // Permissive min so the clamp doesn't interfere — the min-pin case is its own test below.
    const out = resizeGeometry({ handle: "w", base, delta: { dx: 50, dy: 0 }, min: { w: 50, h: 50 } });
    expect(out.size.w).toBe(350);
    expect(out.pos.x).toBe(250); // origin moved right
    expect(out.pos.x + out.size.w).toBe(600); // right edge pinned
    expect(out.pos.y).toBe(100); // Y untouched
  });

  it("W dragging left grows the card leftward, right edge still pinned", () => {
    const out = resizeGeometry({ handle: "w", base, delta: { dx: -50, dy: 0 } });
    expect(out.size.w).toBe(450);
    expect(out.pos.x).toBe(150);
    expect(out.pos.x + out.size.w).toBe(600);
  });

  it("N MOVES the origin and pins the bottom edge", () => {
    const out = resizeGeometry({ handle: "n", base, delta: { dx: 0, dy: 50 } });
    expect(out.size.h).toBe(250);
    expect(out.pos.y).toBe(150); // origin moved down
    expect(out.pos.y + out.size.h).toBe(400); // bottom pinned
    expect(out.pos.x).toBe(200); // X untouched
  });

  // The subtle case: top/left origin-move + opposite-edge pin + min clamp.
  it("W shrunk past min: width floors at min AND the right edge stays pinned (origin recomputed)", () => {
    const min = { w: 380, h: 180 };
    // dx +100 would give w=300 (< 380): clamp to 380, origin pinned off the fixed right edge (600).
    const out = resizeGeometry({ handle: "w", base, delta: { dx: 100, dy: 0 }, min });
    expect(out.size.w).toBe(380); // floored at min
    expect(out.pos.x + out.size.w).toBe(600); // right edge STILL pinned
    expect(out.pos.x).toBe(220); // origin = right(600) − minW(380)
  });

  it("N shrunk past min: height floors at min AND the bottom edge stays pinned", () => {
    const min = { w: 380, h: 180 };
    const out = resizeGeometry({ handle: "n", base, delta: { dx: 0, dy: 200 }, min }); // raw h=100 < 180
    expect(out.size.h).toBe(180);
    expect(out.pos.y + out.size.h).toBe(400); // bottom pinned
    expect(out.pos.y).toBe(220); // origin = bottom(400) − minH(180)
  });

  it("NW corner combines both origin-moves, pinning the SE corner", () => {
    const out = resizeGeometry({ handle: "nw", base, delta: { dx: 50, dy: 30 }, min: { w: 50, h: 50 } });
    expect(out.pos).toEqual({ x: 250, y: 130 });
    expect(out.size).toEqual({ w: 350, h: 270 });
    expect(out.pos.x + out.size.w).toBe(600); // right pinned
    expect(out.pos.y + out.size.h).toBe(400); // bottom pinned
  });
});

describe("resolveResizeSnap — snap-during-resize (Phase 4, shares resolveSnap's engine)", () => {
  it("E snaps the right edge to the viewport right, left edge pinned", () => {
    // right edge at 1436 (4px from vp.w 1440); left at 1036.
    const rect: Rect = { x: 1036, y: 200, w: 400, h: 300 };
    const out = resolveResizeSnap({ handle: "e", rect, neighbors: [], vp: VP });
    expect(out.x).toBe(1036); // left pinned
    expect(out.x + out.w).toBe(VP.w); // right edge snapped to the viewport edge
  });

  it("W snaps the left edge to the viewport left, right edge pinned", () => {
    const rect: Rect = { x: 5, y: 200, w: 400, h: 300 }; // right edge 405
    const out = resolveResizeSnap({ handle: "w", rect, neighbors: [], vp: VP });
    expect(out.x).toBe(0); // left snapped to 0
    expect(out.x + out.w).toBe(405); // right edge pinned
  });

  it("N snaps the top edge to the top-inset line, bottom edge pinned", () => {
    const rect: Rect = { x: 200, y: TOP_INSET + 5, w: 400, h: 300 };
    const bottom = rect.y + rect.h;
    const out = resolveResizeSnap({ handle: "n", rect, neighbors: [], vp: VP });
    expect(out.y).toBe(TOP_INSET);
    expect(out.y + out.h).toBe(bottom); // bottom pinned
  });

  it("E abuts the right edge against a neighbour's left edge", () => {
    const neighbor: Rect = { x: 800, y: 0, w: 200, h: 200 };
    const rect: Rect = { x: 396, y: 0, w: 400, h: 120 }; // right edge 796, 4px from neighbour.x
    const out = resolveResizeSnap({ handle: "e", rect, neighbors: [neighbor], vp: VP });
    expect(out.x + out.w).toBe(800); // flush to the neighbour
    expect(out.x).toBe(396); // left pinned
  });

  it("leaves a resized edge untouched when nothing is within threshold", () => {
    const rect: Rect = { x: 200, y: 200, w: 400, h: 300 };
    const out = resolveResizeSnap({ handle: "e", rect, neighbors: [], vp: VP });
    expect(out).toEqual(rect);
  });

  it("a snap that would shrink past min floors at min and keeps the opposite edge pinned", () => {
    const min = { w: 380, h: 180 };
    // W handle, right edge 1436; a neighbour left edge 4px to the right of the card's left edge.
    const rect: Rect = { x: 1056, y: 0, w: 380, h: 200 }; // right 1436
    const neighbor: Rect = { x: 1060, y: 0, w: 200, h: 200 };
    const out = resolveResizeSnap({ handle: "w", rect, neighbors: [neighbor], vp: VP, min });
    expect(out.w).toBe(380); // floored at min (snapping in would give 376)
    expect(out.x + out.w).toBe(1436); // right edge still pinned
  });
});

describe("isPctGeometry — storage validation", () => {
  it("accepts a well-formed geometry", () => {
    expect(isPctGeometry({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 })).toBe(true);
  });
  it("rejects malformed / partial / non-finite shapes", () => {
    expect(isPctGeometry(null)).toBe(false);
    expect(isPctGeometry({ x: 0.1, y: 0.2, w: 0.3 })).toBe(false);
    expect(isPctGeometry({ x: 0.1, y: 0.2, w: 0.3, h: "tall" })).toBe(false);
    expect(isPctGeometry({ x: 0.1, y: 0.2, w: 0.3, h: NaN })).toBe(false);
    expect(isPctGeometry("nope")).toBe(false);
  });
});
