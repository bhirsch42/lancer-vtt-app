import { describe, expect, test } from "bun:test";
import { type Hex, axial, hexKey, line } from "./coord";
import { hexSpace } from "./hexSpace";
import { type Square, square, squareKey } from "./square";
import { squareSpace } from "./squareSpace";
import { edgeKey } from "./edge";
import { sight, visibility, type SightResult } from "./los";

const ORIGIN = axial(0, 0);

/** A `blocksCell` closure that treats the given cells as sight-blocking. */
function blockers(...cells: Hex[]): (h: Hex) => boolean {
  const keys = new Set(cells.map(hexKey));
  return (h) => keys.has(hexKey(h));
}

/** A `blocksEdge` closure: walls on the given canonical edges block crossing. */
function edgeBlockers(...pairs: [Hex, Hex][]): (a: Hex, b: Hex) => boolean {
  const keys = new Set(pairs.map(([a, b]) => edgeKey(hexSpace, a, b)));
  return (a, b) => keys.has(edgeKey(hexSpace, a, b));
}

/** The footprint cells of a unit (for visibility tests). */
function fp(anchor: Hex, size: number): Hex[] {
  return hexSpace.footprint(anchor, size).cells();
}

const SQ_ORIGIN = square(0, 0);

/** Square-grid twin of `edgeBlockers`. */
function edgeBlockersSq(...pairs: [Square, Square][]): (a: Square, b: Square) => boolean {
  const keys = new Set(pairs.map(([a, b]) => edgeKey(squareSpace, a, b)));
  return (a, b) => keys.has(edgeKey(squareSpace, a, b));
}

/** Square-grid twin of `fp`. */
function fpSq(anchor: Square, size: number): Square[] {
  return squareSpace.footprint(anchor, size).cells();
}

describe("sight — Increment A (whole-cell, center-to-center)", () => {
  test("a clear line is visible with no cover (the SightResult shape)", () => {
    const r: SightResult = sight({ space: hexSpace, a: ORIGIN, b: axial(4, 0) });
    expect(r).toEqual({ visible: true, cover: "none" });
  });

  test("with no blocksCell closure, everything is visible", () => {
    expect(sight({ space: hexSpace, a: ORIGIN, b: axial(5, -2) }).visible).toBe(true);
  });

  test("an intermediate blocker breaks the line", () => {
    // line (0,0)→(2,0) passes through (1,0); blocking it hides the target.
    const spine = line(ORIGIN, axial(2, 0));
    expect(spine.map(hexKey)).toEqual(["0,0", "1,0", "2,0"]);
    const r = sight({ space: hexSpace, a: ORIGIN, b: axial(2, 0), blocksCell: blockers(axial(1, 0)) });
    expect(r).toEqual({ visible: false, cover: "none" });
  });

  test("a blocker NOT on the line does not break it", () => {
    // (3,0) is off the (0,0)→(2,0) spine — still visible.
    const r = sight({ space: hexSpace, a: ORIGIN, b: axial(2, 0), blocksCell: blockers(axial(3, 0)) });
    expect(r.visible).toBe(true);
  });

  test("a blocker on the SOURCE cell never blocks (endpoints are exempt)", () => {
    const r = sight({ space: hexSpace, a: ORIGIN, b: axial(2, 0), blocksCell: blockers(ORIGIN) });
    expect(r.visible).toBe(true);
  });

  test("a blocker on the TARGET cell never blocks (you can see into a solid cell)", () => {
    const target = axial(2, 0);
    const r = sight({ space: hexSpace, a: ORIGIN, b: target, blocksCell: blockers(target) });
    expect(r.visible).toBe(true);
  });

  test("adjacent cells (no intermediate) are always visible", () => {
    // distance 1: line is just [a, b], no intermediate to block.
    const r = sight({ space: hexSpace, a: ORIGIN, b: axial(1, 0), blocksCell: () => true });
    expect(r.visible).toBe(true);
  });

  test("same cell is visible (line is a single cell)", () => {
    expect(sight({ space: hexSpace, a: ORIGIN, b: ORIGIN, blocksCell: () => true }).visible).toBe(true);
  });

  test("a longer line blocked anywhere in the middle is hidden", () => {
    // (0,0)→(4,0) walks through (1,0),(2,0),(3,0). Block (3,0).
    const r = sight({ space: hexSpace, a: ORIGIN, b: axial(4, 0), blocksCell: blockers(axial(3, 0)) });
    expect(r.visible).toBe(false);
  });
});

