/**
 * An ad-hoc `/roll` feed entry ({@link RollFeedEntry}) projects onto the right dice
 * (shape + value + kept) and round-trips on its mesh.
 *
 * The fixtures are the shapes the server actually broadcasts (`/roll 2d6+3`, `d20+2`, a d3, a
 * keep-highest pool, and a compound `1d20+2d6` — several pools of different die sizes in one
 * entry). For each we assert (1) the projection ({@link diceSpecsFromFeedRoll}) emits one die per
 * recorded draw with **its own group's** `sides`, the recorded `value`, and the recorded `kept`
 * flag (a dropped die dimmed), and (2) every die lands on its recorded value when re-oriented on
 * the mesh `geometryForSides` picks — the same primitive the per-shape physics harness proves, so
 * a d20/d6/d3 pool is validated end-to-end without a browser.
 */
import { describe, expect, test } from "bun:test";
import type { RollFeedEntry } from "@lancer-vtt/shared";
import { diceSpecsFromFeedRoll, formatFeedRollSummary } from "./feedRollDice";
import { orientToValue } from "./orientToValue";
import { readFace } from "./readFace";
import { geometryForSides } from "./dieGeometry";
import type { DiceSpec } from "./rollChoreography";
import { recordThrowBatch, shownQuatAt } from "./bakedCorrection";
import type { ThrowBounds } from "./diceBody";

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

/** Each spec lands on exactly its recorded value when re-oriented on its real shape. */
function assertSpecsLandOnTheirMeshes(specs: readonly DiceSpec[]): void {
  for (const spec of specs) {
    const geometry = geometryForSides(spec.sides);
    const landed = readFace(orientToValue(IDENTITY, spec.value, geometry), geometry);
    expect(landed.value).toBe(spec.value);
    expect(landed.bestDot).toBeGreaterThan(0.999);
  }
}

/** Minimal {@link RollFeedEntry} fixture — only the fields the projection reads matter. */
function rollEntry(fields: Pick<RollFeedEntry, "notation" | "groups" | "total">): RollFeedEntry {
  return { kind: "roll", id: "r1", authorSlotId: "Pilot-1", ts: 0, ...fields };
}

/** The common single-pool case (`2d6+3` — one dice term, the flat modifier folded into `total`). */
function onePool(fields: {
  notation: string;
  sides: number;
  draws: number[];
  kept: boolean[];
  total: number;
}): RollFeedEntry {
  const { notation, sides, draws, kept, total } = fields;
  return rollEntry({ notation, groups: [{ sides, draws, kept, sign: 1 }], total });
}

