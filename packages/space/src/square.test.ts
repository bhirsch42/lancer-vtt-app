/**
 * Square-grid directional template tests — the attack-overlay AoE primitives
 * ({@link aimVector} / {@link ray} / {@link cone}). The disk/footprint/line primitives
 * are exercised through the `Space` contract (`squareSpace.test.ts`); these three
 * are square-only render affordances with no `Space`-method twin, so they get a
 * focused unit test here.
 *
 * The load-bearing group is "off-axis aims" under `ray`: templates aim off the raw
 * delta rather than collapsing to one of 8 directions, which would fire an oblique
 * Line somewhere the player hadn't aimed. The three properties that makes rest on —
 * exactly-`n` cells, king-connected, and the straight 8-way answer on the 8 pure
 * bearings — are each pinned below.
 */
import { describe, expect, test } from "bun:test";
import { type Square, aimVector, cone, ray, square, squareKey } from "./square";

const keys = (cells: Square[]) => new Set(cells.map(squareKey));

/** Chebyshev distance — the metric Lancer measures a template's length in. */
const cheb = (a: Square, b: Square) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

describe("aimVector", () => {
  test("is the raw delta — NOT snapped to any fixed direction set", () => {
    // A 5:1 aim stays a 5:1 aim; snapping to 8 directions would flatten this to
    // square(1, 0), discarding the y-component entirely.
    expect(aimVector(square(0, 0), square(5, 1))).toEqual(square(5, 1));
    expect(aimVector(square(2, 2), square(-1, 5))).toEqual(square(-3, 3));
  });
  test("toward === apex has no direction", () => {
    expect(aimVector(square(3, 3), square(3, 3))).toBeNull();
  });
});

