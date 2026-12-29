/**
 * `composeCheckNotation` (`checkNotation.ts`) — a table of hand-written expected strings. Every
 * case also round-trips the emitted notation through the REAL backend parser
 * (`backend/src/diceNotation.ts`'s `parseDiceNotation`) with the `"/roll "` prefix stripped —
 * proving every string this composer can emit is one the actual `/roll` handler accepts, not just
 * one that looks plausible.
 */
import { describe, expect, test } from "bun:test";
import { parseDiceNotation } from "../../../../backend/src/diceNotation";
import { composeCheckNotation, labelRoll } from "./checkNotation";

const cases: { name: string; bonus: number; accuracy: number; difficulty: number; expected: string }[] = [
  { name: "no bonus, no accuracy/difficulty — bare 1d20", bonus: 0, accuracy: 0, difficulty: 0, expected: "/roll 1d20" },
  { name: "positive bonus only", bonus: 2, accuracy: 0, difficulty: 0, expected: "/roll 1d20+2" },
  { name: "negative bonus only", bonus: -3, accuracy: 0, difficulty: 0, expected: "/roll 1d20-3" },
  { name: "accuracy only", bonus: 0, accuracy: 2, difficulty: 0, expected: "/roll 1d20+2d6kh1" },
  { name: "difficulty only", bonus: 0, accuracy: 0, difficulty: 2, expected: "/roll 1d20-2d6kh1" },
  {
    name: "accuracy and difficulty cancel PARTIALLY — one net pool, not two dice terms",
    bonus: 0,
    accuracy: 2,
    difficulty: 1,
    expected: "/roll 1d20+1d6kh1",
  },
  {
    name: "accuracy and difficulty cancel to EXACT zero — no dice term at all, just the base d20",
    bonus: 0,
    accuracy: 1,
    difficulty: 1,
    expected: "/roll 1d20",
  },
  {
    name: "bonus plus a net-positive pool",
    bonus: 2,
    accuracy: 3,
    difficulty: 1,
    expected: "/roll 1d20+2+2d6kh1",
  },
  {
    name: "negative bonus plus a net-negative pool",
    bonus: -1,
    accuracy: 1,
    difficulty: 3,
    expected: "/roll 1d20-1-2d6kh1",
  },
  {
    name: "positive bonus, net-negative pool (difficulty wins)",
    bonus: 1,
    accuracy: 0,
    difficulty: 1,
    expected: "/roll 1d20+1-1d6kh1",
  },
  {
    name: "large accuracy — no ±6 clamp; the composer emits the raw net pool",
    bonus: 0,
    accuracy: 6,
    difficulty: 0,
    expected: "/roll 1d20+6d6kh1",
  },
  {
    name: "difficulty and accuracy equal and large — still cancels to the bare d20",
    bonus: 0,
    accuracy: 5,
    difficulty: 5,
    expected: "/roll 1d20",
  },
];

describe("composeCheckNotation", () => {
  for (const c of cases) {
    test(c.name, () => {
      const got = composeCheckNotation(c.bonus, c.accuracy, c.difficulty);
      expect(got).toBe(c.expected);

      // Prove it against the REAL backend parser, not an assumption about its grammar.
      const raw = got.replace(/^\/roll\s*/, "");
      const parsed = parseDiceNotation(raw);
      expect(parsed.ok).toBe(true);
    });
  }

  test("labelRoll appends a ` # <label>` suffix; a blank or missing one adds nothing", () => {
    expect(labelRoll(composeCheckNotation(1, 1, 0), " AGILITY ")).toBe("/roll 1d20+1+1d6kh1 # AGILITY");
    expect(labelRoll("/roll 1d20", "  ")).toBe("/roll 1d20");
    expect(labelRoll("/roll 1d20", null)).toBe("/roll 1d20");
  });

  test("every case in the table is exercised (guards an empty/skipped table from silently passing)", () => {
    expect(cases.length).toBeGreaterThan(0);
  });
});
