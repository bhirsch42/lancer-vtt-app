/**
 * Unit coverage for the token-label placement solver. The candidate-slot solve is load-bearing for
 * board legibility once a cluster gets dense: a static under-token layout puts ~26px of overlap
 * between two adjacent tokens' labels. Pure module, no Pixi/Combatant — rects in, offsets out.
 */
import { describe, expect, test } from "bun:test";
import { squareCell } from "@lancer-vtt/domain";
import { CELL, footprintBox } from "./combatCells";
import { type LabelItem, type Rect, solveLabelLayout, truncateLabel } from "./labelLayout";

/** True when two placed labels' rects (derived from a token rect + a solved offset) overlap. */
function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function placedRect(item: LabelItem, placed: { dx: number; dy: number }): Rect {
  return { x: item.token.x + placed.dx, y: item.token.y + placed.dy, w: item.label.w, h: item.label.h };
}

/** A size-1 40px token at cell (col,row), matching `pixiCombatBoard.ts`'s `CELL = 40`. */
function tokenAt(col: number, row: number): Rect {
  return { x: col * 40, y: row * 40, w: 40, h: 40 };
}

describe("solveLabelLayout", () => {
  test("sparse board: a single label lands at slot 0 (today's under-center position)", () => {
    const items: LabelItem[] = [{ id: "a", token: tokenAt(0, 0), label: { w: 66, h: 12 } }];
    const result = solveLabelLayout(items);
    expect(result.get("a")).toEqual({ dx: (40 - 66) / 2, dy: 40 + 2, where: "attached", slot: 0 });
  });

  test("non-overlap: two adjacent tokens whose slot-0 labels would collide resolve to non-overlapping rects", () => {
    // Two size-1 tokens one cell apart — 40px apart with ~66px labels, so slot 0 alone guarantees
    // ~26px of overlap. A free slot exists elsewhere around each token.
    const itemA: LabelItem = { id: "a", token: tokenAt(0, 0), label: { w: 66, h: 12 } };
    const itemB: LabelItem = { id: "b", token: tokenAt(1, 0), label: { w: 66, h: 12 } };
    const result = solveLabelLayout([itemA, itemB]);
    const rectA = placedRect(itemA, result.get("a")!);
    const rectB = placedRect(itemB, result.get("b")!);
    expect(rectsOverlap(rectA, rectB)).toBe(false);
    // A free candidate existed for both — neither should have been hidden.
    expect(result.get("a")!.where).not.toBe("hidden");
    expect(result.get("b")!.where).not.toBe("hidden");
  });

  test("non-overlap: a dense 2x2 neighbourhood (the screenshot's shape — two sections + a mech)", () => {
    const items: LabelItem[] = [
      { id: "cover-1", token: tokenAt(0, 0), label: { w: 66, h: 12 } },
      { id: "cover-2", token: tokenAt(1, 0), label: { w: 66, h: 12 } },
      { id: "mech", token: tokenAt(0, 1), label: { w: 50, h: 12 } },
    ];
    const result = solveLabelLayout(items);
    const rects = items.map((it) => placedRect(it, result.get(it.id)!));
    for (const [i, rectI] of rects.entries()) {
      for (const rectJ of rects.slice(i + 1)) {
        expect(rectsOverlap(rectI, rectJ)).toBe(false);
      }
    }
  });

  test("label never occludes any token bbox when a free slot exists", () => {
    const items: LabelItem[] = [
      { id: "a", token: tokenAt(0, 0), label: { w: 66, h: 12 } },
      { id: "b", token: tokenAt(1, 0), label: { w: 66, h: 12 } },
      { id: "c", token: tokenAt(0, 1), label: { w: 66, h: 12 } },
    ];
    const result = solveLabelLayout(items);
    for (const item of items) {
      const rect = placedRect(item, result.get(item.id)!);
      for (const other of items) {
        expect(rectsOverlap(rect, other.token)).toBe(false);
      }
    }
  });

  test("determinism: array order does not affect the result (process order is sorted by id)", () => {
    const itemB: LabelItem = { id: "b", token: tokenAt(1, 0), label: { w: 66, h: 12 } };
    const itemC: LabelItem = { id: "c", token: tokenAt(0, 1), label: { w: 66, h: 12 } };
    const itemA: LabelItem = { id: "a", token: tokenAt(0, 0), label: { w: 66, h: 12 } };
    const r1 = solveLabelLayout([itemB, itemC, itemA]);
    const r2 = solveLabelLayout([itemA, itemB, itemC]);
    expect(Object.fromEntries(r1)).toEqual(Object.fromEntries(r2));
  });

  test("prevSlot stability: a label's own neighbourhood is unchanged, it keeps its previous slot even though an earlier-preference slot is also free", () => {
    // Token at origin; block slot 0 (S) with an obstacle token directly below it so a first solve
    // (no prevSlot) is forced to slot 1 (N, the next preference).
    const blockS: Rect = { x: (40 - 66) / 2, y: 40 + 2, w: 66, h: 12 };
    const items: LabelItem[] = [
      { id: "obstacle", token: blockS, label: { w: 1, h: 1 } },
      { id: "a", token: tokenAt(0, 0), label: { w: 66, h: 12 } },
    ];
    const first = solveLabelLayout(items);
    expect(first.get("a")!.slot).toBe(1); // N — S was blocked, N is the next preference.

    // Now re-solve with prevSlot pinned to W (slot 7) — also free — with no obstacle blocking it.
    // If prevSlot is honored, "a" should land back on W (7) rather than being re-solved to N (1),
    // even though N remains free and earlier in the fixed preference order.
    const second = solveLabelLayout([{ id: "a", token: tokenAt(0, 0), label: { w: 66, h: 12 }, prevSlot: 7 }]);
    expect(second.get("a")!.slot).toBe(7);
  });

  test("hiding: every candidate blocked yields where: \"hidden\" — no slot, and the anchor offset is candidate 0's", () => {
    const token = tokenAt(0, 0);
    const label = { w: 66, h: 12 };
    // The 8 COMPASS rects for this exact token+label, hand-derived from the module's slot
    // formulas. Slot 0 sits on the 2px attached `GAP`; slots 1-7 sit on the 8px `DISPLACED_GAP`, so
    // the displaced rows are 6px further out than the attached one would put them.
    const compassRects: Rect[] = [
      { x: -13, y: 42, w: 66, h: 12 }, // S  (slot 0) — dy = 40 + 2
      { x: -13, y: -20, w: 66, h: 12 }, // N  (slot 1) — dy = -12 - 8
      { x: 48, y: 48, w: 66, h: 12 }, // SE (slot 2) — dx = 40 + 8, dy = 40 + 8
      { x: -74, y: 48, w: 66, h: 12 }, // SW (slot 3) — dx = -66 - 8
      { x: 48, y: -20, w: 66, h: 12 }, // NE (slot 4)
      { x: -74, y: -20, w: 66, h: 12 }, // NW (slot 5)
      { x: 48, y: 14, w: 66, h: 12 }, // E  (slot 6) — dy = (40 - 12) / 2
      { x: -74, y: 14, w: 66, h: 12 }, // W  (slot 7)
    ];
    // Phase 2.1 made the candidate list longer than those eight, so blocking only the compass slots
    // no longer boxes a label in — the slid positions along each side stay open. Plant one blocker
    // token on EVERY candidate the independent re-derivation produces, and cross-check its first
    // eight against the hand-derived rects above so the generated set can't drift off the real
    // formulas unnoticed. Blockers may overlap each other; only token-vs-label and label-vs-label
    // collisions matter here.
    const candidateRects = canonicalCandidates(token, label).map((c) => ({ x: token.x + c.dx, y: token.y + c.dy, w: label.w, h: label.h }));
    expect(candidateRects.slice(0, 8)).toEqual(compassRects);

    const blockers: LabelItem[] = candidateRects.map((rect, i) => ({ id: `blocker-${String(i).padStart(2, "0")}`, token: rect, label: { w: 1, h: 1 } }));
    const items: LabelItem[] = [...blockers, { id: "target", token, label }];
    const result = solveLabelLayout(items);
    // Phase 3.1: the degradation floor is HIDING, not overlapping. `dx`/`dy` is still candidate 0's
    // offset, but it is the label ANCHOR now (where the renderer ticks the token and where a
    // hover/selection reveal puts the pill), not a placement — so there is no `slot`, and the label
    // contributes no rect to anything.
    expect(result.get("target")).toEqual({ dx: (40 - 66) / 2, dy: 40 + 2, where: "hidden" });
  });

  test("a hidden label blocks nothing — its anchor rect is absent from the placed-label obstacle set", () => {
    // The claim that let Phase 3.1 delete the post-greedy re-validation pass. A hidden label isn't
    // drawn, so it must not push a neighbour off a position that is in fact clear.
    //
    // Making it OBSERVABLE takes care, because the thing that hides `a-hidden` is also, naively,
    // the thing that would block `b-victim`: every candidate has to be blocked for `a-hidden` to
    // hide, and its anchor IS candidate 0. So the blockers here are deliberately SLIVERS — a 4px
    // strip of each candidate rect, chosen on the side that misses `b-victim`'s own candidate 0
    // (see {@link blockerMissing}). That leaves `b-victim`'s candidate 0 genuinely free of every
    // real blocker while still overlapping `a-hidden`'s anchor, so the assertion can only be
    // satisfied by the anchor being absent from the obstacle set.
    const hiddenItem: LabelItem = { id: "a-hidden", token: tokenAt(0, 0), label: { w: 66, h: 12 } };
    const victim: LabelItem = { id: "b-victim", token: tokenAt(1, 0), label: { w: 66, h: 12 } };
    const victimSlot0: Rect = { x: victim.token.x + (40 - 66) / 2, y: victim.token.y + 40 + 2, w: 66, h: 12 };

    const obstacles = canonicalCandidates(hiddenItem.token, hiddenItem.label).map((c) =>
      blockerMissing({ x: hiddenItem.token.x + c.dx, y: hiddenItem.token.y + c.dy, w: 66, h: 12 }, victimSlot0),
    );
    const result = solveLabelLayout([hiddenItem, victim], obstacles);

    // Control — the slivers really do box `a-hidden` out of all 40 candidates.
    const hiddenPlaced = result.get("a-hidden")!;
    expect(hiddenPlaced.where).toBe("hidden");

    // The claim: `b-victim` still takes candidate 0, the very rect the hidden anchor sits across.
    const victimPlaced = result.get("b-victim")!;
    expect(victimPlaced.where).toBe("attached");
    expect(victimPlaced.slot).toBe(0);
    expect(placedRect(victim, victimPlaced)).toEqual(victimSlot0);
    expect(rectsOverlap(placedRect(hiddenItem, hiddenPlaced), victimSlot0)).toBe(true);
    // ...and it is not merely that nothing else was in the way: no real blocker touches it either,
    // so the anchor was the ONLY thing that could have displaced it.
    for (const obstacle of obstacles) {
      expect(rectsOverlap(obstacle, victimSlot0)).toBe(false);
    }
  });

  /** Edge-to-edge distance between two non-overlapping AABBs — 0 on an axis where they overlap, so
   *  the hypot is the straight-line gap a corner-to-corner connector would cross. This is exactly
   *  what `pixiCombatBoard.ts`'s leader line spans: `nearestBoundaryPoint(label → tokenCenter)` to
   *  `nearestBoundaryPoint(token → labelCenter)`, both clamped onto their own rect's boundary. */
  function rectSeparation(a: Rect, b: Rect): number {
    const gapX = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w));
    const gapY = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h));
    return Math.hypot(gapX, gapY);
  }

  test("leader-line span: every displaced slot parks the label far enough off its token that the line is readable, while slot 0 stays pinned at the 2px attached gap", () => {
    // The point of the callout is *attribution when displaced*, and the renderer draws that line
    // iff `where === "displaced"`. A displaced label sitting on the same 2px collision clearance as the
    // attached one leaves the line with essentially nothing to span — it renders, but nobody can
    // see it. So assert the geometry the line actually depends on (the token→label gap) rather
    // than the name of the constant behind it: this test fails if `DISPLACED_GAP` is ever collapsed
    // back into `GAP`, no matter what the constants are called.
    const LEADER_MIN_SPAN = 8;
    const token = tokenAt(0, 0);
    const label = { w: 66, h: 12 };

    // Slot 0 is the pixel-identity anchor: a label with no neighbour conflict must render exactly
    // where it always did, so its gap stays 2px and it draws no line at all.
    const attached = solveLabelLayout([{ id: "a", token, label }]).get("a")!;
    expect(attached.where).toBe("attached");
    expect(attached.slot).toBe(0);
    expect(rectSeparation(placedRect({ id: "a", token, label }, attached), token)).toBe(2);

    // Every other slot is displaced and therefore draws a line. `prevSlot` pins the solve to each
    // in turn (a lone item collides with nothing, so its remembered slot always wins).
    for (let slot = 1; slot <= 7; slot++) {
      const item: LabelItem = { id: "a", token, label, prevSlot: slot };
      const placed = solveLabelLayout([item]).get("a")!;
      expect(placed.where).toBe("displaced");
      expect(placed.slot).toBe(slot);
      expect(rectSeparation(placedRect(item, placed), token)).toBeGreaterThanOrEqual(LEADER_MIN_SPAN);
    }
  });
});

