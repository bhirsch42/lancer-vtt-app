/**
 * License-rank budget/gate helpers + the per-manufacturer rank-count seam.
 *
 * The budget math is raw-only (snapshot invariant: `Σ non-GMS ranks ≤ LL`, each ≤ 3;
 * GMS is free + seeded). The manufacturer mapping is the seam core-bonuses will read
 * — it resolves license id → manufacturer (`source`) against the real compendium.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { PilotData } from "./types";
import {
  GMS_LICENSE_ID,
  MAX_LICENSE_RANK,
  licenseBudget,
  licenseManufacturers,
  licenseRankOf,
  meetsCoreBonusPrereq,
  ranksByManufacturer,
  seededGmsLicense,
  spentLicenseRanks,
  withCoreBonus,
  withLicenseRank,
} from "./licenses";
import { coreBonusBudget } from "./budgets";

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

describe("license budget (snapshot invariant; GMS free)", () => {
  test("seededGmsLicense is the max-rank GMS entry", () => {
    expect(seededGmsLicense()).toEqual({ id: GMS_LICENSE_ID, rank: MAX_LICENSE_RANK });
  });

  test("licenseBudget is the pilot's level", () => {
    expect(licenseBudget(pilot({ level: 0 }))).toBe(0);
    expect(licenseBudget(pilot({ level: 7 }))).toBe(7);
  });

  test("spentLicenseRanks excludes the free GMS license", () => {
    const p = pilot({
      level: 3,
      licenses: [seededGmsLicense(), { id: "blackbeard", rank: 2 }, { id: "nelson", rank: 1 }],
    });
    expect(spentLicenseRanks(p)).toBe(3); // 2 + 1, GMS's 3 excluded
  });

  test("licenseRankOf reads a license's rank (0 when unowned)", () => {
    const p = pilot({ licenses: [seededGmsLicense(), { id: "blackbeard", rank: 2 }] });
    expect(licenseRankOf(p, "gms")).toBe(3);
    expect(licenseRankOf(p, "blackbeard")).toBe(2);
    expect(licenseRankOf(p, "nelson")).toBe(0);
  });
});

describe("withLicenseRank (immutable array swap)", () => {
  test("appends a new license, preserving order", () => {
    const next = withLicenseRank([seededGmsLicense()], "blackbeard", 2);
    expect(next).toEqual([{ id: "gms", rank: 3 }, { id: "blackbeard", rank: 2 }]);
  });

  test("replaces an existing license in place (stable order)", () => {
    const start = [seededGmsLicense(), { id: "blackbeard", rank: 1 }];
    expect(withLicenseRank(start, "blackbeard", 3)).toEqual([
      { id: "gms", rank: 3 },
      { id: "blackbeard", rank: 3 },
    ]);
  });

  test("rank 0 removes the entry", () => {
    const start = [seededGmsLicense(), { id: "blackbeard", rank: 1 }];
    expect(withLicenseRank(start, "blackbeard", 0)).toEqual([{ id: "gms", rank: 3 }]);
  });

  test("does not mutate the input array", () => {
    const start = [seededGmsLicense()];
    withLicenseRank(start, "blackbeard", 2);
    expect(start).toEqual([{ id: "gms", rank: 3 }]);
  });
});

describe("per-manufacturer rank-count seam (compendium-resolved)", () => {
  const compendium = loadCoreCompendium();

  test("licenseManufacturers maps the GMS license id to the GMS manufacturer", () => {
    const mfr = licenseManufacturers(compendium);
    expect(mfr["gms"]).toBe("GMS");
  });

  test("licenseManufacturers maps a frame-named license to its manufacturer source", () => {
    const mfr = licenseManufacturers(compendium);
    // Nelson is an IPS-N frame license (verified in the compendium catalog tests).
    expect(mfr["nelson"]).toBe("IPS-N");
  });

  test("ranksByManufacturer groups a pilot's license ranks by manufacturer", () => {
    const p = pilot({
      level: 4,
      licenses: [seededGmsLicense(), { id: "nelson", rank: 2 }, { id: "blackbeard", rank: 1 }],
    });
    const byMfr = ranksByManufacturer(p, compendium);
    // GMS gets the seeded rank; Nelson + Blackbeard are both IPS-N, so they sum.
    expect(byMfr["GMS"]).toBe(3);
    expect(byMfr["IPS-N"]).toBe(3); // nelson 2 + blackbeard 1
  });

  test("ranksByManufacturer ignores a license id the compendium can't place", () => {
    const p = pilot({ level: 2, licenses: [seededGmsLicense(), { id: "not-a-license", rank: 2 }] });
    const byMfr = ranksByManufacturer(p, compendium);
    expect(byMfr["GMS"]).toBe(3);
    expect(Object.values(byMfr).reduce((a, b) => a + b, 0)).toBe(3); // the bogus id contributed nothing
  });
});

describe("coreBonusBudget (1 per 3rd LL)", () => {
  test("is floor(level / 3): 0/0/0,1,1,1,2 … across the ladder", () => {
    expect(coreBonusBudget(pilot({ level: 0 }))).toBe(0);
    expect(coreBonusBudget(pilot({ level: 2 }))).toBe(0);
    expect(coreBonusBudget(pilot({ level: 3 }))).toBe(1);
    expect(coreBonusBudget(pilot({ level: 5 }))).toBe(1);
    expect(coreBonusBudget(pilot({ level: 6 }))).toBe(2);
    expect(coreBonusBudget(pilot({ level: 9 }))).toBe(3);
    expect(coreBonusBudget(pilot({ level: 12 }))).toBe(4);
  });
});

describe("withCoreBonus (immutable id-list swap)", () => {
  test("appends on take, no-op if already held", () => {
    expect(withCoreBonus([], "cb_a", true)).toEqual(["cb_a"]);
    expect(withCoreBonus(["cb_a"], "cb_a", true)).toEqual(["cb_a"]);
    expect(withCoreBonus(["cb_a"], "cb_b", true)).toEqual(["cb_a", "cb_b"]);
  });

  test("removes on clear, no-op if absent", () => {
    expect(withCoreBonus(["cb_a", "cb_b"], "cb_a", false)).toEqual(["cb_b"]);
    expect(withCoreBonus(["cb_a"], "cb_z", false)).toEqual(["cb_a"]);
  });

  test("does not mutate the input array", () => {
    const start = ["cb_a"];
    withCoreBonus(start, "cb_b", true);
    expect(start).toEqual(["cb_a"]);
  });
});

describe("meetsCoreBonusPrereq (per-manufacturer cumulative; GMS exempt)", () => {
  const compendium = loadCoreCompendium();

  test("GMS (and unsourced) bonuses are always available, even at 0 ranks", () => {
    const p = pilot({ level: 12 }); // GMS seeded, no Big-Four ranks
    expect(meetsCoreBonusPrereq({ pilot: p, bonus: { source: "GMS" }, compendium, alreadyHeld: 0 })).toBe(true);
    expect(meetsCoreBonusPrereq({ pilot: p, bonus: { source: undefined }, compendium, alreadyHeld: 5 })).toBe(true);
  });

  test("a Big-Four bonus needs 3 manufacturer ranks; 0–2 ranks fail", () => {
    // Nelson is IPS-N. With < 3 IPS-N ranks, the 1st IPS-N bonus is locked.
    const p = pilot({ level: 2, licenses: [seededGmsLicense(), { id: "nelson", rank: 2 }] });
    expect(meetsCoreBonusPrereq({ pilot: p, bonus: { source: "IPS-N" }, compendium, alreadyHeld: 0 })).toBe(false);
  });

  test("3 manufacturer ranks unlock the 1st bonus, but not the 2nd (needs 6)", () => {
    const p = pilot({ level: 3, licenses: [seededGmsLicense(), { id: "nelson", rank: 3 }] });
    expect(meetsCoreBonusPrereq({ pilot: p, bonus: { source: "IPS-N" }, compendium, alreadyHeld: 0 })).toBe(true); // 1st
    expect(meetsCoreBonusPrereq({ pilot: p, bonus: { source: "IPS-N" }, compendium, alreadyHeld: 1 })).toBe(false); // 2nd needs 6
  });

  test("6 manufacturer ranks (cumulative across licenses) unlock a 2nd bonus", () => {
    const p = pilot({
      level: 6,
      licenses: [seededGmsLicense(), { id: "nelson", rank: 3 }, { id: "blackbeard", rank: 3 }],
    });
    expect(meetsCoreBonusPrereq({ pilot: p, bonus: { source: "IPS-N" }, compendium, alreadyHeld: 1 })).toBe(true); // 6 IPS-N ranks
  });
});
