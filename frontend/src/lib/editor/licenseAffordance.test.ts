/**
 * License-rank kit affordance proof — the editor mirrors the reducer's rules as
 * affordances and never re-enforces them.
 *
 * Two halves, both pinned to the SAME single-source helpers in `@lancer-vtt/domain`
 * the reducer wall uses:
 *
 *   - **the license-locked equip affordance.** `licenseLock` (what `<FrameSelector>`/
 *     `<WeaponSlotEditor>`/`<SystemEditor>` grey out) is asserted to track
 *     `meetsLicenseRequirement` exactly: a Blackbeard frame/weapon/system is locked at
 *     rank 0, unlocks at the earned rank, and GMS/unlicensed gear is never locked. And the
 *     reducer is shown to be the wall behind it — a locked equip dispatched anyway is
 *     hard-rejected (the slip the host surfaces).
 *   - **the allocation budget.** Driven through the `LocalRosterController` (the kit's
 *     in-memory backing): `set_license_rank` past the per-LL budget, or above
 *     `MAX_LICENSE_RANK`, is rejected; in-budget allocation succeeds and unblocks the gate.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  meetsLicenseRequirement,
  type PilotData,
  type RosterCommand,
} from "@lancer-vtt/domain";
import { LocalRosterController } from "../roster/localRosterController";
import { licenseLock } from "./licenseAffordance";

const compendium = loadCoreCompendium();
const ACTOR = "alice";

// Concrete license-locked core fixtures (verified against the core pack):
const BLACKBEARD_FRAME = "mf_blackbeard"; // IPS-N, license_level 2 → license id "blackbeard"
const CHAIN_AXE = "mw_chain_axe"; // Blackbeard I weapon (Main mount)
const MUSCLE_NETTING = "ms_synthetic_muscle_netting"; // Blackbeard I system
const EVEREST = "mf_standard_pattern_i_everest"; // GMS frame — unlicensed
const ASSAULT_RIFLE = "mw_assault_rifle"; // GMS weapon — unlicensed

const frame = (id: string) => compendium.getById("frame", id)!;
const weapon = (id: string) => compendium.getById("weapon", id)!;
const system = (id: string) => compendium.getById("system", id)!;

/** A pilot at `level` holding `licenses` (ids → rank) — minimal shape the helpers read. */
function pilotAt(level: number, licenses: { id: string; rank: number }[]): PilotData {
  return {
    id: "p1",
    callsign: "ROOK",
    name: "",
    level,
    owner: ACTOR,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [{ id: "gms", rank: 3 }, ...licenses],
    coreBonuses: [],
    mechs: [],
  } as unknown as PilotData;
}

describe("licenseLock — the 3.2 equip affordance mirrors meetsLicenseRequirement", () => {
  test("a Blackbeard frame/weapon/system is locked at rank 0, with the requirement label", () => {
    const p = pilotAt(6, []); // no Blackbeard rank earned

    const fLock = licenseLock(p, frame(BLACKBEARD_FRAME), "frame");
    expect(fLock).not.toBeNull();
    expect(fLock!.label).toBe("Requires Blackbeard II"); // license_level 2

    const wLock = licenseLock(p, weapon(CHAIN_AXE), "weapon");
    expect(wLock!.label).toBe("Requires Blackbeard I"); // license_level 1

    const sLock = licenseLock(p, system(MUSCLE_NETTING), "system");
    expect(sLock!.label).toBe("Requires Blackbeard I");

    // The affordance is exactly the reducer predicate, negated — no drift.
    expect(fLock === null).toBe(meetsLicenseRequirement(p, frame(BLACKBEARD_FRAME), "frame"));
    expect(wLock === null).toBe(meetsLicenseRequirement(p, weapon(CHAIN_AXE), "weapon"));
  });

  test("earning the rank clears the lock (and rank I is not enough for a rank-II frame)", () => {
    const rankI = pilotAt(6, [{ id: "blackbeard", rank: 1 }]);
    // Rank I unlocks the rank-I weapon/system but NOT the rank-II frame.
    expect(licenseLock(rankI, weapon(CHAIN_AXE), "weapon")).toBeNull();
    expect(licenseLock(rankI, system(MUSCLE_NETTING), "system")).toBeNull();
    expect(licenseLock(rankI, frame(BLACKBEARD_FRAME), "frame")).not.toBeNull();

    const rankII = pilotAt(6, [{ id: "blackbeard", rank: 2 }]);
    expect(licenseLock(rankII, frame(BLACKBEARD_FRAME), "frame")).toBeNull();

    // Mirror holds at every rank.
    expect(licenseLock(rankI, frame(BLACKBEARD_FRAME), "frame") === null).toBe(
      meetsLicenseRequirement(rankI, frame(BLACKBEARD_FRAME), "frame"),
    );
  });

  test("GMS / unlicensed gear is never locked (the seeded rank covers it)", () => {
    const p = pilotAt(0, []); // only the seeded free GMS license
    expect(licenseLock(p, frame(EVEREST), "frame")).toBeNull();
    expect(licenseLock(p, weapon(ASSAULT_RIFLE), "weapon")).toBeNull();
  });
});

describe("the reducer is the wall behind the affordance (3.1 + 3.2)", () => {
  /** Seed a level-6 pilot + frameless mech on the kit's in-memory controller. */
  function seed(): LocalRosterController {
    const c = new LocalRosterController(compendium, ACTOR);
    const ok = (cmd: RosterCommand) => expect(c.dispatch(cmd).ok).toBe(true);
    ok({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "", owner: ACTOR });
    ok({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 6 });
    ok({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Mech 1" });
    return c;
  }

  test("equipping a license-locked frame is hard-rejected until the rank is earned", () => {
    const c = seed();
    // No Blackbeard rank → select_frame is rejected (the gate the affordance greys out).
    expect(c.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: BLACKBEARD_FRAME }).ok).toBe(false);
    // Earn Blackbeard II → now allowed.
    expect(c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "blackbeard", rank: 2 }).ok).toBe(true);
    expect(c.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: BLACKBEARD_FRAME }).ok).toBe(true);
  });

  test("set_license_rank over the per-LL budget is rejected; in-budget succeeds", () => {
    const c = seed(); // level 6 → budget 6 non-GMS ranks
    // 6 ranks across two licenses is fine (3 + 3).
    expect(c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "blackbeard", rank: 3 }).ok).toBe(true);
    expect(c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "nelson", rank: 3 }).ok).toBe(true);
    // A 7th rank busts the budget → rejected (the "+" the leaf disables at `atBudget`).
    expect(c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "drake", rank: 1 }).ok).toBe(false);
  });

  test("set_license_rank above MAX_LICENSE_RANK is rejected", () => {
    const c = seed();
    expect(c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "blackbeard", rank: 4 }).ok).toBe(false);
  });
});