describe("sight — Increment B (edge walls)", () => {
  test("a wall on an edge the line crosses blocks the shot", () => {
    // (0,0)→(2,0) crosses edges (0,0)|(1,0) and (1,0)|(2,0). Wall the first.
    const r = sight({ space: hexSpace, a: ORIGIN, b: axial(2, 0),
      blocksEdge: edgeBlockers([axial(0, 0), axial(1, 0)]),
    });
    expect(r).toEqual({ visible: false, cover: "none" });
  });

  test("a wall on a DIFFERENT edge does not block", () => {
    const r = sight({ space: hexSpace, a: ORIGIN, b: axial(2, 0),
      blocksEdge: edgeBlockers([axial(0, 1), axial(1, 1)]),
    });
    expect(r.visible).toBe(true);
  });

  test("an edge wall flush against the SOURCE still blocks (edges aren't endpoint-exempt)", () => {
    // The very first edge (0,0)|(1,0) — unlike a solid source *cell*, a wall on the
    // source's edge stops the shot.
    const r = sight({ space: hexSpace, a: ORIGIN, b: axial(3, 0),
      blocksEdge: edgeBlockers([axial(0, 0), axial(1, 0)]),
    });
    expect(r.visible).toBe(false);
  });

  test("an edge wall flush against the TARGET still blocks", () => {
    // The last edge (2,0)|(3,0).
    const r = sight({ space: hexSpace, a: ORIGIN, b: axial(3, 0),
      blocksEdge: edgeBlockers([axial(2, 0), axial(3, 0)]),
    });
    expect(r.visible).toBe(false);
  });

  test("the edge wall is order-independent (same key whichever side)", () => {
    const fromFar = sight({ space: hexSpace, a: ORIGIN, b: axial(2, 0),
      blocksEdge: edgeBlockers([axial(1, 0), axial(0, 0)]), // reversed pair
    });
    expect(fromFar.visible).toBe(false);
  });

  test("cell and edge blockers compose (either blocks)", () => {
    const r = sight({ space: hexSpace, a: ORIGIN, b: axial(3, 0),
      blocksCell: () => false,
      blocksEdge: edgeBlockers([axial(1, 0), axial(2, 0)]),
    });
    expect(r.visible).toBe(false);
  });
});

describe("visibility — footprint-folding cover degrees (Increment B amendment)", () => {
  test("two clear single cells: visible, no cover", () => {
    const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(4, 0), 1) });
    expect(r).toEqual({ visible: true, cover: "none" });
  });

  test("fully blocked every line: not visible", () => {
    // Both size-1; the only line (0,0)→(2,0) goes through (1,0). Block it.
    const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(2, 0), 1),
      blocksCell: blockers(axial(1, 0)),
    });
    expect(r).toEqual({ visible: false, cover: "none" });
  });

  test("a soft-cover cell on the only line ⇒ soft cover", () => {
    const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(2, 0), 1),
      softCell: blockers(axial(1, 0)),
    });
    expect(r).toEqual({ visible: true, cover: "soft" });
  });

  test("a hard-cover cell adjacent to the target ⇒ hard cover", () => {
    // (1,0) is hard cover and is adjacent to target (2,0). The only line crosses it.
    const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(2, 0), 1),
      hardCell: blockers(axial(1, 0)),
    });
    expect(r).toEqual({ visible: true, cover: "hard" });
  });

  test("a hard-cover cell NOT adjacent to the target ⇒ degrades to soft (RAW adjacency)", () => {
    // (1,0) is hard cover; target is (4,0), distance 3 away — not adjacent. The
    // line (0,0)→(4,0) crosses (1,0). RAW: distant hard cover grants only soft.
    const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(4, 0), 1),
      hardCell: blockers(axial(1, 0)),
    });
    expect(r).toEqual({ visible: true, cover: "soft" });
  });

  test("footprint fold: a clear sub-line through a big footprint defeats cover (flanking)", () => {
    // Attacker is a Size-3 footprint at (0,0) (7 cells: center + ring). Target a
    // size-1 at (3,0). One small cover cell at (1,0) blocks ONLY the center-line,
    // but a ring cell of the attacker (e.g. (0,-1)) has a clear angle to the target
    // — so some sampled line is fully clear ⇒ no cover (the flanking line).
    const r = visibility({ space: hexSpace, from: fp(ORIGIN, 3), to: fp(axial(3, 0), 1),
      softCell: blockers(axial(1, 0)),
    });
    expect(r.visible).toBe(true);
    expect(r.cover).toBe("none");
  });

  test("footprint fold: cover only when EVERY visible line is obstructed", () => {
    // Wall off a band so every attacker-cell→target line must cross a soft cell.
    // Attacker size-1 at (0,0); target size-1 at (2,0); soft at (1,0) on the only
    // line — already covered above. Here: ensure adding an unrelated soft cell
    // off-line doesn't change a clear shot.
    const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(2, 0), 1),
      softCell: blockers(axial(0, 2)), // nowhere near the line
    });
    expect(r).toEqual({ visible: true, cover: "none" });
  });

  test("edge walls fold into visibility too", () => {
    const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(2, 0), 1),
      blocksEdge: edgeBlockers([axial(0, 0), axial(1, 0)]),
    });
    expect(r.visible).toBe(false);
  });
});