/** The step and reach of the slid candidates, re-stated here rather than imported — see
 *  {@link canonicalCandidates}. Changing `SLIDE_STEP` / `SLIDE_STEPS_PER_SIDE` in the solver without
 *  changing these reddens the property test, which is the intended alarm: the candidate list is part
 *  of the solver's contract (`PlacedLabel.slot` indexes it, `LabelItem.prevSlot` feeds it back), not
 *  a free-floating implementation detail. */
const CANONICAL_SLIDE_STEP = 20;
const CANONICAL_SLIDE_STEPS_PER_SIDE = 4;

/** Independent re-derivation of the solver's full outside candidate list — the eight compass slots
 *  (S, N, SE, SW, NE, NW, E, W) at indices 0-7, then each side's centre slid by ±1…±4 steps,
 *  nearest first and negative before positive. Deliberately NOT reaching into the solver's private
 *  `SLOT_OFFSETS` / `candidatesFor`, so this actually cross-checks the solver's output rather than
 *  restating its own implementation back at it. Candidate 0 is the ATTACHED gap (2px, the
 *  pixel-identity anchor); every other candidate uses the larger callout gap so its leader line has
 *  a readable span. */
function canonicalCandidates(token: Rect, label: { w: number; h: number }): { dx: number; dy: number }[] {
  const GAP = 2;
  const DISPLACED_GAP = 8;
  const centreDx = (token.w - label.w) / 2;
  const centreDy = (token.h - label.h) / 2;
  const out: { dx: number; dy: number }[] = [
    { dx: centreDx, dy: token.h + GAP }, // 0: S
    { dx: centreDx, dy: -label.h - DISPLACED_GAP }, // 1: N
    { dx: token.w + DISPLACED_GAP, dy: token.h + DISPLACED_GAP }, // 2: SE
    { dx: -label.w - DISPLACED_GAP, dy: token.h + DISPLACED_GAP }, // 3: SW
    { dx: token.w + DISPLACED_GAP, dy: -label.h - DISPLACED_GAP }, // 4: NE
    { dx: -label.w - DISPLACED_GAP, dy: -label.h - DISPLACED_GAP }, // 5: NW
    { dx: token.w + DISPLACED_GAP, dy: centreDy }, // 6: E
    { dx: -label.w - DISPLACED_GAP, dy: centreDy }, // 7: W
  ];
  for (const side of ["S", "N", "E", "W"]) {
    for (let step = 1; step <= CANONICAL_SLIDE_STEPS_PER_SIDE; step++) {
      for (const sign of [-1, 1]) {
        const slide = sign * step * CANONICAL_SLIDE_STEP;
        if (side === "S") out.push({ dx: centreDx + slide, dy: token.h + DISPLACED_GAP });
        else if (side === "N") out.push({ dx: centreDx + slide, dy: -label.h - DISPLACED_GAP });
        else if (side === "E") out.push({ dx: token.w + DISPLACED_GAP, dy: centreDy + slide });
        else out.push({ dx: -label.w - DISPLACED_GAP, dy: centreDy + slide });
      }
    }
  }
  return out;
}

