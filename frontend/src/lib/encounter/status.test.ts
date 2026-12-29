/**
 * Unit tests for the shared **status model** — the pure seam the status chips + add form drive.
 * `applyStatusCommand`/`removeStatusCommand` build the
 * commands, which we apply through the **real** `applyEncounter` reducer (the same authority the
 * server runs). Mirrors `deploy.test.ts`/`tracks.test.ts`'s real-reducer discipline (no mocks).
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import type { NpcClassBlock } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { deployMech, deployNpc } from "./deploy";
import { applyStatusCommand, removeStatusCommand } from "./status";

const compendium = loadCoreCompendium();
const ACTOR = "gm";
const EVEREST = "mf_standard_pattern_i_everest";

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

function encounterWithEverest(): EncounterState {
  const deploy = deployMech({ actorId: ACTOR, pilot: everestPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!deploy.ok) throw new Error(deploy.error);
  return unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), deploy.value)).state;
}

/** Synthetic NPC class (free/core data ships none) — mirrors `deploy.test.ts`'s `grunt`. */
const GRUNT: NpcClassBlock = {
  id: "npcc_grunt",
  name: "Test Grunt",
  stats: { hp: [6, 10, 14], evasion: [8, 10, 12], edef: 8, armor: 1, speed: 4, size: 1, save: 10 },
};

/** A second combatant ("n1") beside the Everest ("c1") — the third-party `source` candidate. */
function encounterWithEverestAndAnNpc(): EncounterState {
  const s = encounterWithEverest();
  const deploy = deployNpc({ actorId: ACTOR, npcClass: GRUNT, tier: 1, compendium, combatantId: "n1" });
  if (!deploy.ok) throw new Error(deploy.error);
  return unwrap(applyEncounter(s, deploy.value)).state;
}

describe("applyStatusCommand (apply → applied through the real reducer)", () => {
  test("trims the name and applies it; the combatant carries the status", () => {
    const s = encounterWithEverest();
    const built = applyStatusCommand({ actorId: ACTOR, combatantId: "c1", status: "  IMPAIRED  " });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value).toEqual({ type: "apply_status", actorId: ACTOR, combatantId: "c1", status: "IMPAIRED" });
    const next = unwrap(applyEncounter(s, built.value)).state;
    expect(next.combatants["c1"]!.statuses.map((x) => x.name)).toContain("IMPAIRED");
  });

  test("an empty / all-whitespace name is a clean rejection (no command reaches the reducer)", () => {
    expect(applyStatusCommand({ actorId: ACTOR, combatantId: "c1", status: "   " }).ok).toBe(false);
    expect(applyStatusCommand({ actorId: ACTOR, combatantId: "c1", status: "" }).ok).toBe(false);
  });
});

describe("applyStatusCommand — the optional `source` (third-party-reactions Phase 3, the browser affordance)", () => {
  test("no source: the built command carries no `source` field at all, and the applied instance carries none either", () => {
    const s = encounterWithEverestAndAnNpc();
    const built = applyStatusCommand({ actorId: ACTOR, combatantId: "c1", status: "IMPAIRED" });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value).toEqual({ type: "apply_status", actorId: ACTOR, combatantId: "c1", status: "IMPAIRED" });
    expect("source" in built.value).toBe(false);
    const next = unwrap(applyEncounter(s, built.value)).state;
    const applied = next.combatants["c1"]!.statuses.find((x) => x.name === "IMPAIRED");
    expect(applied).toBeDefined();
    expect(applied?.source).toBeUndefined();
  });

  test("a picked source: the built command carries `source`, and — applied through the REAL reducer — the resulting StatusInstance carries it too", () => {
    const s = encounterWithEverestAndAnNpc();
    const built = applyStatusCommand({ actorId: ACTOR, combatantId: "c1", status: "Exemplar's Mark", source: "n1" });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value).toEqual({
      type: "apply_status",
      actorId: ACTOR,
      combatantId: "c1",
      status: "Exemplar's Mark",
      source: "n1",
    });
    const next = unwrap(applyEncounter(s, built.value)).state;
    const applied = next.combatants["c1"]!.statuses.find((x) => x.name === "Exemplar's Mark");
    expect(applied).toBeDefined();
    expect(applied?.source).toBe("n1");
  });
});

describe("applyStatusCommand — the optional `partner` (session-one-combat-readiness Phase 5.1, the browser affordance)", () => {
  test("no partner: the built command carries no `partner` field at all, and the applied instance carries none either", () => {
    const s = encounterWithEverestAndAnNpc();
    const built = applyStatusCommand({ actorId: ACTOR, combatantId: "c1", status: "Bondmate" });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value).toEqual({ type: "apply_status", actorId: ACTOR, combatantId: "c1", status: "Bondmate" });
    expect("partner" in built.value).toBe(false);
    const next = unwrap(applyEncounter(s, built.value)).state;
    const applied = next.combatants["c1"]!.statuses.find((x) => x.name === "Bondmate");
    expect(applied).toBeDefined();
    expect(applied?.partner).toBeUndefined();
  });

  test("a picked partner: the built command carries `partner`, and — applied through the REAL reducer — the resulting StatusInstance carries it too", () => {
    const s = encounterWithEverestAndAnNpc();
    const built = applyStatusCommand({ actorId: ACTOR, combatantId: "c1", status: "Bondmate", partner: "n1" });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value).toEqual({
      type: "apply_status",
      actorId: ACTOR,
      combatantId: "c1",
      status: "Bondmate",
      partner: "n1",
    });
    const next = unwrap(applyEncounter(s, built.value)).state;
    const applied = next.combatants["c1"]!.statuses.find((x) => x.name === "Bondmate");
    expect(applied).toBeDefined();
    expect(applied?.partner).toBe("n1");
  });

  test("source and partner can both be set on the same apply (independent optional fields)", () => {
    const s = encounterWithEverestAndAnNpc();
    const built = applyStatusCommand({ actorId: ACTOR, combatantId: "c1", status: "Bondmate", source: "n1", partner: "n1" });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value).toEqual({
      type: "apply_status",
      actorId: ACTOR,
      combatantId: "c1",
      status: "Bondmate",
      source: "n1",
      partner: "n1",
    });
  });
});

describe("removeStatusCommand (remove → applied through the real reducer)", () => {
  test("removes a status the combatant has", () => {
    const s = encounterWithEverest();
    const applied = unwrap(applyEncounter(s, unwrap(applyStatusCommand({ actorId: ACTOR, combatantId: "c1", status: "JAMMED" })))).state;
    expect(applied.combatants["c1"]!.statuses.map((x) => x.name)).toContain("JAMMED");
    const removed = unwrap(applyEncounter(applied, removeStatusCommand({ actorId: ACTOR, combatantId: "c1", status: "JAMMED" }))).state;
    expect(removed.combatants["c1"]!.statuses.map((x) => x.name)).not.toContain("JAMMED");
  });
});
