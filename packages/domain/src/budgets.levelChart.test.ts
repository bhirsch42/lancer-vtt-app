/**
 * The p.19 LEVEL CHART, transcribed literally, asserted against every budget helper.
 *
 * This file exists to make one whole class of bug non-recurring: an off-by-one in a
 * `base + level` allocation budget. `HASE_BUDGET_BASE = 3` survived against a printed
 * `2` because every test that touched HASE asserted against *the constant* rather than
 * against the book — a formula checked against itself passes at any value.
 *
 * So the rule for this file: **the expected side must be transcribed digits, never a
 * formula.** `CHART` below is a hand-copy of the printed table (Lancer Core, p.19,
 * "LEVEL CHART", § 1 Building Pilots and Mechs) — twelve rows of literals with no
 * arithmetic in sight. If you ever find yourself writing `2 + ll` in this file, stop:
 * that is the exact circularity this test was written to break.
 *
 * Corroborating sources for the same numbers (all three agree, none is the chart itself):
 *   - p.35 prose: "At LL0, your character starts with two points to spend on mech skills."
 *   - `reference/lancer-data/lib/rules.json`: `minimum_mech_skills: 2`,
 *     `minimum_pilot_skills: 4`, `minimum_pilot_talents: 3`, `trigger_bonus_per_rank: 2`.
 *   - COMP/CON's `MechSkillsController` computes `MinimumMechSkills + Level`.
 *
 * One unit conversion is unavoidable and is called out explicitly below: the chart counts
 * pilot trigger **points**, our model counts trigger **ranks**.
 */
import { describe, expect, test } from "bun:test";

import {
  coreBonusBudget,
  haseBudget,
  skillBudget,
  talentBudget,
} from "./budgets";
import { licenseBudget } from "./licenses";
import type { PilotData } from "./types";

/**
 * One printed row of the p.19 LEVEL CHART. Field names mirror the printed column
 * headers so a reader can check this file against the book column by column.
 *
 * `pilotTriggerPoints` is the chart's own unit and is deliberately kept in that unit
 * rather than pre-converted: a trigger rank grants a flat **+2** to its trigger rolls
 * (`rules.json` `trigger_bonus_per_rank: 2`, and the column header's "+6 MAX" = rank 3),
 * so `ranks = points / 2`. Transcribing the printed number and converting *in the test*
 * keeps the transcription honest — pre-dividing by hand would smuggle a derivation into
 * the column the test is supposed to be reading off the page.
 */
type ChartRow = {
  ll: number;
  grit: number;
  totalMechSkillPoints: number;
  totalLicenseRanks: number;
  totalTalentRanks: number;
  totalCoreBonuses: number;
  pilotTriggerPoints: number;
};

/** Lancer Core Rulebook p.19, "LEVEL CHART" — transcribed, not computed. */
const CHART: ChartRow[] = [
  // LL  GRIT  MECH SKILL  LICENSE  TALENT  CORE BONUS  TRIGGER PTS
  { ll: 0, grit: 0, totalMechSkillPoints: 2, totalLicenseRanks: 0, totalTalentRanks: 3, totalCoreBonuses: 0, pilotTriggerPoints: 8 },
  { ll: 1, grit: 1, totalMechSkillPoints: 3, totalLicenseRanks: 1, totalTalentRanks: 4, totalCoreBonuses: 0, pilotTriggerPoints: 10 },
  { ll: 2, grit: 1, totalMechSkillPoints: 4, totalLicenseRanks: 2, totalTalentRanks: 5, totalCoreBonuses: 0, pilotTriggerPoints: 12 },
  { ll: 3, grit: 2, totalMechSkillPoints: 5, totalLicenseRanks: 3, totalTalentRanks: 6, totalCoreBonuses: 1, pilotTriggerPoints: 14 },
  { ll: 4, grit: 2, totalMechSkillPoints: 6, totalLicenseRanks: 4, totalTalentRanks: 7, totalCoreBonuses: 1, pilotTriggerPoints: 16 },
  { ll: 5, grit: 3, totalMechSkillPoints: 7, totalLicenseRanks: 5, totalTalentRanks: 8, totalCoreBonuses: 1, pilotTriggerPoints: 18 },
  { ll: 6, grit: 3, totalMechSkillPoints: 8, totalLicenseRanks: 6, totalTalentRanks: 9, totalCoreBonuses: 2, pilotTriggerPoints: 20 },
  { ll: 7, grit: 4, totalMechSkillPoints: 9, totalLicenseRanks: 7, totalTalentRanks: 10, totalCoreBonuses: 2, pilotTriggerPoints: 22 },
  { ll: 8, grit: 4, totalMechSkillPoints: 10, totalLicenseRanks: 8, totalTalentRanks: 11, totalCoreBonuses: 2, pilotTriggerPoints: 24 },
  { ll: 9, grit: 5, totalMechSkillPoints: 11, totalLicenseRanks: 9, totalTalentRanks: 12, totalCoreBonuses: 3, pilotTriggerPoints: 26 },
  { ll: 10, grit: 5, totalMechSkillPoints: 12, totalLicenseRanks: 10, totalTalentRanks: 13, totalCoreBonuses: 3, pilotTriggerPoints: 28 },
  { ll: 11, grit: 6, totalMechSkillPoints: 13, totalLicenseRanks: 11, totalTalentRanks: 14, totalCoreBonuses: 3, pilotTriggerPoints: 30 },
  { ll: 12, grit: 6, totalMechSkillPoints: 14, totalLicenseRanks: 12, totalTalentRanks: 15, totalCoreBonuses: 4, pilotTriggerPoints: 32 },
];