/** Independent re-derivation of the solver's cost function, for the ratchet at the end of the
 *  property test — the weights are restated here rather than imported, same reasoning as
 *  {@link canonicalCandidates}. The change-penalty term is omitted because no item in that corpus
 *  carries a `prevSlot`, so it contributes nothing there; re-derive it before reusing this
 *  elsewhere. */
function canonicalCost(item: LabelItem, slot: number, rect: Rect): number {
  const COMPASS_SIDE_PENALTY = [0, 4, 12, 12, 12, 12, 8, 8]; // S, N, and the four corners, then E, W
  const SLIDE_SIDE_PENALTY = [0, 4, 8, 8]; // the slid blocks run S, N, E, W, 8 candidates each
  const sidePenalty = slot < 8 ? COMPASS_SIDE_PENALTY[slot]! : SLIDE_SIDE_PENALTY[Math.floor((slot - 8) / 8)]!;
  const gapX = Math.max(0, rect.x - (item.token.x + item.token.w), item.token.x - (rect.x + rect.w));
  const gapY = Math.max(0, rect.y - (item.token.y + item.token.h), item.token.y - (rect.y + rect.h));
  const centreDistance = Math.hypot(
    rect.x + rect.w / 2 - (item.token.x + item.token.w / 2),
    rect.y + rect.h / 2 - (item.token.y + item.token.h / 2),
  );
  return centreDistance + Math.hypot(gapX, gapY) + sidePenalty;
}

