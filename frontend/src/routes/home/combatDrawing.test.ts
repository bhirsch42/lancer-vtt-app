/**
 * Unit coverage for the draw-annotation geometry — the distance-threshold freehand sampler,
 * Ramer-Douglas-Peucker simplification, and the
 * `add_annotation` command builders, all proven WITHOUT a canvas (the same discipline
 * `combatAuthoring.test.ts` established for terrain). The pathological-stroke case is the
 * load-bearing one: it proves a dense, many-thousand-sample freehand drag still lands well
 * under the reducer's `MAX_ANNOTATION_POINTS` cap once simplified, so a real stroke is never
 * at risk of the reducer's hard reject.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, MAX_ANNOTATION_POINTS, type Annotation, type AnnotationId } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import {
  ERASER_HIT_RADIUS,
  FREEHAND_SAMPLE_DIST,
  RDP_EPSILON,
  accumulatePolylineVertex,
  annotationsAlongSegment,
  eraseAnnotationsCommand,
  freehandAnnotationCommand,
  hitTestAnnotation,
  mintAnnotationId,
  polylineAnnotationCommand,
  recolorAnnotationCommand,
  removeAnnotationCommand,
  shouldSampleFreehandPoint,
  simplifyPolyline,
  type DrawPoint,
} from "./combatDrawing";

describe("shouldSampleFreehandPoint", () => {
  test("always keeps the very first sample (no prior point)", () => {
    expect(shouldSampleFreehandPoint(undefined, { x: 0, y: 0 })).toBe(true);
  });

  test("rejects a point closer than the threshold", () => {
    const last = { x: 100, y: 100 };
    expect(shouldSampleFreehandPoint(last, { x: 100 + FREEHAND_SAMPLE_DIST / 2, y: 100 })).toBe(false);
  });

  test("keeps a point at or past the threshold", () => {
    const last = { x: 100, y: 100 };
    expect(shouldSampleFreehandPoint(last, { x: 100 + FREEHAND_SAMPLE_DIST, y: 100 })).toBe(true);
    expect(shouldSampleFreehandPoint(last, { x: 100 + FREEHAND_SAMPLE_DIST * 3, y: 100 })).toBe(true);
  });

  test("honors a custom threshold override", () => {
    const last = { x: 0, y: 0 };
    expect(shouldSampleFreehandPoint(last, { x: 5, y: 0 }, 10)).toBe(false);
    expect(shouldSampleFreehandPoint(last, { x: 5, y: 0 }, 4)).toBe(true);
  });
});

describe("simplifyPolyline", () => {
  test("returns short inputs (< 3 points) unchanged", () => {
    expect(simplifyPolyline([])).toEqual([]);
    expect(simplifyPolyline([{ x: 1, y: 1 }])).toEqual([{ x: 1, y: 1 }]);
    const two = [{ x: 0, y: 0 }, { x: 10, y: 10 }];
    expect(simplifyPolyline(two)).toEqual(two);
  });

  test("collapses colinear points to just the two endpoints", () => {
    const points: DrawPoint[] = Array.from({ length: 50 }, (_, i) => ({ x: i * 2, y: i * 2 }));
    const out = simplifyPolyline(points, RDP_EPSILON);
    expect(out).toEqual([points[0]!, points[points.length - 1]!]);
  });

  test("keeps a point that deviates past epsilon from the straight secant", () => {
    // A shallow "V": the midpoint bulges 10px off the a→b line — well past the 2px epsilon.
    const points: DrawPoint[] = [
      { x: 0, y: 0 },
      { x: 50, y: 10 },
      { x: 100, y: 0 },
    ];
    const out = simplifyPolyline(points, RDP_EPSILON);
    expect(out).toEqual(points);
  });

  test("drops a point that deviates less than epsilon (noise, not shape)", () => {
    const points: DrawPoint[] = [
      { x: 0, y: 0 },
      { x: 50, y: 0.5 }, // 0.5px off the straight line — under the 2px epsilon
      { x: 100, y: 0 },
    ];
    const out = simplifyPolyline(points, RDP_EPSILON);
    expect(out).toEqual([points[0]!, points[2]!]);
  });

  test("PATHOLOGICAL STROKE: a dense, many-thousand-sample drag simplifies to well under MAX_ANNOTATION_POINTS", () => {
    // Simulate a slow, jittery real freehand drag along a handful of straight legs (a zigzag
    // spanning most of a large board) — the shape a hand actually draws when "scribbling a
    // plan": each leg is essentially straight, but a real mouse reports a point almost every
    // pixel, plus a small sub-epsilon tremor so it's never perfectly colinear (the harder case
    // for RDP than an already-clean line). This is exactly the case the two-stage reduction
    // targets: distance-threshold sampling during the drag bounds the raw sample
    // count in the first place, and RDP-on-release crushes what's left down to the true corners.
    const legs: DrawPoint[] = [
      { x: 0, y: 0 },
      { x: 900, y: 40 },
      { x: 200, y: 500 },
      { x: 1100, y: 480 },
      { x: 300, y: 900 },
      { x: 950, y: 950 },
    ];
    const raw: DrawPoint[] = [];
    let seed = 1;
    const jitter = () => {
      // A tiny deterministic pseudo-random tremor, well under RDP_EPSILON, so real points never
      // land exactly on the leg (the harder, more realistic input for the simplifier).
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return ((seed % 100) / 100 - 0.5) * (RDP_EPSILON * 0.5);
    };
    for (let leg = 0; leg < legs.length - 1; leg++) {
      const a = legs[leg]!;
      const b = legs[leg + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.sqrt(dx * dx + dy * dy);
      const steps = Math.round(len); // ~1 raw sample per pixel of travel — a dense real drag
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        raw.push({ x: a.x + dx * t + jitter(), y: a.y + dy * t + jitter() });
      }
    }
    raw.push(legs[legs.length - 1]!);
    expect(raw.length).toBeGreaterThan(2000); // confirms the input really is a dense, "pathological" sample list

    // Stage 1: the same distance-threshold pre-thin the CombatStage applies during the drag.
    const sampled: DrawPoint[] = [];
    for (const p of raw) {
      if (shouldSampleFreehandPoint(sampled[sampled.length - 1], p)) sampled.push(p);
    }

    // Stage 2: RDP-on-release via the actual command builder — the real client pipeline.
    const cmd = freehandAnnotationCommand({ actorId: "gm", color: "green", points: sampled });
    expect(cmd).not.toBeNull();
    const pointCount = cmd!.annotation.points.length;
    expect(pointCount).toBeLessThan(MAX_ANNOTATION_POINTS);
    // "Well under" — not just squeaking past the cap. The six-leg zigzag has 6 true corners;
    // simplification should land within a small multiple of that, nowhere near the 256 cap.
    expect(pointCount).toBeLessThan(50);
  });
});

describe("freehandAnnotationCommand", () => {
  test("null on an empty or single-point drag (nothing to draw)", () => {
    expect(freehandAnnotationCommand({ actorId: "gm", color: "green", points: [] })).toBeNull();
    expect(freehandAnnotationCommand({ actorId: "gm", color: "green", points: [{ x: 1, y: 1 }] })).toBeNull();
  });

  test("builds an add_annotation command, stamping authorSlotId to the caller's own actorId", () => {
    const points: DrawPoint[] = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 40, y: 0 }];
    const cmd = freehandAnnotationCommand({ actorId: "alice", color: "cyan", points });
    expect(cmd).not.toBeNull();
    expect(cmd!.type).toBe("add_annotation");
    expect(cmd!.actorId).toBe("alice");
    expect(cmd!.annotation.authorSlotId).toBe("alice");
    expect(cmd!.annotation.kind).toBe("freehand");
    expect(cmd!.annotation.color).toBe("cyan");
    // Colinear input simplifies to just the two endpoints.
    expect(cmd!.annotation.points).toEqual([points[0]!, points[2]!]);
  });

  test("mints a fresh id when none is given; honors an explicit one", () => {
    const points: DrawPoint[] = [{ x: 0, y: 0 }, { x: 10, y: 10 }];
    const a = freehandAnnotationCommand({ actorId: "gm", color: "green", points });
    const b = freehandAnnotationCommand({ actorId: "gm", color: "green", points });
    expect(a!.annotation.id).not.toBe(b!.annotation.id);
    const c = freehandAnnotationCommand({ id: "fixed-id", actorId: "gm", color: "green", points });
    expect(c!.annotation.id).toBe("fixed-id");
  });

  test("round-trips through the real reducer (add ↔ remove)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const cmd = freehandAnnotationCommand({ actorId: "gm", color: "amber", points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 80, y: 0 }] });
    const fwd = unwrap(applyEncounter(s0, cmd!));
    expect(Object.keys(fwd.state.annotations ?? {})).toHaveLength(1);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state.annotations ?? {}).toEqual({});
  });
});

describe("polylineAnnotationCommand", () => {
  test("null with fewer than 2 clicked vertices", () => {
    expect(polylineAnnotationCommand({ actorId: "gm", color: "green", points: [] })).toBeNull();
    expect(polylineAnnotationCommand({ actorId: "gm", color: "green", points: [{ x: 1, y: 1 }] })).toBeNull();
  });

  test("stores clicked vertices VERBATIM — no simplification, even when colinear", () => {
    const points: DrawPoint[] = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }];
    const cmd = polylineAnnotationCommand({ actorId: "bob", color: "pink", points });
    expect(cmd).not.toBeNull();
    expect(cmd!.annotation.kind).toBe("polyline");
    expect(cmd!.annotation.points).toEqual(points); // the middle colinear vertex survives
    expect(cmd!.annotation.authorSlotId).toBe("bob");
  });

  test("round-trips through the real reducer (add ↔ remove)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const cmd = polylineAnnotationCommand({ actorId: "gm", color: "pink", points: [{ x: 0, y: 0 }, { x: 40, y: 40 }] });
    const fwd = unwrap(applyEncounter(s0, cmd!));
    expect(Object.keys(fwd.state.annotations ?? {})).toHaveLength(1);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state.annotations ?? {}).toEqual({});
  });
});

describe("accumulatePolylineVertex", () => {
  test("keeps the first vertex", () => {
    expect(accumulatePolylineVertex([], { x: 5, y: 5 })).toEqual([{ x: 5, y: 5 }]);
  });

  test("appends a genuinely new vertex", () => {
    const v1 = accumulatePolylineVertex([], { x: 0, y: 0 });
    const v2 = accumulatePolylineVertex(v1, { x: 50, y: 50 });
    expect(v2).toEqual([{ x: 0, y: 0 }, { x: 50, y: 50 }]);
  });

  test("drops a repeat click within the dedupe distance (the finishing double-click's second mousedown)", () => {
    const v1 = accumulatePolylineVertex([], { x: 0, y: 0 });
    const v2 = accumulatePolylineVertex(v1, { x: 50, y: 50 });
    const v3 = accumulatePolylineVertex(v2, { x: 51, y: 50.5 }); // within 2px of the last vertex
    expect(v3).toBe(v2); // unchanged (same reference — no spurious re-render trigger either)
  });

  test("does not mutate the input array", () => {
    const v1 = accumulatePolylineVertex([], { x: 0, y: 0 });
    const v2 = accumulatePolylineVertex(v1, { x: 50, y: 50 });
    expect(v1).toEqual([{ x: 0, y: 0 }]); // v1 untouched by the v2 append
  });
});

describe("mintAnnotationId", () => {
  test("mints distinct ids", () => {
    expect(mintAnnotationId()).not.toBe(mintAnnotationId());
  });
});

describe("recolorAnnotationCommand", () => {
  test("replaces only the color, carrying id/kind/points/authorSlotId through verbatim", () => {
    const annotation: Annotation = { id: "a1", kind: "polyline", points: [{ x: 0, y: 0 }, { x: 40, y: 40 }], color: "green", authorSlotId: "alice" };
    const cmd = recolorAnnotationCommand({ actorId: "gm", annotation, color: "amber" });
    expect(cmd).toEqual({
      type: "set_annotation",
      actorId: "gm",
      annotation: { id: "a1", kind: "polyline", points: [{ x: 0, y: 0 }, { x: 40, y: 40 }], color: "amber", authorSlotId: "alice" },
    });
  });

  test("the issuing actorId is independent of the annotation's own authorSlotId (a GM recoloring a player's stroke)", () => {
    const annotation: Annotation = { id: "a1", kind: "freehand", points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], color: "cyan", authorSlotId: "alice" };
    const cmd = recolorAnnotationCommand({ actorId: "gm", annotation, color: "pink" });
    expect(cmd.actorId).toBe("gm");
    expect(cmd.annotation.authorSlotId).toBe("alice"); // ownership never changes hands on a recolor
  });

  test("round-trips through the real reducer (add → recolor → inverse restores the old color)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const addCmd = polylineAnnotationCommand({ actorId: "gm", color: "green", points: [{ x: 0, y: 0 }, { x: 40, y: 40 }] })!;
    const added = unwrap(applyEncounter(s0, addCmd));
    const annotation = Object.values(added.state.annotations ?? {})[0]!;
    const recolor = recolorAnnotationCommand({ actorId: "gm", annotation, color: "pink" });
    const recolored = unwrap(applyEncounter(added.state, recolor));
    expect(Object.values(recolored.state.annotations ?? {})[0]!.color).toBe("pink");
    const back = unwrap(applyEncounter(recolored.state, recolored.inverse));
    expect(Object.values(back.state.annotations ?? {})[0]!.color).toBe("green");
  });
});

describe("annotationsAlongSegment", () => {
  test("the eraser's ring radius is its reach: a stroke just inside it is erased, just outside is not", () => {
    const stroke = (y: number): Record<AnnotationId, Annotation> => ({
      s: { id: "s", kind: "polyline", points: [{ x: -100, y }, { x: 100, y }], color: "green", authorSlotId: "gm" },
    });
    const press = { from: { x: 0, y: 0 }, to: { x: 0, y: 0 } };
    expect(annotationsAlongSegment(stroke(ERASER_HIT_RADIUS - 0.5), press)).toEqual(["s"]);
    expect(annotationsAlongSegment(stroke(ERASER_HIT_RADIUS + 0.5), press)).toEqual([]);
  });

  test("returns ALL overlapping hits, unlike hitTestAnnotation's topmost-only", () => {
    const annotations: Record<AnnotationId, Annotation> = {
      first: { id: "first", kind: "polyline", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], color: "green", authorSlotId: "gm" },
      second: { id: "second", kind: "polyline", points: [{ x: 0, y: 5 }, { x: 100, y: 5 }], color: "cyan", authorSlotId: "gm" },
    };
    // A horizontal eraser drag through y=2 passes within the 16px hit width of BOTH overlapping strokes.
    const hits = annotationsAlongSegment(annotations, { from: { x: 10, y: 2 }, to: { x: 90, y: 2 } });
    expect(hits).toHaveLength(2);
    expect(new Set(hits)).toEqual(new Set(["first", "second"]));
    // hitTestAnnotation, by contrast, only ever returns the TOPMOST (last-inserted) match on the same overlap.
    expect(hitTestAnnotation(annotations, { x: 50, y: 2 })).toBe("second");
  });

  test("zero hits when nothing is within range", () => {
    const annotations: Record<AnnotationId, Annotation> = {
      a: { id: "a", kind: "polyline", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], color: "green", authorSlotId: "gm" },
    };
    expect(annotationsAlongSegment(annotations, { from: { x: 0, y: 500 }, to: { x: 100, y: 500 } })).toEqual([]);
  });

  test("FAST-DRAG GAP (D6): a stroke crossed strictly BETWEEN two pointer samples is still caught", () => {
    const annotations: Record<AnnotationId, Annotation> = {
      vertical: { id: "vertical", kind: "polyline", points: [{ x: 50, y: -50 }, { x: 50, y: 50 }], color: "green", authorSlotId: "gm" },
    };
    // A big horizontal jump (the gap a real fast drag leaves between mousemove samples) from (0,0)
    // to (100,0). The vertical stroke sits at x=50 — it crosses the travel path at (50,0), which is
    // 50px from EITHER sample point (well past the 16px hit width), so a test that only looks at the
    // sample points themselves finds nothing near either one. See the session report for the
    // point-only variant that was written, run, and observed to go red against exactly this case.
    const from = { x: 0, y: 0 };
    const to = { x: 100, y: 0 };
    expect(annotationsAlongSegment(annotations, { from, to })).toEqual(["vertical"]);
  });

  test("a diagonal crossing where BOTH segments' endpoints are far from the other segment is still caught (the case a naive four-endpoint-distance composition, without an explicit intersection test, would miss)", () => {
    const annotations: Record<AnnotationId, Annotation> = {
      diag: { id: "diag", kind: "polyline", points: [{ x: 0, y: 100 }, { x: 100, y: 0 }], color: "green", authorSlotId: "gm" },
    };
    // Travel (0,0) → (100,100) crosses the stroke at (50,50); every one of the four endpoint-to-
    // opposite-segment distances is ~70.7px (well past the hit width), so this only registers if the
    // implementation detects the actual crossing rather than composing point-to-segment distance
    // over the four endpoints alone — see `segmentDistance`'s doc comment in combatDrawing.ts.
    expect(annotationsAlongSegment(annotations, { from: { x: 0, y: 0 }, to: { x: 100, y: 100 } })).toEqual(["diag"]);
  });

  test("honors a custom hitWidth override", () => {
    const annotations: Record<AnnotationId, Annotation> = {
      a: { id: "a", kind: "polyline", points: [{ x: 0, y: 20 }, { x: 100, y: 20 }], color: "green", authorSlotId: "gm" },
    };
    const travel = { from: { x: 0, y: 0 }, to: { x: 100, y: 0 } };
    expect(annotationsAlongSegment(annotations, travel, 16)).toEqual([]); // 20px away, default half=8
    expect(annotationsAlongSegment(annotations, travel, 44)).toEqual(["a"]); // half=22, now within range
  });
});

describe("eraseAnnotationsCommand", () => {
  test("null for zero ids — no empty batch is dispatched", () => {
    expect(eraseAnnotationsCommand({ actorId: "gm", annotationIds: [] })).toBeNull();
  });

  test("one batch of N remove_annotation leaves, each carrying actorId", () => {
    const cmd = eraseAnnotationsCommand({ actorId: "alice", annotationIds: ["a1", "a2", "a3"] });
    expect(cmd).not.toBeNull();
    expect(cmd!.type).toBe("batch");
    expect(cmd!.commands).toHaveLength(3);
    for (const [i, id] of ["a1", "a2", "a3"].entries()) {
      expect(cmd!.commands[i]).toEqual({ type: "remove_annotation", actorId: "alice", annotationId: id });
    }
  });

  test("round-trips through the real reducer as ONE undo unit restoring ALL erased strokes", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const add1 = polylineAnnotationCommand({ id: "a1", actorId: "gm", color: "green", points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] })!;
    const add2 = polylineAnnotationCommand({ id: "a2", actorId: "gm", color: "cyan", points: [{ x: 20, y: 20 }, { x: 30, y: 30 }] })!;
    let s = unwrap(applyEncounter(s0, add1)).state;
    s = unwrap(applyEncounter(s, add2)).state;
    expect(Object.keys(s.annotations ?? {})).toHaveLength(2);
    const erase = eraseAnnotationsCommand({ actorId: "gm", annotationIds: ["a1", "a2"] })!;
    const erased = unwrap(applyEncounter(s, erase));
    expect(erased.state.annotations ?? {}).toEqual({});
    const back = unwrap(applyEncounter(erased.state, erased.inverse));
    expect(Object.keys(back.state.annotations ?? {})).toHaveLength(2); // ONE undo restores BOTH
  });
});

describe("removeAnnotationCommand", () => {
  test("builds a bare by-id RemoveAnnotationCommand", () => {
    expect(removeAnnotationCommand({ actorId: "gm", annotationId: "a1" })).toEqual({
      type: "remove_annotation",
      actorId: "gm",
      annotationId: "a1",
    });
  });

  test("round-trips through the real reducer (add → remove → inverse re-adds it)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const addCmd = polylineAnnotationCommand({ actorId: "gm", color: "cyan", points: [{ x: 0, y: 0 }, { x: 40, y: 40 }] })!;
    const added = unwrap(applyEncounter(s0, addCmd));
    const id = Object.keys(added.state.annotations ?? {})[0]!;
    const removed = unwrap(applyEncounter(added.state, removeAnnotationCommand({ actorId: "gm", annotationId: id })));
    expect(removed.state.annotations ?? {}).toEqual({});
    const back = unwrap(applyEncounter(removed.state, removed.inverse));
    expect(Object.keys(back.state.annotations ?? {})).toEqual([id]);
  });
});
