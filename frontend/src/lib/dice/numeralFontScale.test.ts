/**
 * Headlessly asserts the per-shape numeral font-scale lookup {@link ./numeralTexture}'s
 * `fontScaleFor` exports. The rest of `numeralTexture.ts` draws to an actual `<canvas>` and needs
 * `document`, so it can't run in this harness — but `fontScaleFor` is plain arithmetic keyed off
 * `DieGeometry.sides`, and importing the module doesn't touch the DOM at load time, so it's cheap
 * to prove here rather than trusting it only to a visual pass.
 *
 * The defect it guards: a single global scale sized for the d6/d3's square faces overflows the
 * d20's much smaller triangular face area, reading "way too big". Each face shape therefore gets
 * its own scale — d8 shares the d20's (same equilateral-triangle-in-square-cell geometry), d12's
 * pentagons sit between the triangular and square entries, d10's kite quads reuse d12's (a 4-gon
 * like the square but not equilateral), and the d4 needs a noticeably smaller scale still,
 * because it prints THREE corner glyphs per face rather than one centered one.
 */
import { describe, expect, test } from "bun:test";
import { fontScaleFor } from "./numeralTexture";
import { D20_GEOMETRY, D6_GEOMETRY, D3_GEOMETRY, D8_GEOMETRY, D12_GEOMETRY, D10_GEOMETRY, D4_GEOMETRY } from "./dieGeometry";

const PRE_FU2_SCALE = 0.62; // the square-face scale, and the fallback for an unrecognized shape

describe("fontScaleFor", () => {
  test("d20 (triangular faces) gets a smaller scale than the pre-FU2 global constant", () => {
    expect(fontScaleFor(D20_GEOMETRY.sides)).toBeLessThan(PRE_FU2_SCALE);
  });

  test("d6/d3 (square faces) are unchanged from the pre-FU2 global constant", () => {
    expect(fontScaleFor(D6_GEOMETRY.sides)).toBe(PRE_FU2_SCALE);
    expect(fontScaleFor(D3_GEOMETRY.sides)).toBe(PRE_FU2_SCALE);
  });

  test("d20's scale is comfortably within an equilateral triangle's incircle-in-square ballpark", () => {
    // The inscribed circle of an equilateral triangle drawn inside its bounding square is
    // roughly half the square's linear extent — pin the chosen value to a sane range rather
    // than an exact magic number, so future re-tuning doesn't have to touch this proof.
    const scale = fontScaleFor(D20_GEOMETRY.sides);
    expect(scale).toBeGreaterThan(0.2);
    expect(scale).toBeLessThanOrEqual(0.45);
  });

  test("an unrecognized shape falls back to the default (square-face) scale", () => {
    expect(fontScaleFor(999)).toBe(PRE_FU2_SCALE);
  });

  test("FU3: d8 (also triangular faces) shares the d20's smaller scale exactly", () => {
    expect(fontScaleFor(D8_GEOMETRY.sides)).toBe(fontScaleFor(D20_GEOMETRY.sides));
    expect(fontScaleFor(D8_GEOMETRY.sides)).toBeLessThan(PRE_FU2_SCALE);
  });

  test("FU3: d12 (pentagonal faces) sits strictly between the triangular and square scales", () => {
    const d12 = fontScaleFor(D12_GEOMETRY.sides);
    expect(d12).toBeGreaterThan(fontScaleFor(D20_GEOMETRY.sides));
    expect(d12).toBeLessThan(PRE_FU2_SCALE);
  });

  test("Track A2: d10 (kite faces) shares d12's pentagon scale (roomier than a triangle, short of a full square)", () => {
    expect(fontScaleFor(D10_GEOMETRY.sides)).toBe(fontScaleFor(D12_GEOMETRY.sides));
    expect(fontScaleFor(D10_GEOMETRY.sides)).toBeGreaterThan(fontScaleFor(D20_GEOMETRY.sides));
    expect(fontScaleFor(D10_GEOMETRY.sides)).toBeLessThan(PRE_FU2_SCALE);
  });

  test("Track B2: d4 (corner-anchored — three glyphs share one triangular cell) gets a noticeably smaller scale than the single-centered-glyph triangle (d20/d8)", () => {
    expect(fontScaleFor(D4_GEOMETRY.sides)).toBeLessThan(fontScaleFor(D20_GEOMETRY.sides));
    expect(fontScaleFor(D4_GEOMETRY.sides)).toBeGreaterThan(0);
  });
});