/** A 4px strip of `candidate` that does NOT touch `avoid` — a blocker that boxes a label out of one
 *  candidate without contaminating some other rect the test needs to stay clear. Tries the left,
 *  right, top and bottom strips in that order and takes the first clean one; throws if `candidate`
 *  is so nearly `avoid` that no strip escapes it, which would mean the fixture, not the solver, is
 *  wrong. */
function blockerMissing(candidate: Rect, avoid: Rect): Rect {
  const T = 4;
  const strips: Rect[] = [
    { x: candidate.x, y: candidate.y, w: T, h: candidate.h },
    { x: candidate.x + candidate.w - T, y: candidate.y, w: T, h: candidate.h },
    { x: candidate.x, y: candidate.y, w: candidate.w, h: T },
    { x: candidate.x, y: candidate.y + candidate.h - T, w: candidate.w, h: T },
  ];
  const pick = strips.find((strip) => !rectsOverlap(strip, avoid));
  if (!pick) throw new Error(`no blocking strip of ${JSON.stringify(candidate)} misses ${JSON.stringify(avoid)}`);
  return pick;
}

/** True when `inner` lies wholly within `outer` (edges may touch). */
function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

/**
 * A unit's token rect from its **anchor cell** + Lancer size, through the real render-fence rule —
 * `combatCells.ts`'s {@link footprintBox} itself, imported rather than restated, so the fixture can
 * never drift from what `move_token` validates and what the board actually draws. That matters here
 * specifically: an even-size unit anchors at its footprint's MIN CORNER while an odd-size one
 * anchors at its CENTRE, so a hand-rolled `anchor * CELL` would silently mis-place the size-3 unit
 * by one cell and the "adjacent" cluster below would not be adjacent at all.
 */
function unitRect(anchorCol: number, anchorRow: number, size: number): Rect {
  const { minX, minY, n } = footprintBox(squareCell(anchorCol, anchorRow), size);
  return { x: minX * CELL, y: minY * CELL, w: n * CELL, h: n * CELL };
}

/**
 * The fixture this whole project is about: a size-3 and a size-4 unit standing side by side, ringed
 * by six size-1 units (three along the north edge, one west, two south) and a size-1/2 drone tucked
 * into the south-west corner. Every size-1 is orthogonally adjacent to the size-3's footprint; the
 * size-4 takes up the size-3's entire east side, which is exactly the crowding that starves the
 * eight-slot solve — a big unit's rect blocks most of its neighbours' slots while its own eight sit
 * so far apart that nothing packs.
 *
 * Anchor cells, not min corners (see {@link unitRect}). Every label is 66px × 12px — the measured
 * width of an 11-character name like `Cover (1/2)` at the board's 10px JetBrains Mono.
 */
const CLUSTER: { id: string; anchorCol: number; anchorRow: number; size: number }[] = [
  { id: "big-3", anchorCol: 4, anchorRow: 4, size: 3 },
  { id: "big-4", anchorCol: 6, anchorRow: 3, size: 4 },
  { id: "s1-n-a", anchorCol: 3, anchorRow: 2, size: 1 },
  { id: "s1-n-b", anchorCol: 4, anchorRow: 2, size: 1 },
  { id: "s1-n-c", anchorCol: 5, anchorRow: 2, size: 1 },
  { id: "s1-w", anchorCol: 2, anchorRow: 4, size: 1 },
  { id: "s1-s-a", anchorCol: 3, anchorRow: 6, size: 1 },
  { id: "s1-s-b", anchorCol: 5, anchorRow: 6, size: 1 },
  { id: "drone", anchorCol: 2, anchorRow: 6, size: 0.5 },
];

/** `labelW` defaults to the 66px of an 11-character name; {@link FULL_LABEL_W} is the other width
 *  that matters, and the two are the fixture's whole difficulty dial. */
function clusterItems(labelW: number = 66): LabelItem[] {
  return CLUSTER.map((u) => ({
    id: u.id,
    token: unitRect(u.anchorCol, u.anchorRow, u.size),
    label: { w: labelW, h: 12 },
    footprintCells: footprintBox(squareCell(u.anchorCol, u.anchorRow), u.size).n,
  }));
}

/** The width a FULL 14-character `truncateLabel` name reaches at the board's 10px JetBrains Mono —
 *  the worst case the renderer can hand the solver, since nothing longer ever reaches it. */
const FULL_LABEL_W = 88;

/** Every defect in one solved fixture, computed as two complete sets rather than asserted as it
 *  goes: a failing `expect` aborts the test, so an assert-as-you-go shape would let the first red
 *  hide the second (the same discipline `frontend/e2e/label-layout.e2e.ts` keeps). */
function clusterDefects(items: LabelItem[]): { occlusions: string[]; labelPairs: string[]; hidden: string[] } {
  const result = solveLabelLayout(items);
  // A hidden label is not drawn, so it has no rect to collide with anything — it is counted as a
  // defect in its own right (`hidden` below) and left out of both geometric sets.
  const placed = items
    .map((it) => ({ id: it.id, rect: placedRect(it, result.get(it.id)!), hidden: result.get(it.id)!.where === "hidden" }))
    .filter((p) => !p.hidden);
  const hidden = items.filter((it) => result.get(it.id)!.where === "hidden").map((it) => it.id);

  const occlusions: string[] = [];
  for (const entry of placed) {
    for (const other of items) {
      if (other.id === entry.id) continue; // a label may sit on its OWN token — that's the inside placement.
      if (rectsOverlap(entry.rect, other.token)) occlusions.push(`${entry.id} over ${other.id}`);
    }
  }
  const labelPairs: string[] = [];
  for (const [i, entry] of placed.entries()) {
    for (const other of placed.slice(i + 1)) {
      if (rectsOverlap(entry.rect, other.rect)) labelPairs.push(`${entry.id}×${other.id}`);
    }
  }
  return { occlusions, labelPairs, hidden };
}