describe("ray (LINE template)", () => {
  test("walks n cells out in the aimed direction, excluding the apex", () => {
    expect(ray(square(0, 0), square(1, 0), 3)).toEqual([square(1, 0), square(2, 0), square(3, 0)]);
  });
  test("projects its full length regardless of how near the cursor is", () => {
    // Aim one cell east, but a Line 4 still reaches four cells out.
    expect(ray(square(0, 0), square(1, 0), 4)).toHaveLength(4);
  });
  test("follows a diagonal aim", () => {
    expect(ray(square(0, 0), square(2, 2), 2)).toEqual([square(1, 1), square(2, 2)]);
  });
  test("empty for n <= 0 or no aim", () => {
    expect(ray(square(0, 0), square(1, 0), 0)).toEqual([]);
    expect(ray(square(0, 0), square(0, 0), 3)).toEqual([]);
  });

  describe("off-axis aims (decisions/0153)", () => {
    test("a 2:1 aim staircases instead of snapping to due-east", () => {
      // A 2:1 dominance test would snap this to (1,0) — a Line straight east, nowhere
      // near where the player aimed. It rasterizes instead: the true ray is y = x/2, so
      // x=1 is a corner tie (rounds away, to y=1), x=2 is exact, and so on.
      expect(ray(square(0, 0), square(2, 1), 4)).toEqual([
        square(1, 1),
        square(2, 1),
        square(3, 2),
        square(4, 2),
      ]);
    });

    test("a shallow 5:1 aim leans off-axis at the right depth", () => {
      // y = x/5: rounds to 0 through x=2, to 1 from x=3 — not a flat due-east line.
      expect(ray(square(0, 0), square(5, 1), 5)).toEqual([
        square(1, 0),
        square(2, 0),
        square(3, 1),
        square(4, 1),
        square(5, 1),
      ]);
    });

    test("a y-major aim rasterizes the same way with the axes swapped", () => {
      // The mirror of the 2:1 case about the x=y diagonal — the walk is driven purely
      // by |dx|/|dy|, so the two must be reflections of each other.
      expect(ray(square(0, 0), square(1, 2), 4)).toEqual([
        square(1, 1),
        square(1, 2),
        square(2, 3),
        square(2, 4),
      ]);
    });

    test("the aim's LENGTH doesn't matter, only its bearing", () => {
      // Aiming at (2,1) and at (6,3) is the same bearing — a Line 4 must be identical.
      expect(ray(square(0, 0), square(6, 3), 4)).toEqual(ray(square(0, 0), square(2, 1), 4));
    });

    test("a Line n is ALWAYS exactly n cells, at every bearing", () => {
      // RAW p.64: "X spaces long and 1 space wide." A supercover rasterization would
      // hit 6-7 cells for an obliquely-aimed Line 5; this must not.
      for (let dx = -7; dx <= 7; dx++) {
        for (let dy = -7; dy <= 7; dy++) {
          if (dx === 0 && dy === 0) continue;
          expect(ray(square(0, 0), square(dx, dy), 5)).toHaveLength(5);
        }
      }
    });

    test("cell i sits at Chebyshev distance exactly i — so n steps IS a Line n", () => {
      // Lancer measures a diagonal as 1 space, so Chebyshev depth is the template's
      // length. This is what makes "exactly n cells" also mean "reaches exactly n out".
      for (let dx = -7; dx <= 7; dx++) {
        for (let dy = -7; dy <= 7; dy++) {
          if (dx === 0 && dy === 0) continue;
          const cells = ray(square(0, 0), square(dx, dy), 6);
          cells.forEach((c, i) => expect(cheb(square(0, 0), c)).toBe(i + 1));
        }
      }
    });

    test("is king-connected — no gaps, so it reads as one unbroken beam", () => {
      for (let dx = -7; dx <= 7; dx++) {
        for (let dy = -7; dy <= 7; dy++) {
          if (dx === 0 && dy === 0) continue;
          const cells = [square(0, 0), ...ray(square(0, 0), square(dx, dy), 6)];
          for (let i = 1; i < cells.length; i++) expect(cheb(cells[i - 1]!, cells[i]!)).toBe(1);
        }
      }
    });

    test("the 8 pure bearings are bit-identical to the old 8-way snapping", () => {
      // Free aiming only ADDS bearings between the 8 pure ones. A cardinal aim has
      // minor === 0 (the minor axis never advances); a true diagonal has
      // major === minor (it advances every step). Both reproduce `apex + dir * i`.
      const pure = [square(1, 0), square(1, 1), square(0, 1), square(-1, 1), square(-1, 0), square(-1, -1), square(0, -1), square(1, -1)];
      for (const dir of pure) {
        const want = [1, 2, 3, 4].map((i) => square(dir.x * i, dir.y * i));
        expect(ray(square(0, 0), dir, 4)).toEqual(want);
        expect(ray(square(0, 0), square(dir.x * 3, dir.y * 3), 4)).toEqual(want); // and at any aim length
      }
    });

    test("is mirror-symmetric under sign flips", () => {
      // Aiming north-east-ish and south-east-ish must produce reflected templates, not
      // one fat side and one thin one — the tie-break reads |dx|/|dy| and reapplies the
      // signs afterward precisely so this holds.
      const up = ray(square(0, 0), square(3, 1), 5);
      const down = ray(square(0, 0), square(3, -1), 5);
      expect(down).toEqual(up.map((c) => square(c.x, -c.y)));
      const left = ray(square(0, 0), square(-3, 1), 5);
      expect(left).toEqual(up.map((c) => square(-c.x, c.y)));
    });

    test("is translation-invariant (the apex is just an origin)", () => {
      const atOrigin = ray(square(0, 0), square(5, 2), 5);
      const moved = ray(square(-4, 7), square(1, 9), 5);
      expect(moved).toEqual(atOrigin.map((c) => square(c.x - 4, c.y + 7)));
    });
  });
});