describe("diceSpecsFromFeedRoll — /roll feed entry → dice on recorded faces", () => {
  test("`2d6+3`: two d6 landing on their recorded faces, both kept", () => {
    const entry = onePool({ notation: "2d6+3", sides: 6, draws: [5, 3], kept: [true, true], total: 11 });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs).toEqual([
      { sides: 6, value: 5, kept: true },
      { sides: 6, value: 3, kept: true },
    ]);
    assertSpecsLandOnTheirMeshes(specs);
  });

  test("`d20+2`: a single d20 on its recorded face", () => {
    const entry = onePool({ notation: "1d20+2", sides: 20, draws: [17], kept: [true], total: 19 });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs).toEqual([{ sides: 20, value: 17, kept: true }]);
    assertSpecsLandOnTheirMeshes(specs);
  });

  test("a d3 picks the d3 mesh (not defaulted to d6) — the wire `sides` is honored", () => {
    const entry = onePool({ notation: "1d3", sides: 3, draws: [2], kept: [true], total: 2 });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs).toEqual([{ sides: 3, value: 2, kept: true }]);
    assertSpecsLandOnTheirMeshes(specs);
  });

  test("`4d6kh3+1`: the dropped (kl/kh) die is marked not-kept → dimmed, still shown on its face", () => {
    const entry = onePool({ notation: "4d6kh3+1", sides: 6, draws: [5, 2, 6, 4], kept: [true, false, true, true], total: 16 });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs.map((s) => s.kept)).toEqual([true, false, true, true]);
    // Every die — kept or dropped — still lands on its recorded value (dropped reads as dimmed, not absent).
    expect(specs.map((s) => s.value)).toEqual([5, 2, 6, 4]);
    assertSpecsLandOnTheirMeshes(specs);
  });

  test("a kept[] shorter than draws[] defaults the missing flags to kept (defensive)", () => {
    const entry = onePool({ notation: "2d6", sides: 6, draws: [4, 1], kept: [false], total: 1 });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs.map((s) => s.kept)).toEqual([false, true]);
  });

  test("a d8 picks its own mesh (FU3 — no longer falls back to d20)", () => {
    const entry = onePool({ notation: "1d8", sides: 8, draws: [7], kept: [true], total: 7 });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs).toEqual([{ sides: 8, value: 7, kept: true }]); // its own d8 mesh, not the d20 shell
    assertSpecsLandOnTheirMeshes(specs);
  });

  test("a d12 picks its own mesh (FU3 — no longer falls back to d20)", () => {
    const entry = onePool({ notation: "1d12", sides: 12, draws: [11], kept: [true], total: 11 });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs).toEqual([{ sides: 12, value: 11, kept: true }]); // its own d12 mesh, not the d20 shell
    assertSpecsLandOnTheirMeshes(specs);
  });

  test("a d10 picks its own mesh (`dice-d10-d4-shapes` Track A2 — no longer falls back to d20)", () => {
    const entry = onePool({ notation: "1d10", sides: 10, draws: [7], kept: [true], total: 7 });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs).toEqual([{ sides: 10, value: 7, kept: true }]); // its own d10 mesh, not the d20 shell
    assertSpecsLandOnTheirMeshes(specs);
  });

  test("a d4 picks its own mesh (`dice-d10-d4-shapes` Track B2 — no longer falls back to d20)", () => {
    const entry = onePool({ notation: "1d4", sides: 4, draws: [3], kept: [true], total: 3 });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs).toEqual([{ sides: 4, value: 3, kept: true }]); // its own d4 mesh, not the d20 shell
    assertSpecsLandOnTheirMeshes(specs);
  });

  test("an un-showable value (d100 roll of 73) still projects to a supported mesh and never throws — best-effort, no-op orient", () => {
    const entry = onePool({ notation: "1d100", sides: 100, draws: [73], kept: [true], total: 73 });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs).toEqual([{ sides: 20, value: 73, kept: true }]); // d100 → d20 mesh, true value preserved on the spec
    const geometry = geometryForSides(specs[0]!.sides); // does not throw
    // 73 is on NO d20 face, so `orientToValue` no-ops (returns the input orientation unchanged)
    // rather than throwing — the die lands best-effort, the readout panel carries `notation = total`.
    const oriented = orientToValue(IDENTITY, specs[0]!.value, geometry);
    expect(oriented).toEqual(IDENTITY); // no-op: left as-settled, not crashed
    // And reading that orientation back does not throw and yields a real (best-effort) d20 face.
    expect(() => readFace(oriented, geometry)).not.toThrow();
  });

  test("`1d20 + 2d6`: each pool's dice take THEIR OWN mesh, flattened in notation order", () => {
    // The whole point of the per-group wire: one roll, two die sizes. Projecting every draw onto
    // the first group's `sides` (the pre-compound shape) would put the 3 and 5 on d20 meshes.
    const entry = rollEntry({
      notation: "1d20+2d6",
      groups: [
        { sides: 20, draws: [14], kept: [true], sign: 1 },
        { sides: 6, draws: [3, 5], kept: [true, true], sign: 1 },
      ],
      total: 22,
    });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs).toEqual([
      { sides: 20, value: 14, kept: true },
      { sides: 6, value: 3, kept: true },
      { sides: 6, value: 5, kept: true },
    ]);
    assertSpecsLandOnTheirMeshes(specs);
  });

  test("a SUBTRACTED pool still throws its dice, on its own mesh, showing what was rolled", () => {
    // `1d20-2d6`: the sign moves the TOTAL, not the physical dice — there is no negative die to
    // show, so the subtracted pool's faces render exactly like any other.
    const entry = rollEntry({
      notation: "1d20-2d6",
      groups: [
        { sides: 20, draws: [18], kept: [true], sign: 1 },
        { sides: 6, draws: [4, 5], kept: [true, true], sign: -1 },
      ],
      total: 9,
    });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs).toEqual([
      { sides: 20, value: 18, kept: true },
      { sides: 6, value: 4, kept: true },
      { sides: 6, value: 5, kept: true },
    ]);
    assertSpecsLandOnTheirMeshes(specs);
  });

  test("per-pool keep flags survive the flatten — a dropped die in the SECOND pool dims that die", () => {
    // Flattening must keep each draw paired with its own group's kept[] index, not re-index into
    // a single flat array: the dropped die here is index 1 OF POOL TWO, i.e. flat index 2.
    const entry = rollEntry({
      notation: "1d20+3d6kh2",
      groups: [
        { sides: 20, draws: [11], kept: [true], sign: 1 },
        { sides: 6, draws: [6, 1, 4], kept: [true, false, true], sign: 1 },
      ],
      total: 21,
    });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs.map((s) => s.kept)).toEqual([true, true, false, true]);
    expect(specs.map((s) => s.value)).toEqual([11, 6, 1, 4]);
  });

  test("an unmodelled die size falls back to d20 PER GROUP, leaving its sibling pool alone", () => {
    // `1d100+2d6`: only the d100 pool takes the d20-shell fallback; the d6s keep their own mesh.
    const entry = rollEntry({
      notation: "1d100+2d6",
      groups: [
        { sides: 100, draws: [73], kept: [true], sign: 1 },
        { sides: 6, draws: [3, 6], kept: [true, true], sign: 1 },
      ],
      total: 82,
    });
    const specs = diceSpecsFromFeedRoll(entry);
    expect(specs.map((s) => s.sides)).toEqual([20, 6, 6]);
  });
});

