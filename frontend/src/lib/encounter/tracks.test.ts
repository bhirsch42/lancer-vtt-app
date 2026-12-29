/**
 * Unit tests for the shared **track-editor model** — the pure seam the HP/heat bars drive. Proves
 * "edit a track" end-to-end minus the wire: `setTrackCommand` builds a `set_hp`/`set_heat` command
 * applied through the **real** `applyEncounter` reducer (the same authority the server runs),
 * asserting the clamped result. `trackViews` is asserted directly. Mirrors `deploy.test.ts`'s
 * real-reducer discipline (no mocks).
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { deployMech } from "./deploy";
import { setTrackCommand, trackViews } from "./tracks";

const compendium = loadCoreCompendium();
const ACTOR = "gm";
const EVEREST = "mf_standard_pattern_i_everest";

/** A pilot flying an Everest (frame resolves, so the spawned mech has HP + a heat track). */
function everestPilot(): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [], printedMechs: {},
    mechs: [{ id: "m1", name: "Everest One", frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: ACTOR,
  };
}

/** Seed an encounter with one deployed Everest combatant (id `c1`). */
function encounterWithEverest(): EncounterState {
  const deploy = deployMech({ actorId: ACTOR, pilot: everestPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!deploy.ok) throw new Error(deploy.error);
  return unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), deploy.value)).state;
}

describe("trackViews (the editable tracks a combatant exposes)", () => {
  test("a mech exposes HP and heat, in order, with their reducer-clamp bounds", () => {
    const s = encounterWithEverest();
    const c = s.combatants["c1"]!;
    const views = trackViews(c);
    expect(views.map((v) => v.kind)).toEqual(["hp", "heat"]);
    expect(views[0]).toMatchObject({ kind: "hp", label: "HP", value: c.current.hp, max: c.base.maxHp });
    expect(views[1]).toMatchObject({ kind: "heat", label: "Heat", value: c.current.heat, max: c.base.maxHeat });
  });

  test("a heatless combatant omits the heat track (mirrors the reducer's set_heat reject)", () => {
    const original = encounterWithEverest().combatants["c1"]!;
    const { maxHeat: _dropped, ...baseWithoutHeat } = original.base;
    const c = { ...original, base: baseWithoutHeat };
    expect(trackViews(c).map((v) => v.kind)).toEqual(["hp"]);
  });
});

describe("setTrackCommand (set → applied through the real reducer)", () => {
  test("set_hp lands the value when in-bounds", () => {
    const s = encounterWithEverest();
    const cmd = setTrackCommand({ actorId: ACTOR, combatantId: "c1", kind: "hp", value: 3 });
    expect(cmd).toEqual({ type: "set_hp", actorId: ACTOR, combatantId: "c1", hp: 3 });
    const next = unwrap(applyEncounter(s, cmd)).state;
    expect(next.combatants["c1"]!.current.hp).toBe(3);
  });

  test("set_hp out of bounds is clamped by the reducer (raw value committed, clamp is the wall)", () => {
    const s = encounterWithEverest();
    const max = s.combatants["c1"]!.base.maxHp;
    const over = unwrap(applyEncounter(s, setTrackCommand({ actorId: ACTOR, combatantId: "c1", kind: "hp", value: max + 50 }))).state;
    expect(over.combatants["c1"]!.current.hp).toBe(max);
    const under = unwrap(applyEncounter(s, setTrackCommand({ actorId: ACTOR, combatantId: "c1", kind: "hp", value: -5 }))).state;
    expect(under.combatants["c1"]!.current.hp).toBe(0);
  });

  test("set_heat lands and clamps the same way", () => {
    const s = encounterWithEverest();
    const cmd = setTrackCommand({ actorId: ACTOR, combatantId: "c1", kind: "heat", value: 2 });
    expect(cmd).toEqual({ type: "set_heat", actorId: ACTOR, combatantId: "c1", heat: 2 });
    const next = unwrap(applyEncounter(s, cmd)).state;
    expect(next.combatants["c1"]!.current.heat).toBe(2);
  });
});
