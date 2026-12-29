/**
 * Talent-exclusive gear gate — the `meetsTalentRequirement` predicate unit tests.
 * Mirrors `licenses.test.ts`'s shape for the parallel `meetsLicenseRequirement` gate.
 */
import { describe, expect, test } from "bun:test";
import type { PilotData } from "./types";
import { seededGmsLicense } from "./licenses";
import { meetsTalentRequirement, talentRequirement } from "./talentGear";

function pilot(over: Partial<PilotData>): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test",
    level: 0,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [seededGmsLicense()],
    coreBonuses: [],
    gear: [], printedMechs: {},
    mechs: [],
    owner: null,
    ...over,
  };
}

describe("talentRequirement", () => {
  test("null when the item carries no talent_id", () => {
    expect(talentRequirement({})).toBeNull();
    expect(talentRequirement({ talent_rank: 2 })).toBeNull(); // no id, still ungated
  });

  test("reads (id, rank) off the item", () => {
    expect(talentRequirement({ talent_id: "t_engineer", talent_rank: 1 })).toEqual({
      id: "t_engineer",
      rank: 1,
    });
    expect(talentRequirement({ talent_id: "t_nuclear_cavalier", talent_rank: 3 })).toEqual({
      id: "t_nuclear_cavalier",
      rank: 3,
    });
  });

  test("defaults rank to 1 when the item carries an id but no rank", () => {
    expect(talentRequirement({ talent_id: "t_engineer" })).toEqual({
      id: "t_engineer",
      rank: 1,
    });
  });
});

describe("meetsTalentRequirement", () => {
  test("an item with no talent_id always passes", () => {
    const p = pilot({ talents: {} });
    expect(meetsTalentRequirement(p, {})).toBe(true);
  });

  test("owned rank >= required rank passes", () => {
    const p = pilot({ talents: { t_walking_armory: 1 } });
    expect(meetsTalentRequirement(p, { talent_id: "t_walking_armory", talent_rank: 1 })).toBe(true);
  });

  test("owned rank < required rank is rejected", () => {
    const p = pilot({ talents: {} });
    expect(meetsTalentRequirement(p, { talent_id: "t_walking_armory", talent_rank: 1 })).toBe(false);
  });

  test("rank boundary: a rank-2 item needs owned rank >= 2, rank 1 is not enough", () => {
    const rank1 = pilot({ talents: { t_technophile: 1 } });
    const rank2 = pilot({ talents: { t_technophile: 2 } });
    const req = { talent_id: "t_technophile", talent_rank: 2 };
    expect(meetsTalentRequirement(rank1, req)).toBe(false);
    expect(meetsTalentRequirement(rank2, req)).toBe(true);
  });

  test("owning an unrelated talent doesn't satisfy a different talent's gate", () => {
    const p = pilot({ talents: { t_engineer: 3 } });
    expect(meetsTalentRequirement(p, { talent_id: "t_walking_armory", talent_rank: 1 })).toBe(false);
  });
});
