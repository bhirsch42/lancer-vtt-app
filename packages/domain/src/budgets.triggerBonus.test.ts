/**
 * The skill-trigger **rank → roll bonus** ladder, transcribed from the book.
 *
 * `PilotData.skills` stores a *rank* (1–3) because that's the unit the `4 + level` budget
 * and the LL0 per-key ceiling meter. A human never sees a rank, though — a trigger is
 * written on a character sheet as its **bonus**, and the two numbers are not the same.
 * Rendering the raw rank makes a fresh LL0 pilot's four triggers read "+1" where the book
 * says "+2".
 *
 * Same discipline as `budgets.levelChart.test.ts`: **the expected side is literal digits,
 * never `rank * TRIGGER_BONUS_PER_RANK`.** Asserting the mapping against the constant it's
 * built from is the exact circularity that lets an off-by-one live — it would pass at any
 * multiplier. The literals below are the printed ones:
 *
 *   - p.18, the LL0 starting build: "Four +2 pilot triggers (p. 25)."
 *   - p.25: "At LL0, your pilot gets four triggers at +2 each."
 *   - p.18, LEVELING UP: "+[rules text omitted]" — so rank N is
 *     worth +2N, and the ladder tops out at rank III = +6 (`max_trigger_rank: 3`).
 *   - p.28's sample LL3 pilot spends three trigger increases on one trigger and prints it
 *     as "Read a situation (+6)" — the top of that ladder, in the book's own hand.
 *   - `reference/lancer-data/lib/rules.json`: `"trigger_bonus_per_rank": 2`,
 *     `"max_trigger_rank": 3`, `"minimum_pilot_skills": 4`.
 */
import { describe, expect, test } from "bun:test";

import { MAX_TRIGGER_RANK, triggerBonus } from "./budgets";

/**
 * Rank → the bonus the book prints for it. Hand-transcribed; no arithmetic. If you are
 * tempted to generate this table, don't — generating it from the multiplier is what makes
 * the assertion vacuous.
 */
const PRINTED_LADDER: { rank: number; bonus: number }[] = [
  { rank: 1, bonus: 2 },
  { rank: 2, bonus: 4 },
  { rank: 3, bonus: 6 },
];

describe("skill-trigger rank → roll bonus (Core p.18/25/28)", () => {
  for (const { rank, bonus } of PRINTED_LADDER) {
    test(`rank ${rank} is a +${bonus} trigger`, () => {
      expect(triggerBonus(rank)).toBe(bonus);
    });
  }

  test("an unowned trigger (rank 0) is worth nothing", () => {
    expect(triggerBonus(0)).toBe(0);
  });

  test("the ladder covers every rank the reducer will accept", () => {
    // The transcribed table must not silently stop short of the reducer's ceiling: if
    // `MAX_TRIGGER_RANK` ever rises, this fails until the new printed row is transcribed.
    expect(MAX_TRIGGER_RANK).toBe(PRINTED_LADDER.length);
  });

  test("the LL0 build is four +2 triggers — 8 points of bonus across 4 ranks", () => {
    // The p.18 line in full ("Four +2 pilot triggers"): four *distinct* rank-I keys, each
    // displayed as +2. Written out rather than multiplied so a "+1 not +2" regression can't
    // hide behind a formula.
    const ll0 = [1, 1, 1, 1].map(triggerBonus);
    expect(ll0).toEqual([2, 2, 2, 2]);
  });
});