describe("cone (CONE template)", () => {
  test("an orthogonal cone fans out as a triangle (|perp| <= along), apex excluded", () => {
    // East, length 2: column 1 spans y∈[-1,1] (3 cells), column 2 spans y∈[-2,2] (5 cells).
    const got = keys(cone(square(0, 0), square(1, 0), 2));
    const want = keys([
      square(1, -1), square(1, 0), square(1, 1),
      square(2, -2), square(2, -1), square(2, 0), square(2, 1), square(2, 2),
    ]);
    expect(got).toEqual(want);
  });

  test("never includes the apex and never reaches behind it", () => {
    const cells = cone(square(0, 0), square(1, 0), 3);
    expect(cells.some((c) => c.x === 0 && c.y === 0)).toBe(false); // apex excluded
    expect(cells.every((c) => c.x >= 1)).toBe(true); // nothing behind the aim axis
  });

  test("a diagonal cone covers the forward quadrant within reach", () => {
    // North-east, length 2: the quarter-wedge from due-east to due-north, apex excluded.
    const got = keys(cone(square(0, 0), square(1, 1), 2));
    const want = keys([
      square(1, 0), square(1, 1), square(0, 1),
      square(2, 0), square(2, 1), square(2, 2), square(1, 2), square(0, 2),
    ]);
    expect(got).toEqual(want);
  });

  test("empty for n <= 0 or no aim", () => {
    expect(cone(square(0, 0), square(1, 0), 0)).toEqual([]);
    expect(cone(square(0, 0), square(0, 0), 3)).toEqual([]);
  });

  describe("off-axis aims (decisions/0153)", () => {
    test("an oblique aim tilts the wedge instead of snapping it to due-east", () => {
      // Snapping a 2:1 aim to (1,0) would produce a plain due-east cone. The wedge
      // leans instead: cells the tilt swings ONTO are included and cells it swings OFF
      // are dropped, both checked so this can't pass on a template that merely got
      // bigger.
      const tilted = keys(cone(square(0, 0), square(2, 1), 3));
      const east = keys(cone(square(0, 0), square(1, 0), 3));
      expect(tilted).not.toEqual(east);
      expect(tilted.has(squareKey(square(1, 2)))).toBe(true); // swung onto the wedge
      expect(east.has(squareKey(square(1, 2)))).toBe(false);
      expect(tilted.has(squareKey(square(1, -1)))).toBe(false); // swung off it
      expect(east.has(squareKey(square(1, -1)))).toBe(true);
    });

    test("the aim's LENGTH doesn't matter, only its bearing", () => {
      // `along`/`perp` are a dot and a cross product against the same vector, so
      // scaling the aim scales both sides of `|perp| <= along` identically.
      expect(keys(cone(square(0, 0), square(6, 3), 3))).toEqual(keys(cone(square(0, 0), square(2, 1), 3)));
    });

    test("never includes the apex and never reaches behind the aim, at any bearing", () => {
      for (let dx = -5; dx <= 5; dx++) {
        for (let dy = -5; dy <= 5; dy++) {
          if (dx === 0 && dy === 0) continue;
          for (const c of cone(square(0, 0), square(dx, dy), 4)) {
            expect(c.x === 0 && c.y === 0).toBe(false); // apex excluded
            expect(c.x * dx + c.y * dy).toBeGreaterThan(0); // strictly forward of the apex
          }
        }
      }
    });

    test("the 8 pure bearings are unchanged by the switch to a free aim", () => {
      // There the raw delta is a positive multiple of the unit direction, and the
      // wedge test is scale-invariant — so the template is the plain 8-way one.
      const pure = [square(1, 0), square(1, 1), square(0, 1), square(-1, 1), square(-1, 0), square(-1, -1), square(0, -1), square(1, -1)];
      for (const dir of pure) {
        const scaled = square(dir.x * 4, dir.y * 4);
        expect(keys(cone(square(0, 0), scaled, 3))).toEqual(keys(cone(square(0, 0), dir, 3)));
      }
    });
  });
});