/** `rules.json` `trigger_bonus_per_rank` — the chart's points-per-rank for triggers. */
const TRIGGER_BONUS_PER_RANK = 2;

/**
 * A bare pilot at `level`. Only `level` is read by the budget helpers under test, but the
 * fixture is fully typed (no `as PilotData` cast) on purpose: a cast here would let the
 * chart keep passing against a `PilotData` that had drifted underneath it.
 */
function pilotAtLevel(level: number): PilotData {
  return {
    id: `p-ll${level}`,
    callsign: "CHART",
    name: "Chart Subject",
    owner: "actor-chart",
    level,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    mechs: [],
    printedMechs: {},
  };
}

describe("p.19 LEVEL CHART — every budget, every level", () => {
  test("the transcription covers LL 0–12 with no gaps", () => {
    expect(CHART.map((r) => r.ll)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  for (const row of CHART) {
    const pilot = pilotAtLevel(row.ll);

    test(`LL${row.ll}: mech skill points = ${row.totalMechSkillPoints}`, () => {
      expect(haseBudget(pilot)).toBe(row.totalMechSkillPoints);
    });

    test(`LL${row.ll}: talent ranks = ${row.totalTalentRanks}`, () => {
      expect(talentBudget(pilot)).toBe(row.totalTalentRanks);
    });

    test(`LL${row.ll}: core bonuses = ${row.totalCoreBonuses}`, () => {
      expect(coreBonusBudget(pilot)).toBe(row.totalCoreBonuses);
    });

    test(`LL${row.ll}: trigger points ${row.pilotTriggerPoints} = ${row.pilotTriggerPoints / TRIGGER_BONUS_PER_RANK} ranks`, () => {
      // The one unit conversion (see the `ChartRow` doc): the book prints the +N bonus
      // total, we allocate ranks. The division is the conversion, NOT the budget formula.
      expect(skillBudget(pilot)).toBe(row.pilotTriggerPoints / TRIGGER_BONUS_PER_RANK);
    });
  }
});

/**
 * The license-rank budget is level-keyed like the other four but lives in `licenses.ts`
 * and is spent against a *seeded* GMS entry, so it reads through `licenseBudget` on the
 * same bare pilot. The chart's TOTAL LICENSE RANKS column is the whole rule.
 */
describe("p.19 LEVEL CHART — license ranks", () => {
  for (const row of CHART) {
    test(`LL${row.ll}: license ranks = ${row.totalLicenseRanks}`, () => {
      expect(licenseBudget(pilotAtLevel(row.ll))).toBe(row.totalLicenseRanks);
    });
  }
});

/**
 * `grit` is transcribed for fidelity to the printed row but is **not** asserted: it is a
 * computed bonus rather than an allocation budget, and today it has no exported helper —
 * it lives privately inside `sp.ts` (`ceil(level / 2)`) as an input to the SP formula.
 * Kept here so the row is a complete copy of the page; if grit is ever hoisted into a
 * shared helper, assert it against this column rather than re-deriving the formula.
 */
describe("p.19 LEVEL CHART — grit (transcribed, not yet asserted)", () => {
  test("the grit column is transcribed for every row", () => {
    expect(CHART.every((r) => Number.isInteger(r.grit))).toBe(true);
  });
});