describe("solveLabelLayout: the crowded cluster (a size-3 + a size-4 ringed by size-1 units)", () => {
  test("every label is placed cleanly — none occludes a token that isn't its own, none overlaps another label, none is hidden", () => {
    const defects = clusterDefects(clusterItems());
    expect(defects.occlusions).toEqual([]);
    expect(defects.labelPairs).toEqual([]);
    expect(defects.hidden).toEqual([]);
  });

  test("it still clears at FULL-width labels — the case Phase 1's eight compass slots could not solve", () => {
    // Phase 1 solved this fixture up to ~80px of label width and no further: at 88px `s1-s-a` and
    // `s1-s-b` still overlapped and both fell back, because the eight compass slots are all a size-1
    // unit had and its neighbours' labels covered them. 2.1's slid candidates are what close it, so
    // this case is Phase 2's specific witness — it fails against the pre-2.1 solver and passes here.
    const defects = clusterDefects(clusterItems(FULL_LABEL_W));
    expect(defects.occlusions).toEqual([]);
    expect(defects.labelPairs).toEqual([]);
    expect(defects.hidden).toEqual([]);
  });

  test("each 2+ cell unit labels INSIDE its own footprint — no slot index, hence no leader line", () => {
    const items = clusterItems();
    const result = solveLabelLayout(items);

    for (const [i, item] of items.entries()) {
      const placed = result.get(item.id)!;
      const rect = placedRect(item, placed);
      if (footprintBox(squareCell(CLUSTER[i]!.anchorCol, CLUSTER[i]!.anchorRow), CLUSTER[i]!.size).n >= 2) {
        expect(contains(item.token, rect)).toBe(true);
        // `where: "inside"` is the placement KIND the renderer's leader rule reads, and an inside
        // placement carries no candidate index at all — see `PlacedLabel`'s doc.
        expect(placed.where).toBe("inside");
        expect(placed.slot).toBeUndefined();
      } else {
        // The size-1 units and the size-1/2 drone are untouched by the inside rule: they still take
        // one of the outside candidates.
        expect(placed.where).not.toBe("inside");
        expect(placed.slot).not.toBeUndefined();
        expect(contains(item.token, rect)).toBe(false);
      }
    }
  });
});

/**
 * The BOXED-IN fixture: one size-1 unit with nowhere at all to put its name. Four size-4 units form
 * a solid wall two cells north and one cell south of it (`cols 4-11` either way, wide enough that no
 * slid S/N candidate can reach past the end of it at any label width the renderer produces), and a
 * size-1 unit on each flank closes the two side candidates that sit in the row-8 gap between those
 * walls.
 *
 * It is the unit twin of `frontend/e2e/label-layout.e2e.ts`'s `label-layout-boxed` encounter, on the
 * same anchor cells at the same sizes — the browser flow asserts the same unit's label is hidden and
 * that hover/selection reveals it, so a disagreement between the tiers is a renderer-wiring defect
 * rather than a fixture difference. Anchor cells, not min corners (see {@link unitRect}).
 */
const BOXED: { id: string; anchorCol: number; anchorRow: number; size: number }[] = [
  { id: "big-nw", anchorCol: 4, anchorRow: 4, size: 4 },
  { id: "big-ne", anchorCol: 8, anchorRow: 4, size: 4 },
  { id: "big-sw", anchorCol: 4, anchorRow: 9, size: 4 },
  { id: "big-se", anchorCol: 8, anchorRow: 9, size: 4 },
  { id: "flank-w", anchorCol: 7, anchorRow: 8, size: 1 },
  { id: "flank-e", anchorCol: 9, anchorRow: 8, size: 1 },
  { id: "boxed", anchorCol: 8, anchorRow: 8, size: 1 },
];

function boxedItems(label: { w: number; h: number }): LabelItem[] {
  return BOXED.map((u) => ({
    id: u.id,
    token: unitRect(u.anchorCol, u.anchorRow, u.size),
    label,
    footprintCells: footprintBox(squareCell(u.anchorCol, u.anchorRow), u.size).n,
  }));
}

describe("solveLabelLayout: hiding (the boxed-in fixture)", () => {
  test("a unit walled in on every side has its label HIDDEN, at every label size the renderer can produce", () => {
    // The browser measures label width off rendered text, so the fixture has to hide the label
    // across the whole range the renderer can hand the solver — not just at one convenient size.
    // 40px is about the narrowest real name, 104px past the widest a 14-char `truncateLabel` reaches
    // (~88px); heights bracket the 10px JetBrains Mono pill (`text.height + 2 * TOKEN_LABEL_PAD_Y`).
    for (const w of [40, 52, 66, 88, 104]) {
      for (const h of [12, 16, 20]) {
        const items = boxedItems({ w, h });
        const result = solveLabelLayout(items);
        const hidden = items.filter((it) => result.get(it.id)!.where === "hidden").map((it) => it.id);
        expect({ w, h, hidden }).toEqual({ w, h, hidden: ["boxed"] });
      }
    }
  });

  test("the boxed-in unit's hidden entry reports the label anchor and no slot", () => {
    const items = boxedItems({ w: 66, h: 12 });
    const boxed = items.find((it) => it.id === "boxed")!;
    const placed = solveLabelLayout(items).get("boxed")!;
    // Candidate 0's offset — under the token's bottom centre. That is what the renderer draws its
    // `HIDDEN_LABEL_TICK_PX` tick at and where the hover/selection reveal puts the pill.
    expect(placed).toEqual({ dx: (40 - 66) / 2, dy: 40 + 2, where: "hidden" });
    // The flanks are NOT collateral damage — they still get real placements.
    for (const id of ["flank-w", "flank-e"]) {
      expect(solveLabelLayout(items).get(id)!.where).not.toBe("hidden");
    }
    // ...and the anchor really is inside the token's own column, centred.
    expect(boxed.token.x + placed.dx + 66 / 2).toBe(boxed.token.x + boxed.token.w / 2);
  });
});

