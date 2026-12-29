/**
 * Unit tests for the shared **base-edit model** — the pure cross-domain seam the GM "equip a weapon
 * mid-fight" panel drives. `buildBaseEditCommands` runs the
 * **real** `freezeWeaponProfile` and returns the encounter `edit_combatant_base` (always) plus the
 * roster `equip_weapon` (when persisting); we apply each through its **real** reducer — `applyEncounter`
 * for the edit, `applyRoster` for the equip — proving the two-room pair end-to-end minus the wire.
 * Mirrors `deploy.test.ts`'s real-reducer discipline (no mocks).
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  applyRoster,
  emptyEncounter,
  emptyRoster,
  type EncounterState,
  type PilotData,
  type RosterCommand,
  type RosterState,
} from "@lancer-vtt/domain";
import { type ApplyCtx, unwrap } from "@lancer-vtt/shared";
import { deployMech } from "./deploy";
import { buildBaseEditCommands, weaponOptions, writeBackTargets } from "./baseEdit";

const compendium = loadCoreCompendium();
const ctx: ApplyCtx = { compendium };
const ACTOR = "gm";
const EVEREST = "mf_standard_pattern_i_everest";
const W_MAIN = "mw_assault_rifle";

/** A framed roster: pilot PID flying an Everest (mounts materialized, empty slots). */
function framedRoster(): RosterState {
  const cmds: RosterCommand[] = [
    { type: "create_pilot", actorId: ACTOR, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: ACTOR },
    { type: "create_mech", actorId: ACTOR, pilotId: "PID", mechId: "MID", loadoutId: "LID", name: "Mech-1" },
    { type: "select_frame", actorId: ACTOR, pilotId: "PID", mechId: "MID", frameId: EVEREST },
  ];
  let s = emptyRoster();
  for (const cmd of cmds) s = unwrap(applyRoster(s, cmd, ctx)).state;
  return s;
}

/** Seed an encounter with one deployed Everest combatant (id `c1`). */
function encounterWithEverest(): EncounterState {
  const pilot: PilotData = {
    id: "p1", callsign: "RAVEN", name: "Test Pilot", level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 }, skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {},
    mechs: [{ id: "m1", name: "Everest One", frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: ACTOR,
  };
  const deploy = deployMech({ actorId: ACTOR, pilot, mechIdx: 0, compendium, combatantId: "c1" });
  if (!deploy.ok) throw new Error(deploy.error);
  return unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), deploy.value)).state;
}

describe("weaponOptions (the compendium weapon picker)", () => {
  test("lists the core weapons, sorted by name, with the assault rifle present", () => {
    const opts = weaponOptions(compendium);
    expect(opts.length).toBeGreaterThan(0);
    expect(opts.some((w) => w.id === W_MAIN)).toBe(true);
    const names = opts.map((w) => w.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });
});

describe("writeBackTargets (roster mechs with a free weapon slot)", () => {
  test("a framed mech with empty mounts yields a target resolved to its first empty slot", () => {
    const pilots = Object.values(framedRoster().pilots);
    const targets = writeBackTargets(pilots);
    expect(targets.length).toBeGreaterThan(0);
    expect(targets[0]).toMatchObject({ pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0 });
  });

  test("a frameless mech (no materialized mounts) yields no target", () => {
    const pilots: PilotData[] = [{
      id: "p9", callsign: "X", name: "Y", level: 1, mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {},
      mechs: [{ id: "m9", name: "Skeleton", frameId: null, activeLoadoutIndex: 0, loadouts: [{ id: "l9", name: "D", mounts: [] }] }],
      owner: ACTOR,
    }];
    expect(writeBackTargets(pilots)).toEqual([]);
  });
});

describe("buildBaseEditCommands (combat-only edit, applied through the real reducer)", () => {
  test("appends the frozen weapon to the live base; the edit applies and the combatant gains a weapon", () => {
    const s = encounterWithEverest();
    const before = (s.combatants["c1"]!.base.weapons ?? []).length;
    const built = buildBaseEditCommands({ actorId: ACTOR, combatant: s.combatants["c1"]!, compendium, weaponId: W_MAIN });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value.edit.type).toBe("edit_combatant_base");
    expect(built.value.equip).toBeNull(); // combat-only — no write-back
    const next = unwrap(applyEncounter(s, built.value.edit)).state;
    expect((next.combatants["c1"]!.base.weapons ?? []).length).toBe(before + 1);
    expect((next.combatants["c1"]!.base.weapons ?? []).some((w) => w.id === W_MAIN)).toBe(true);
  });

  test("a weapon id absent from the compendium is a clean rejection (no command)", () => {
    const s = encounterWithEverest();
    const built = buildBaseEditCommands({ actorId: ACTOR, combatant: s.combatants["c1"]!, compendium, weaponId: "mw_does_not_exist" });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.error).toMatch(/not found/i);
  });
});

describe("buildBaseEditCommands (persist-to-base — the cross-domain pair through both reducers)", () => {
  test("with a write-back target it also builds equip_weapon; both apply through their reducers", () => {
    const encounter = encounterWithEverest();
    const roster = framedRoster();
    const target = writeBackTargets(Object.values(roster.pilots))[0]!;
    const built = buildBaseEditCommands({ actorId: ACTOR, combatant: encounter.combatants["c1"]!, compendium, weaponId: W_MAIN, writeBack: target });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    // The encounter half applies.
    const nextEnc = unwrap(applyEncounter(encounter, built.value.edit)).state;
    expect((nextEnc.combatants["c1"]!.base.weapons ?? []).some((w) => w.id === W_MAIN)).toBe(true);
    // The roster half applies — the weapon lands in the source mech's slot.
    expect(built.value.equip).not.toBeNull();
    const nextRoster = unwrap(applyRoster(roster, built.value.equip!, ctx)).state;
    expect(nextRoster.pilots["PID"]!.mechs[0]!.loadouts[0]!.mounts[0]!.slots[0]!.weaponId).toBe(W_MAIN);
  });
});