describe("formatFeedRollSummary", () => {
  test("echoes the recorded notation + total verbatim (never recomputed)", () => {
    expect(formatFeedRollSummary(onePool({ notation: "2d6kh1+3", sides: 6, draws: [5, 2], kept: [true, false], total: 8 }))).toBe(
      "2d6kh1+3 = 8",
    );
  });
});

/**
 * **The load-bearing proof**: a `RollFeedEntry`, projected through
 * {@link diceSpecsFromFeedRoll} and thrown exactly the way `DiceStage.throwSpecs` throws it
 * (mapping `DiceSpec.value` → `ThrowSpec.target`, one die per spec), reaches
 * {@link recordThrowBatch} — the same baked-correction replay engine `bakedCorrection.test.ts`
 * proves lands zero-miss for every other roll source — and the **shown** (baked) orientation
 * reads the server-recorded value. The `rng` is an injected deterministic generator, never
 * `Math.random`, so this exercises the identical pipeline live play runs, with **no second
 * roll/RNG** anywhere in the chain: the feed entry's `draws[]` is the only source of the die's
 * value, from server record to shown mesh face.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BOUNDS: ThrowBounds = { halfWidth: 28, halfDepth: 16 };
const RADIUS = 1.5;

describe("feed → DiceStage.throwSpecs → recordThrowBatch — the real Phase 4 engine, no second RNG", () => {
  test("a single-die /roll's recorded value is what the baked-correction engine shows, over many seeds", () => {
    const rng = mulberry32(0xfeed01);
    for (let i = 0; i < 100; i++) {
      const sides = ([20, 6, 3, 8, 12, 10, 4] as const)[i % 7]!;
      const value = 1 + Math.floor(rng() * sides);
      const entry = onePool({ notation: `1d${sides}`, sides, draws: [value], kept: [true], total: value });
      const specs = diceSpecsFromFeedRoll(entry);
      // The exact mapping `DiceStage.throwSpecs` performs: DiceSpec → ThrowSpec.
      const recorded = recordThrowBatch(
        specs.map((s) => ({ sides: s.sides, target: s.value })),
        { bounds: BOUNDS, radius: RADIUS, rng },
      );
      expect(recorded).toHaveLength(1);
      const die = recorded[0]!;
      const shown = shownQuatAt(die, die.buffer.length - 1);
      const reading = readFace(shown, die.geometry);
      expect(reading.value).toBe(value);
      expect(reading.bestDot).toBeGreaterThan(0.999);
    }
  });

  test("a multi-die pool (`4d6kh3+1`, incl. a dropped die) all land on their recorded values through the real engine", () => {
    const rng = mulberry32(0xfeed02);
    const entry = onePool({ notation: "4d6kh3+1", sides: 6, draws: [5, 2, 6, 4], kept: [true, false, true, true], total: 16 });
    const specs = diceSpecsFromFeedRoll(entry);
    const recorded = recordThrowBatch(
      specs.map((s) => ({ sides: s.sides, target: s.value })),
      { bounds: BOUNDS, radius: RADIUS, rng },
    );
    expect(recorded).toHaveLength(4);
    recorded.forEach((die, i) => {
      const shown = shownQuatAt(die, die.buffer.length - 1);
      const reading = readFace(shown, die.geometry);
      expect(reading.value).toBe(entry.groups[0]!.draws[i]!);
      expect(reading.bestDot).toBeGreaterThan(0.999);
    });
  });

  test("a COMPOUND `/roll 1d20+2d6+1d4` throws mixed meshes in one batch, each on its recorded face", () => {
    const rng = mulberry32(0xfeed04);
    // The claim compound support has to earn at the physics tier: one entry, three pools of three
    // DIFFERENT die sizes, projected and thrown as one batch — and every die lands on its own
    // recorded face on its own shape. A scalar-`sides` wire could not express this roll.
    const entry = rollEntry({
      notation: "1d20+2d6+1d4",
      groups: [
        { sides: 20, draws: [17], kept: [true], sign: 1 },
        { sides: 6, draws: [5, 2], kept: [true, true], sign: 1 },
        { sides: 4, draws: [3], kept: [true], sign: 1 },
      ],
      total: 27,
    });
    const specs = diceSpecsFromFeedRoll(entry);
    // Flattened in notation order, each die on ITS OWN group's mesh — not all on the first pool's.
    expect(specs).toEqual([
      { sides: 20, value: 17, kept: true },
      { sides: 6, value: 5, kept: true },
      { sides: 6, value: 2, kept: true },
      { sides: 4, value: 3, kept: true },
    ]);
    const recorded = recordThrowBatch(
      specs.map((s) => ({ sides: s.sides, target: s.value })),
      { bounds: BOUNDS, radius: RADIUS, rng },
    );
    expect(recorded).toHaveLength(4);
    recorded.forEach((die, i) => {
      expect(die.geometry.sides).toBe(specs[i]!.sides); // the right MESH, per die
      const shown = shownQuatAt(die, die.buffer.length - 1);
      const reading = readFace(shown, die.geometry);
      expect(reading.value).toBe(specs[i]!.value);
      expect(reading.bestDot).toBeGreaterThan(0.999);
    });
  });

  test("a cosmetic d8/d12/d10/d4 ad-hoc roll (FU3 + Track A2 + Track B2) lands on its recorded values through the real engine", () => {
    const rng = mulberry32(0xfeed03);
    // Only the engine round-trip is under test here — that d8/d12/d10/d4 specs reach
    // recordThrowBatch and land correctly — so throw all four as one batch.
    const specs = [
      { sides: 8, value: 6, kept: true },
      { sides: 12, value: 9, kept: true },
      { sides: 10, value: 4, kept: true },
      { sides: 4, value: 2, kept: true },
    ];
    const recorded = recordThrowBatch(
      specs.map((s) => ({ sides: s.sides, target: s.value })),
      { bounds: BOUNDS, radius: RADIUS, rng },
    );
    expect(recorded).toHaveLength(4);
    recorded.forEach((die, i) => {
      const shown = shownQuatAt(die, die.buffer.length - 1);
      const reading = readFace(shown, die.geometry);
      expect(reading.value).toBe(specs[i]!.value);
      expect(reading.bestDot).toBeGreaterThan(0.999);
    });
  });
});