describe("solveLabelLayout: inside placement", () => {
  test("a 2-cell unit centres its label in the lower band of its own footprint, collision-free", () => {
    const token = unitRect(0, 0, 2); // even size — the anchor IS the min corner, so this is (0,0,80,80).
    expect(token).toEqual({ x: 0, y: 0, w: 80, h: 80 });
    const item: LabelItem = { id: "a", token, label: { w: 66, h: 12 }, footprintCells: 2 };
    const placed = solveLabelLayout([item]).get("a")!;
    // Horizontally centred; bottom edge parked 4px above the footprint's own bottom edge.
    expect(placed).toEqual({ dx: (80 - 66) / 2, dy: 80 - 12 - 4, where: "inside" });
    expect(contains(token, placedRect(item, placed))).toBe(true);
  });

  test("the caller's `insideBottom` sets where the label's bottom edge sits (the hex token's HP trim floor)", () => {
    const token = unitRect(0, 0, 2);
    const item: LabelItem = { id: "a", token, label: { w: 66, h: 12 }, footprintCells: 2, insideBottom: 55 };
    const placed = solveLabelLayout([item]).get("a")!;
    expect(placed).toEqual({ dx: (80 - 66) / 2, dy: 55 - 12, where: "inside" });
    expect(contains(token, placedRect(item, placed))).toBe(true);
  });

  test("a big unit whose label is wider than its footprint falls through to the outside slots rather than hanging off its own rect", () => {
    // 2 cells is 80px; a 14-char truncated name is ~88px. Placing that inside would put the pill
    // over two NEIGHBOURING footprints, which is the exact property the solver exists to hold.
    const token = unitRect(0, 0, 2);
    const item: LabelItem = { id: "a", token, label: { w: 88, h: 12 }, footprintCells: 2 };
    const placed = solveLabelLayout([item]).get("a")!;
    expect(placed.slot).toBe(0);
    expect(contains(token, placedRect(item, placed))).toBe(false);
  });

  test("an inside placement is never collision-tested — sitting on its OWN token is not a collision", () => {
    // An inside label overlaps its own token by construction, so it is placed unconditionally and
    // never run through a collision test; were it tested, every big unit would come back hidden on
    // its own footprint. The boxed-in size-1 below proves the hiding path genuinely fired in this
    // same solve, not that it collides with the big unit.
    const big = unitRect(4, 4, 3); // odd size — the anchor is the centre cell, so this is (120,120,120,120).
    const bigItem: LabelItem = { id: "big", token: big, label: { w: 66, h: 12 }, footprintCells: 3 };
    const boxedIn: LabelItem = { id: "boxed", token: { x: 280, y: 280, w: 40, h: 40 }, label: { w: 66, h: 12 } };
    const walls: LabelItem[] = canonicalCandidates(boxedIn.token, boxedIn.label).map((c, i) => ({
      id: `wall-${String(i).padStart(2, "0")}`,
      token: { x: boxedIn.token.x + c.dx, y: boxedIn.token.y + c.dy, w: 66, h: 12 },
      label: { w: 1, h: 1 },
    }));

    const result = solveLabelLayout([bigItem, boxedIn, ...walls]);
    expect(result.get("boxed")!.where).toBe("hidden");
    expect(result.get("big")).toEqual({ dx: (120 - 66) / 2, dy: 120 - 12 - 4, where: "inside" });
  });
});

describe("solveLabelLayout: obstacles", () => {
  test("an obstacle rect blocks an outside slot exactly as a token does, and the default empty list changes nothing", () => {
    // The seam `projects/turn-state-on-the-map.md` consumes: HP/heat bars drawn OUTSIDE a token's
    // rect are neither tokens nor labels, so the solver has to be told about them explicitly.
    const item: LabelItem = { id: "a", token: tokenAt(0, 0), label: { w: 66, h: 12 } };
    const slot0 = { dx: (40 - 66) / 2, dy: 40 + 2 };
    const slot1 = { dx: (40 - 66) / 2, dy: -12 - 8 };

    expect(solveLabelLayout([item])).toEqual(new Map([["a", { ...slot0, where: "attached", slot: 0 }]]));
    expect(solveLabelLayout([item], [])).toEqual(new Map([["a", { ...slot0, where: "attached", slot: 0 }]]));

    const bar: Rect = { x: item.token.x + slot0.dx, y: item.token.y + slot0.dy, w: 66, h: 12 };
    expect(solveLabelLayout([item], [bar])).toEqual(new Map([["a", { ...slot1, where: "displaced", slot: 1 }]]));
  });
});

