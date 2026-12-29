/**
 * Talent-locked equip affordance proof — the editor mirrors the reducer's talent gate as
 * an affordance and never re-enforces it. Mirrors `licenseAffordance.test.ts`'s fixture
 * pattern exactly.
 *
 * `talentLock` (what `<SystemEditor>`/`<WeaponSlotEditor>` grey out via `entryFor`)
 * is asserted to track `meetsTalentRequirement` exactly: a talent-gated item (Ammo
 * Case I, Servant-Class NHP) is locked for a talent-less pilot with the requirement
 * label naming the talent's real display name (resolved off the compendium, not the
 * raw `talent_id`), and unlocks once the pilot holds the required talent rank. A
 * non-talent-gated item (GMS assault rifle) is never locked.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { meetsTalentRequirement, type PilotData } from "@lancer-vtt/domain";
import { frameIntegratedLock, integratedLock, talentLock } from "./talentAffordance";

const compendium = loadCoreCompendium();
const ACTOR = "alice";

// Concrete talent-gated core fixtures (verified against the core pack):
const AMMO_CASE_1 = "ms_walking_armory_1"; // Walking Armory r1 system, GMS SP-0
const SERVANT_NHP = "ms_technophile_1"; // Technophile r1 system, GMS SP-0
const ASSAULT_RIFLE = "mw_assault_rifle"; // GMS weapon — not talent-gated
const PROTOTYPE_1 = "mw_prototype_1"; // Engineer r1 INTEGRATED weapon (D3)

const system = (id: string) => compendium.getById("system", id)!;
const weapon = (id: string) => compendium.getById("weapon", id)!;

/** A pilot holding the given talent ranks (id → highest rank) — minimal shape the helpers read. */
function pilotWith(talents: Record<string, number>): PilotData {
  return {
    id: "p1",
    callsign: "ROOK",
    name: "",
    level: 0,
    owner: ACTOR,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents,
    licenses: [{ id: "gms", rank: 3 }],
    coreBonuses: [],
    mechs: [],
  } as unknown as PilotData;
}

describe("talentLock — the Phase-2 equip affordance mirrors meetsTalentRequirement", () => {
  test("a talent-gated item is locked for a talent-less pilot, naming the talent's real display name", () => {
    const p = pilotWith({}); // no talents at all

    const armoryLock = talentLock(p, system(AMMO_CASE_1), compendium);
    expect(armoryLock).not.toBeNull();
    expect(armoryLock!.label).toBe("Requires Walking Armory I");

    const nhpLock = talentLock(p, system(SERVANT_NHP), compendium);
    expect(nhpLock).not.toBeNull();
    expect(nhpLock!.label).toBe("Requires Technophile I");

    // The affordance is exactly the reducer predicate, negated — no drift.
    expect(armoryLock === null).toBe(meetsTalentRequirement(p, system(AMMO_CASE_1)));
    expect(nhpLock === null).toBe(meetsTalentRequirement(p, system(SERVANT_NHP)));
  });

  test("holding the required talent rank clears the lock", () => {
    const p = pilotWith({ t_walking_armory: 1, t_technophile: 1 });
    expect(talentLock(p, system(AMMO_CASE_1), compendium)).toBeNull();
    expect(talentLock(p, system(SERVANT_NHP), compendium)).toBeNull();
  });

  test("a rank below the requirement stays locked; an unrelated talent doesn't satisfy it", () => {
    const p = pilotWith({ t_technophile: 2 }); // wrong talent for Walking Armory
    expect(talentLock(p, system(AMMO_CASE_1), compendium)).not.toBeNull();
  });

  test("a non-talent-gated item (GMS gear) is never locked", () => {
    const p = pilotWith({});
    expect(talentLock(p, weapon(ASSAULT_RIFLE), compendium)).toBeNull();
  });
});

describe("integratedLock — the D3 affordance mirrors isIntegratedTalentItem, pilot-independently", () => {
  test("a talent-integrated weapon is locked for a talentless pilot", () => {
    const p = pilotWith({});
    const lock = integratedLock(weapon(PROTOTYPE_1), compendium);
    expect(lock).not.toBeNull();
    expect(lock!.label).toContain("Engineer");
  });

  test("a talent-integrated weapon STAYS locked even once the pilot holds the granting rank (never manually equippable, D3)", () => {
    const p = pilotWith({ t_engineer: 1 });
    void p; // integratedLock takes no pilot at all — this test proves the pilot's rank is irrelevant
    const lock = integratedLock(weapon(PROTOTYPE_1), compendium);
    expect(lock).not.toBeNull();
  });

  test("special_equipment (the Technophile NHP) is NOT integrated-locked — G4 carve-out", () => {
    expect(integratedLock(system(SERVANT_NHP), compendium)).toBeNull();
  });

  test("a non-talent-gated item (GMS gear) is never integrated-locked", () => {
    expect(integratedLock(weapon(ASSAULT_RIFLE), compendium)).toBeNull();
  });
});

// ── frameIntegratedLock — the FRAME-side twin ────────────────────────────────
//
// The gap this closes: ZF4 SOLIDCORE carries no `source`, no `license` and no `talent_id`, so
// `licenseLock`, `talentLock` and `integratedLock` all returned `null` for it and the EQUIP · MAIN
// picker offered it as a freely addable Main weapon on a GMS Everest.

const ZF4_SOLIDCORE = "mw_sherman_integrated"; // hard-mounted by mf_sherman's core system
const APOCALYPSE_RAIL = "mw_barbarossa_integrated"; // hard-mounted by mf_barbarossa

describe("frameIntegratedLock — mirrors isFrameIntegratedItem, pilot- and chassis-independently", () => {
  test("ZF4 SOLIDCORE is locked, and the label names the frame that hard-mounts it", () => {
    const lock = frameIntegratedLock(ZF4_SOLIDCORE, compendium);
    expect(lock).not.toBeNull();
    expect(lock!.label).toContain("Sherman");
    expect(lock!.label).toContain("not manually equippable");
  });

  test("the Apocalypse Rail is locked to the Barbarossa", () => {
    expect(frameIntegratedLock(APOCALYPSE_RAIL, compendium)?.label).toContain("Barbarossa");
  });

  test("an open-market weapon is never frame-integrated-locked", () => {
    expect(frameIntegratedLock(ASSAULT_RIFLE, compendium)).toBeNull();
  });

  test("talent-integrated gear is NOT caught here — that's integratedLock's job", () => {
    expect(frameIntegratedLock(PROTOTYPE_1, compendium)).toBeNull();
    expect(frameIntegratedLock(AMMO_CASE_1, compendium)).toBeNull();
  });

  test("EVERY frame-integrated weapon in the core pack is locked — none can slip into the picker", () => {
    // Every weapon with neither a manufacturer `source` nor a `talent_id` is, by elimination, a
    // frame hard-mount — nothing else in the data has no provenance at all.
    const unsourced = compendium
      .list("weapon")
      .filter((w) => !(w as { source?: string }).source && !(w as { talent_id?: string }).talent_id);
    expect(unsourced.length).toBeGreaterThan(0); // non-vacuous: the candidate set isn't empty
    const leaked = unsourced.filter((w) => frameIntegratedLock(w.id, compendium) === null);
    expect(leaked.map((w) => w.id)).toEqual([]);
  });
});