describe("visibility — edge cover (Phase 3.1: softEdge/hardEdge)", () => {
  describe("hex grid", () => {
    test("a soft edge crossed by the line ⇒ soft cover", () => {
      // (0,0)→(3,0) crosses edges (0,0)|(1,0), (1,0)|(2,0), (2,0)|(3,0). Soft the
      // middle one — purely interior, touching neither endpoint.
      const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(3, 0), 1),
        softEdge: edgeBlockers([axial(1, 0), axial(2, 0)]),
      });
      expect(r).toEqual({ visible: true, cover: "soft" });
    });

    test("a hard edge on the target footprint's boundary ⇒ hard cover", () => {
      // Edge (1,0)|(2,0) is crossed by the (0,0)→(2,0) line AND lies on target
      // (2,0)'s boundary (it's an edge to a neighbor of the target) ⇒ hard cover.
      const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(2, 0), 1),
        hardEdge: edgeBlockers([axial(1, 0), axial(2, 0)]),
      });
      expect(r).toEqual({ visible: true, cover: "hard" });
    });

    test("a hard edge crossed by the line but NOT adjacent to the target ⇒ degrades to soft (RAW)", () => {
      // Target is (4,0); the hard edge (1,0)|(2,0) is crossed by the line but is
      // nowhere near the target's boundary ⇒ degrades to soft.
      const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(4, 0), 1),
        hardEdge: edgeBlockers([axial(1, 0), axial(2, 0)]),
      });
      expect(r).toEqual({ visible: true, cover: "soft" });
    });

    test("a fully clear alternative line defeats cover, even when another sampled line crosses a hard edge (flanking, with a same-geometry positive control)", () => {
      // Same target, same hard edge, two attacker footprints — isolates the
      // flanking angle as the only variable, so this test cannot pass by the
      // edge-cover detection silently not firing at all (a hollow negative: a
      // bare "cover === none" here would hold even with the edge loop broken).
      const target = fp(axial(3, 0), 1);
      const edge = edgeBlockers([axial(1, 0), axial(2, 0)]);

      // Positive control: a size-1 attacker has only the center line, which
      // crosses the hard edge — not on the target's boundary, so it degrades to
      // soft. Proves the edge is genuinely detected on this exact geometry.
      const narrow = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: target, hardEdge: edge });
      expect(narrow).toEqual({ visible: true, cover: "soft" });

      // Size-3 attacker (7 cells) adds a ring cell (e.g. (0,-1)) with a fully
      // clear angle to the same target that never crosses the edge ⇒ no cover.
      const wide = visibility({ space: hexSpace, from: fp(ORIGIN, 3), to: target, hardEdge: edge });
      expect(wide.visible).toBe(true);
      expect(wide.cover).toBe("none");
    });

    test("endpoint asymmetry: an edge flush against the attacker's OWN cell still grants cover", () => {
      // The very first edge (0,0)|(1,0) touches the source cell. A solid source
      // *cell* is exempt (standing on cover doesn't give you cover from your own
      // cell), but the *edge* right there is genuinely between attacker and
      // target and still counts — mirrors sight()'s blocksEdge endpoint behavior.
      const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(2, 0), 1),
        softEdge: edgeBlockers([axial(0, 0), axial(1, 0)]),
      });
      expect(r).toEqual({ visible: true, cover: "soft" });
    });

    test("regression guard: with no edge-cover closures, visibility() is unaffected by an edge that would otherwise grant cover", () => {
      // Same edge as the soft-cover test above, but softEdge is simply never
      // passed — the new options must be purely additive.
      const r = visibility({ space: hexSpace, from: fp(ORIGIN, 1), to: fp(axial(3, 0), 1) });
      expect(r).toEqual({ visible: true, cover: "none" });
    });
  });

  describe("square grid", () => {
    test("a soft edge crossed by the line ⇒ soft cover", () => {
      const r = visibility({ space: squareSpace, from: fpSq(SQ_ORIGIN, 1), to: fpSq(square(3, 0), 1),
        softEdge: edgeBlockersSq([square(1, 0), square(2, 0)]),
      });
      expect(r).toEqual({ visible: true, cover: "soft" });
    });

    test("a hard edge on the target footprint's boundary ⇒ hard cover", () => {
      const r = visibility({ space: squareSpace, from: fpSq(SQ_ORIGIN, 1), to: fpSq(square(2, 0), 1),
        hardEdge: edgeBlockersSq([square(1, 0), square(2, 0)]),
      });
      expect(r).toEqual({ visible: true, cover: "hard" });
    });

    test("a hard edge crossed by the line but NOT adjacent to the target ⇒ degrades to soft (RAW)", () => {
      const r = visibility({ space: squareSpace, from: fpSq(SQ_ORIGIN, 1), to: fpSq(square(4, 0), 1),
        hardEdge: edgeBlockersSq([square(1, 0), square(2, 0)]),
      });
      expect(r).toEqual({ visible: true, cover: "soft" });
    });

    test("a fully clear alternative line defeats cover, even when another sampled line crosses a hard edge (flanking, with a same-geometry positive control)", () => {
      // Same shape as the hex version: same target + edge, two footprint sizes,
      // so the test cannot pass by the edge-cover detection silently not firing.
      const target = fpSq(square(3, 0), 1);
      const edge = edgeBlockersSq([square(1, 0), square(2, 0)]);

      // Positive control: a size-1 attacker's only line crosses the hard edge,
      // which isn't on the target's boundary ⇒ degrades to soft.
      const narrow = visibility({ space: squareSpace, from: fpSq(SQ_ORIGIN, 1), to: target, hardEdge: edge });
      expect(narrow).toEqual({ visible: true, cover: "soft" });

      // Size-3 attacker (9-cell block) adds a ring cell (0,-1) whose line to the
      // target — [(0,-1),(1,-1),(2,0),(3,0)] — never crosses the edge ⇒ no cover.
      const wide = visibility({ space: squareSpace, from: fpSq(SQ_ORIGIN, 3), to: target, hardEdge: edge });
      expect(wide.visible).toBe(true);
      expect(wide.cover).toBe("none");
    });

    test("endpoint asymmetry: an edge flush against the attacker's OWN cell still grants cover", () => {
      const r = visibility({ space: squareSpace, from: fpSq(SQ_ORIGIN, 1), to: fpSq(square(2, 0), 1),
        softEdge: edgeBlockersSq([square(0, 0), square(1, 0)]),
      });
      expect(r).toEqual({ visible: true, cover: "soft" });
    });

    test("regression guard: with no edge-cover closures, visibility() is unaffected by an edge that would otherwise grant cover", () => {
      const r = visibility({ space: squareSpace, from: fpSq(SQ_ORIGIN, 1), to: fpSq(square(3, 0), 1) });
      expect(r).toEqual({ visible: true, cover: "none" });
    });
  });
});