describe("solveLabelLayout: edge-sliding candidates and the cost solve", () => {
  test("a label slides along a side instead of degrading when all eight compass slots are taken", () => {
    // Phase 2.1's whole point: the eight compass slots are no longer the entire option set, so a
    // label boxed out of all eight is not automatically on the degradation floor any more.
    const token = tokenAt(0, 0);
    const label = { w: 66, h: 12 };
    const canonical = canonicalCandidates(token, label);
    const blockers: LabelItem[] = canonical.slice(0, 8).map((c, i) => ({
      id: `blocker-${i}`,
      token: { x: token.x + c.dx, y: token.y + c.dy, w: label.w, h: label.h },
      label: { w: 1, h: 1 },
    }));

    const placed = solveLabelLayout([...blockers, { id: "target", token, label }]).get("target")!;
    expect(placed.where).toBe("displaced");
    expect(placed.slot!).toBeGreaterThanOrEqual(8);
    // And it sits at a real candidate, not an offset the solver invented on the spot.
    expect({ dx: placed.dx, dy: placed.dy }).toEqual(canonical[placed.slot!]!);
  });

  test("determinism: a shuffled crowded cluster with previous placements fed back yields identical output", () => {
    // The existing three-item determinism case covers the easy path. This one runs the whole cost
    // solve — greedy ordering, the improvement pass, and `prevSlot` — over the full fixture at the
    // hardest label width, because every one of those is a place array order could leak in.
    const items = clusterItems(FULL_LABEL_W);
    const first = solveLabelLayout(items);
    const withPrev = items.map((it) => ({ ...it, prevSlot: first.get(it.id)!.slot }));
    // A fixed, non-sorted permutation — the claim is that array order carries no information at all.
    const shuffled = [4, 0, 8, 2, 6, 1, 7, 3, 5].map((i) => withPrev[i]!);

    expect(Object.fromEntries(solveLabelLayout(shuffled))).toEqual(Object.fromEntries(solveLabelLayout(withPrev)));
  });

  test("re-solving an unchanged board with its own output fed back changes nothing", () => {
    // The fixed-point half of the churn claim: a `setTokens` call that re-solves a board nothing has
    // happened to must hand back exactly what it had, or labels twitch for no reason a player can
    // see. Both label widths, because the 88px solve leans much harder on the improvement pass.
    //
    // This holds for the realistic cluster; it is NOT claimed in general. On the deliberately
    // pathological property corpus (30 tokens in 25 cells) 12 of the 60 cases still shift ~2% of
    // their labels on a second solve, because the improvement pass's output becomes the next
    // solve's greedy prefix and a few items that had been boxed in then find a clean candidate.
    // It converges after that one extra solve — measured, not assumed — and raising
    // `MAX_IMPROVEMENT_MOVES` does not remove it.
    for (const labelW of [66, FULL_LABEL_W]) {
      const items = clusterItems(labelW);
      const first = solveLabelLayout(items);
      const again = solveLabelLayout(items.map((it) => ({ ...it, prevSlot: first.get(it.id)!.slot })));
      expect(Object.fromEntries(again)).toEqual(Object.fromEntries(first));
    }
  });

  test("churn: moving one unrelated token does not move any settled label", () => {
    // Solve churn is this solver's known failure mode (`projects/completed/token-label-layout.md`,
    // Gotchas): the solve is globally coupled, so one token moving can re-shuffle a whole cluster's
    // labels. The cost function's `CHANGE_PENALTY` is what bounds it, and this is the test that
    // holds it honest.
    const items = clusterItems();
    const first = solveLabelLayout(items);

    // Walk the drone eight cells south-west, right out of the cluster. That frees the ground its own
    // label was occupying below the southern size-1 units — a cheaper position than the one
    // `s1-s-b` settled on. Nothing about any other label's placement became invalid, so nothing
    // else may move.
    const moved = items.map((it) => ({
      ...it,
      token: it.id === "drone" ? { ...it.token, x: it.token.x - 320, y: it.token.y + 320 } : it.token,
    }));
    const second = solveLabelLayout(moved.map((it) => ({ ...it, prevSlot: first.get(it.id)!.slot })));

    for (const item of items) {
      if (item.id === "drone") continue;
      expect({ id: item.id, ...second.get(item.id)! }).toEqual({ id: item.id, ...first.get(item.id)! });
    }

    // Proven discriminating rather than assumed: solve the very same moved board with the
    // remembered placements dropped and `s1-s-b` DOES take the freed position. So the loop above is
    // pinning the change penalty, not merely restating that the geometry happened not to change.
    const withoutMemory = solveLabelLayout(moved);
    const drifted = items.filter((it) => it.id !== "drone" && JSON.stringify(withoutMemory.get(it.id)) !== JSON.stringify(first.get(it.id)));
    expect(drifted.map((it) => it.id)).toEqual(["s1-s-b"]);
  });
});

