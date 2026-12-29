import { describe, expect, test } from "bun:test";
import type { MechData, PilotData, RosterState } from "@lancer-vtt/domain";
import { ownedPilots, playerLanding, selectedPilotMechs } from "./ownedPilot";

function mech(id: string, name: string): MechData {
  return { id, name, frameId: null, loadouts: [], activeLoadoutIndex: 0 };
}

function pilot(over: Partial<PilotData> & Pick<PilotData, "id" | "callsign" | "owner">): PilotData {
  return {
    name: "Jane Doe",
    level: 0,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [], printedMechs: {},
    mechs: [],
    ...over,
  };
}

function state(pilots: PilotData[]): RosterState {
  return {
    schemaVersion: 1,
    pilots: Object.fromEntries(pilots.map((p) => [p.id, p])),
  };
}

describe("selectedPilotMechs", () => {
  test("resolves the selected pilot to its nested mechs", () => {
    const s = state([
      pilot({ id: "p_mine", callsign: "ROOK", owner: "alice", mechs: [mech("m1", "Everest"), mech("m2", "Blackbeard")] }),
      pilot({ id: "p_other", callsign: "BISHOP", owner: "bob", mechs: [mech("m9", "Enemy")] }),
    ]);
    expect(selectedPilotMechs(s, "alice", "p_mine").map((m) => m.name)).toEqual(["Everest", "Blackbeard"]);
  });

  test("returns [] when nothing is selected", () => {
    const s = state([pilot({ id: "p_mine", callsign: "ROOK", owner: "alice", mechs: [mech("m1", "Everest")] })]);
    expect(selectedPilotMechs(s, "alice", null)).toEqual([]);
  });

  test("returns [] for a stale selection the slot no longer owns", () => {
    const s = state([pilot({ id: "p_other", callsign: "BISHOP", owner: "bob", mechs: [mech("m9", "Enemy")] })]);
    // a remembered id for a pilot owned by someone else (or since deleted) resolves to none
    expect(selectedPilotMechs(s, "alice", "p_other")).toEqual([]);
  });

  test("returns [] when the selected pilot has no mechs", () => {
    const s = state([pilot({ id: "p_mine", callsign: "ROOK", owner: "alice", mechs: [] })]);
    expect(selectedPilotMechs(s, "alice", "p_mine")).toEqual([]);
  });
});

describe("ownedPilots", () => {
  test("returns every pilot the slot owns, in stable id order", () => {
    const s = state([
      pilot({ id: "p_2", callsign: "ROOK", owner: "alice" }),
      pilot({ id: "p_other", callsign: "BISHOP", owner: "bob" }),
      pilot({ id: "p_1", callsign: "KNIGHT", owner: "alice" }),
    ]);
    expect(ownedPilots(s, "alice").map((p) => p.id)).toEqual(["p_1", "p_2"]);
  });

  test("returns an empty array when the slot owns none", () => {
    const s = state([pilot({ id: "p_other", callsign: "BISHOP", owner: "bob" })]);
    expect(ownedPilots(s, "alice")).toEqual([]);
  });

  test("ignores null-owner (solo/offline) pilots", () => {
    const s = state([pilot({ id: "p_solo", callsign: "PAWN", owner: null })]);
    expect(ownedPilots(s, "alice")).toEqual([]);
  });
});

describe("playerLanding", () => {
  const narrative = { kind: "narrative" } as const;
  const fight = { kind: "encounter", encounterId: "e1" } as const;
  test("a picked pilot lands on the shell", () => {
    expect(playerLanding({ ownedCount: 2, picked: true, deepLink: false, scene: narrative })).toBe("shell");
  });
  test("an unpicked pilot gets the picker, fight or not", () => {
    expect(playerLanding({ ownedCount: 2, picked: false, deepLink: false, scene: narrative })).toBe("picker");
    expect(playerLanding({ ownedCount: 2, picked: false, deepLink: false, scene: fight })).toBe("picker");
  });
  test("a COMPENDIUM/CODEX deep link reaches the shell pilotless", () => {
    expect(playerLanding({ ownedCount: 2, picked: false, deepLink: true, scene: narrative })).toBe("shell-pilotless");
  });
  test("a player who owns no pilot sees a fight on the table (as the retired /combat route admitted them); otherwise the picker", () => {
    expect(playerLanding({ ownedCount: 0, picked: false, deepLink: false, scene: fight })).toBe("shell-pilotless");
    expect(playerLanding({ ownedCount: 0, picked: false, deepLink: false, scene: narrative })).toBe("picker");
  });
});