describe("solveLabelLayout: degradation guarantee (property test)", () => {
  /** Seeded xorshift32 — deterministic across runs (never `Math.random()`), so a failing case is
   *  always reproducible from the fixed SEED below rather than flaking. */
  function makeRng(seed: number): () => number {
    let state = seed >>> 0 || 1;
    return () => {
      state ^= state << 13;
      state >>>= 0;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      return state / 4294967296;
    };
  }

  function randInt(rng: () => number, minInclusive: number, maxInclusive: number): number {
    return minInclusive + Math.floor(rng() * (maxInclusive - minInclusive + 1));
  }

  /** 30 tokens crammed into a 5x5 40px-cell neighbourhood (25 cells for 30 tokens — pigeonhole
   *  guarantees real cell-sharing, the realistic worst case: a dense hex neighbourhood, not
   *  uniformly-scattered tokens) so slots genuinely run out and the fallback path is exercised,
   *  not just the easy non-colliding path. Label widths vary (40-89px) to mimic real truncated
   *  names rather than a single fixed size. */
  function generateDenseCluster(rng: () => number, n: number, caseIndex: number): LabelItem[] {
    const items: LabelItem[] = [];
    for (let i = 0; i < n; i++) {
      const col = randInt(rng, 0, 4);
      const row = randInt(rng, 0, 4);
      const labelW = 40 + randInt(rng, 0, 49);
      items.push({
        id: `case${caseIndex}-t${String(i).padStart(2, "0")}`,
        token: { x: col * 40, y: row * 40, w: 40, h: 40 },
        label: { w: labelW, h: 12 },
      });
    }
    return items;
  }

  test("30-token dense clusters (60 seeded cases): every DRAWN placement is genuinely collision-free, the hiding path is actually reached, and the solve's total cost does not regress", () => {
    const SEED = 0xc0ffee;
    const ITERATIONS = 60;
    const N = 30;
    const rng = makeRng(SEED);

    /** The caller-supplied obstacle rects. Empty for this corpus — the obstacle seam has its own
     *  focused cases above — but the collision loops below sweep it alongside the token rects, so
     *  the invariant they assert is stated over the full blocker set the solver actually consults,
     *  not just the half this corpus happens to populate. */
    const OBSTACLES: Rect[] = [];

    let hiddenCount = 0;
    let totalCount = 0;
    let totalCost = 0;

    for (let caseIndex = 0; caseIndex < ITERATIONS; caseIndex++) {
      const items = generateDenseCluster(rng, N, caseIndex);
      const result = solveLabelLayout(items, OBSTACLES);

      const placed = items.map((it) => {
        const p = result.get(it.id)!;
        return { id: it.id, slot: p.slot, dx: p.dx, dy: p.dy, where: p.where, item: it, rect: placedRect(it, p) };
      });
      /** Only the DRAWN labels have a rect at all — a hidden one's `dx`/`dy` is its anchor, not a
       *  placement, so it must not appear in anybody's collision set. */
      const drawn = placed.filter((entry) => entry.where !== "hidden");

      for (const entry of placed) {
        totalCount++;

        // No item in this fixture sets `footprintCells`, so no inside placements: every entry is
        // either at an outside candidate or hidden.
        expect(entry.where === "hidden" || entry.where === "attached" || entry.where === "displaced").toBe(true);
        const canonical = canonicalCandidates(entry.item.token, entry.item.label);

        if (entry.where === "hidden") {
          hiddenCount++;
          // A hidden label reports NO candidate index (it sits at none), and its offset is the
          // anchor — candidate 0 exactly. Nothing else about it is asserted: it draws nothing, so
          // there is no geometry to hold it to.
          expect(entry.slot).toBeUndefined();
          expect({ dx: entry.dx, dy: entry.dy }).toEqual(canonical[0]!);
          continue;
        }

        // `slot` is always a real index (never a sentinel, never out of bounds), and `dx`/`dy`
        // always exactly match the canonical offset for the reported `slot` — the invariant "slot
        // truthfully describes where the label is," which the renderer's leader-line geometry
        // depends on.
        expect(entry.slot).not.toBeUndefined();
        expect(entry.slot!).toBeGreaterThanOrEqual(0);
        expect(entry.slot!).toBeLessThan(canonical.length);
        const offset = canonical[entry.slot!]!;
        expect(entry.dx).toBe(offset.dx);
        expect(entry.dy).toBe(offset.dy);
        // `where` is derived from the index in exactly one place in the solver; this is the
        // independent re-derivation of that rule.
        expect(entry.where).toBe(entry.slot === 0 ? "attached" : "displaced");

        totalCost += canonicalCost(entry.item, entry.slot!, entry.rect);

        // THE Phase 3.1 INVARIANT, and the reason the solver no longer carries a post-greedy
        // re-validation pass: every placement the solver returns is genuinely collision-free.
        // Before hiding, a later item's forced fallback could land on an earlier item's confirmed
        // clean placement and the solver had to sweep afterwards to downgrade it; a hidden label
        // contributes no rect, so that can no longer happen and the check lives out here instead of
        // being re-derived on every production solve. Against every token bbox...
        for (const it of items) {
          expect(rectsOverlap(entry.rect, it.token)).toBe(false);
        }
        // ...every caller obstacle...
        for (const obstacle of OBSTACLES) {
          expect(rectsOverlap(entry.rect, obstacle)).toBe(false);
        }
        // ...and every other DRAWN label rect.
        for (const other of drawn) {
          if (other.id === entry.id) continue;
          expect(rectsOverlap(entry.rect, other.rect)).toBe(false);
        }
      }
    }

    // The clusters must be dense enough to actually exercise the hiding floor — otherwise this is
    // only testing the easy path.
    expect(hiddenCount).toBeGreaterThan(0);
    expect(totalCount).toBe(ITERATIONS * N);

    // COST RATCHET (Phase 2.3, re-measured at Phase 3.1). The improvement pass is gated on a strict
    // decrease of the pair's combined cost, so it can never hand back a layout more expensive than
    // the greedy pass it started from — but "more expensive than greedy" is not something a caller
    // can observe, since the greedy layout never leaves the solver. What a caller CAN observe is the
    // total, so these two numbers are recorded from a real run and asserted as ceilings: a change
    // that makes the solve worse on this corpus — a monotonicity bug in the pass, a weight that
    // sends labels wandering, a candidate list that stops reaching — pushes one of them up and
    // reddens this. They are ratchets, not pins: a genuine improvement lowers them and the new
    // number is recorded here.
    //
    // Both numbers moved at 3.1, and the two moves have DIFFERENT causes — don't read either as a
    // like-for-like comparison against 2.3's 149894.182 / 211.
    //   - `totalCost` fell to 144104.563 mostly by re-counting: a hidden label sits at no candidate,
    //     so it has no candidate cost to contribute and the 187 hidden ones drop out of the sum.
    //   - the degraded count became the HIDDEN count and fell 211 -> 187, and THAT one is a real
    //     improvement: a degraded label used to be drawn, so its rect stayed in the blocker set and
    //     boxed further labels in behind it. A hidden label blocks nothing, so 24 labels that the
    //     old solver had nowhere to put now have somewhere.
    // Measured 2026-09-17 at MAX_IMPROVEMENT_MOVES = 12. The cost ceiling carries ~0.5px of slack so
    // a refactor that only changes float summation order can't redden it.
    //
    // For scale on the second one: the pre-2.2 first-fit solver degraded ~42% of this same seeded
    // corpus (`projects/completed/token-label-layout.md`), i.e. ~750 of the 1800.
    expect(totalCost).toBeLessThanOrEqual(144105);
    expect(hiddenCount).toBeLessThanOrEqual(187);
  });
});

describe("truncateLabel", () => {
  test("no-op when the name (with suffix) already fits", () => {
    expect(truncateLabel("Cover (1/2)")).toBe("Cover (1/2)");
  });

  test("no-op on a short name with no suffix", () => {
    expect(truncateLabel("Scout")).toBe("Scout");
  });

  test("ellipsizes the base and re-appends the (n/m) suffix untouched", () => {
    expect(truncateLabel("Pattern-A Jericho Deployable Cover (1/2)")).toBe("Pattern… (1/2)");
  });

  test("the (1/2) suffix survives truncation — never dropped", () => {
    const result = truncateLabel("A Very Long Deployable Section Name (1/2)");
    expect(result.endsWith("(1/2)")).toBe(true);
  });

  test("survives a double-digit suffix", () => {
    const result = truncateLabel("A Very Long Deployable Section Name (10/12)");
    expect(result.endsWith("(10/12)")).toBe(true);
  });

  test("truncates a long name with no suffix by ellipsis alone", () => {
    const result = truncateLabel("An Extremely Long Unsuffixed Combatant Name");
    expect(result.length).toBeLessThanOrEqual(14);
    expect(result.endsWith("…")).toBe(true);
  });

  test("respects a custom maxChars", () => {
    expect(truncateLabel("Cover (1/2)", 20)).toBe("Cover (1/2)");
    expect(truncateLabel("Coverage Zone (1/2)", 10)).toBe("Cov… (1/2)");
  });
});
