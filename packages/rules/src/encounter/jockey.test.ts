/**
 * The Jockey rules-core tests — {@link checkJockeyLegality}/
 * {@link checkJockeyMenuLegality}/{@link checkShakeOffLegality} (the three gameplay-tier walls),
 * and the grounded step builders ({@link jockeyAttachSteps}/{@link jockeyDetachSteps}/
 * {@link distractSteps}), plus their undo round-trips.
 */
import { describe, expect, test } from "bun:test";
import {
  emptyEncounter,
  applyResolved,
  invertSteps,
  hexCell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import {
  JOCKEYING_STATUS,
  JOCKEYED_STATUS,
  RIDING_STATUS,
  RIDDEN_STATUS,
  jockeyPartner,
  jockeyedRiderOf,
  ridePartner,
  checkJockeyLegality,
  checkJockeyMenuLegality,
  checkShakeOffLegality,
  checkRideLegality,
  checkRideDismountLegality,
  jockeyAttachSteps,
  jockeyDetachSteps,
  rideAttachSteps,
  rideDetachSteps,
  rideDismountSteps,
  distractSteps,
} from "./jockey";

/** A hostile ("npc"-side) mech-scale combatant — the RAW "enemy mech" Jockey targets. */
function npcMech(args: { id?: string; pos?: Combatant["pos"]; statuses?: Combatant["statuses"]; hull?: number } = {}): Combatant {
  const { id = "npc1", pos = hexCell(0, 0, 0), statuses = [], hull = 2 } = args;
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 1, evasion: 8, edef: 8, speed: 4, size: 1, hull, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses,
    pos,
  };
}

/** A friendly PC mech — always same-side as a `pilot`-kind PC (`sideOf`'s two-team model). */
function pcMech(args: { id?: string; pos?: Combatant["pos"] } = {}): Combatant {
  const { id = "mech1", pos = hexCell(0, 0, 0) } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 1, evasion: 8, edef: 8, speed: 4, size: 1, hull: 1, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos,
  };
}

function pilot(args: { id?: string; pos?: Combatant["pos"]; statuses?: Combatant["statuses"]; hull?: number } = {}): Combatant {
  const { id = "p1", pos = hexCell(1, 0, -1), statuses = [], hull = 1 } = args;
  return {
    id,
    kind: "pilot",
    name: id,
    base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, hull, maxStructure: undefined, maxStress: undefined, allegiance: "pc" },
    current: { hp: 7, heat: 0, structure: 0, stress: 0 },
    statuses,
    pos,
  };
}

/** A bare arena with the given combatants — no reducer, the gates read state directly. */
function arena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-hex");
  const combatants = Object.fromEntries(cs.map((c) => [c.id, c]));
  return { ...s, combatants, order: cs.map((c) => c.id) };
}

describe("checkJockeyLegality", () => {
  test("rejects an unknown pilot/target", () => {
    expect(checkJockeyLegality(arena(npcMech()), "ghost", "npc1").ok).toBe(false);
    expect(checkJockeyLegality(arena(pilot()), "p1", "ghost").ok).toBe(false);
  });

  test("rejects a non-pilot actor", () => {
    expect(checkJockeyLegality(arena(npcMech(), pcMech({ id: "m2" })), "m2", "npc1").ok).toBe(false);
  });

  test("rejects a target that isn't mech-scale (mech/npc)", () => {
    const other = pilot({ id: "p2", pos: hexCell(0, 0, 0) });
    expect(checkJockeyLegality(arena(pilot(), other), "p1", "p2").ok).toBe(false);
  });

  test("rejects a FRIENDLY `mech`-kind target — always same-side as a pilot (the two-team model)", () => {
    const v = checkJockeyLegality(arena(pilot(), pcMech()), "p1", "mech1");
    expect(v.ok).toBe(false);
  });

  test("accepts an `npc`-kind target — the engine's hostile-mech representation", () => {
    const v = checkJockeyLegality(arena(pilot(), npcMech()), "p1", "npc1");
    expect(v.ok).toBe(true);
  });

  test("rejects a Destroyed target", () => {
    const v = checkJockeyLegality(arena(pilot(), npcMech({ statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] })), "p1", "npc1");
    expect(v.ok).toBe(false);
  });

  test("rejects when the pilot is already Jockeying", () => {
    const v = checkJockeyLegality(
      arena(pilot({ statuses: [{ name: JOCKEYING_STATUS, expiry: { kind: "until_removed" }, partner: "other" }] }), npcMech()),
      "p1",
      "npc1",
    );
    expect(v.ok).toBe(false);
  });

  test("rejects when the target already has a rider", () => {
    const v = checkJockeyLegality(
      arena(pilot(), npcMech({ statuses: [{ name: JOCKEYED_STATUS, expiry: { kind: "until_removed" }, partner: "other" }] })),
      "p1",
      "npc1",
    );
    expect(v.ok).toBe(false);
  });

  test("rejects a non-adjacent target", () => {
    const v = checkJockeyLegality(arena(pilot({ pos: hexCell(5, 0, -5) }), npcMech()), "p1", "npc1");
    expect(v.ok).toBe(false);
  });

  test("accepts an adjacent, hostile, unpaired, non-Destroyed target", () => {
    const v = checkJockeyLegality(arena(pilot(), npcMech()), "p1", "npc1");
    expect(v.ok).toBe(true);
  });
});

describe("jockeyAttachSteps", () => {
  test("pairs Jockeying/Jockeyed (partner-stamped) and moves the rider onto the carrier's cell", () => {
    const s = arena(pilot(), npcMech());
    const steps = jockeyAttachSteps(s, "p1", "npc1");
    expect(steps).toEqual([
      { op: "status_add", target: "p1", status: JOCKEYING_STATUS, expiry: { kind: "until_removed" }, partner: "npc1" },
      { op: "status_add", target: "npc1", status: JOCKEYED_STATUS, expiry: { kind: "until_removed" }, partner: "p1" },
      { op: "move", target: "p1", from: hexCell(1, 0, -1), to: hexCell(0, 0, 0) },
    ]);
  });

  test("applying + inverting round-trips to the original state (undo is free)", () => {
    const s = arena(pilot(), npcMech());
    const steps = jockeyAttachSteps(s, "p1", "npc1");
    const applied = applyResolved(s, steps);
    expect(applied.combatants.p1?.pos).toEqual(hexCell(0, 0, 0));
    expect(jockeyPartner(applied, "p1")).toBe("npc1");
    expect(jockeyedRiderOf(applied, "npc1")).toBe("p1");
    const undone = applyResolved(applied, invertSteps(steps));
    expect(undone.combatants.p1?.pos).toEqual(hexCell(1, 0, -1));
    expect(jockeyPartner(undone, "p1")).toBeUndefined();
    expect(jockeyedRiderOf(undone, "npc1")).toBeUndefined();
  });
});

describe("checkJockeyMenuLegality / checkShakeOffLegality", () => {
  const jockeyed = () =>
    arena(
      pilot({ statuses: [{ name: JOCKEYING_STATUS, expiry: { kind: "until_removed" }, partner: "npc1" }] }),
      npcMech({ statuses: [{ name: JOCKEYED_STATUS, expiry: { kind: "until_removed" }, partner: "p1" }] }),
    );

  test("checkJockeyMenuLegality accepts a rider with a live, non-Destroyed carrier", () => {
    expect(checkJockeyMenuLegality(jockeyed(), "p1").ok).toBe(true);
  });

  test("checkJockeyMenuLegality rejects a rider that isn't Jockeying", () => {
    expect(checkJockeyMenuLegality(arena(pilot(), npcMech()), "p1").ok).toBe(false);
  });

  test("checkJockeyMenuLegality rejects once the carrier is Destroyed", () => {
    const s = jockeyed();
    const withDestroyed = { ...s, combatants: { ...s.combatants, npc1: { ...s.combatants.npc1!, statuses: [...s.combatants.npc1!.statuses, { name: "Destroyed", expiry: { kind: "until_removed" } as const }] } } };
    expect(checkJockeyMenuLegality(withDestroyed, "p1").ok).toBe(false);
  });

  test("checkShakeOffLegality accepts a carrier with a live rider", () => {
    expect(checkShakeOffLegality(jockeyed(), "npc1").ok).toBe(true);
  });

  test("checkShakeOffLegality rejects a carrier that isn't Jockeyed", () => {
    expect(checkShakeOffLegality(arena(pilot(), npcMech()), "npc1").ok).toBe(false);
  });
});

describe("jockeyDetachSteps", () => {
  test("clears Jockeying off the rider and Jockeyed off the carrier", () => {
    const s = arena(
      pilot({ statuses: [{ name: JOCKEYING_STATUS, expiry: { kind: "until_removed" }, partner: "npc1" }] }),
      npcMech({ statuses: [{ name: JOCKEYED_STATUS, expiry: { kind: "until_removed" }, partner: "p1" }] }),
    );
    const steps = jockeyDetachSteps(s, "p1", "npc1");
    expect(steps).toEqual([
      { op: "status_remove", target: "p1", status: JOCKEYING_STATUS, expiry: { kind: "until_removed" }, partner: "npc1" },
      { op: "status_remove", target: "npc1", status: JOCKEYED_STATUS, expiry: { kind: "until_removed" }, partner: "p1" },
    ]);
  });

  test("idempotent — a non-jockeying pair yields no steps", () => {
    const s = arena(pilot(), npcMech());
    expect(jockeyDetachSteps(s, "p1", "npc1")).toEqual([]);
  });

  test("applying + inverting round-trips (undo is free)", () => {
    const s = arena(
      pilot({ statuses: [{ name: JOCKEYING_STATUS, expiry: { kind: "until_removed" }, partner: "npc1" }] }),
      npcMech({ statuses: [{ name: JOCKEYED_STATUS, expiry: { kind: "until_removed" }, partner: "p1" }] }),
    );
    const steps = jockeyDetachSteps(s, "p1", "npc1");
    const applied = applyResolved(s, steps);
    expect(jockeyPartner(applied, "p1")).toBeUndefined();
    const undone = applyResolved(applied, invertSteps(steps));
    expect(jockeyPartner(undone, "p1")).toBe("npc1");
  });
});

describe("checkRideLegality", () => {
  test("rejects an unknown pilot/target", () => {
    expect(checkRideLegality(arena(pcMech()), "ghost", "mech1").ok).toBe(false);
    expect(checkRideLegality(arena(pilot()), "p1", "ghost").ok).toBe(false);
  });

  test("rejects a non-pilot actor", () => {
    expect(checkRideLegality(arena(pcMech(), pcMech({ id: "m2" })), "m2", "mech1").ok).toBe(false);
  });

  test("rejects a target that isn't `kind: mech` — an `npc`-kind hostile carrier is never a willing ally", () => {
    const v = checkRideLegality(arena(pilot(), npcMech()), "p1", "npc1");
    expect(v.ok).toBe(false);
  });

  test("rejects a target that isn't mech-scale at all", () => {
    const other = pilot({ id: "p2", pos: hexCell(0, 0, 0) });
    expect(checkRideLegality(arena(pilot(), other), "p1", "p2").ok).toBe(false);
  });

  test("accepts a friendly `mech`-kind target — always same-side as a pilot (the two-team model), the INVERSE of Jockey's gate", () => {
    const v = checkRideLegality(arena(pilot(), pcMech()), "p1", "mech1");
    expect(v.ok).toBe(true);
  });

  test("rejects a Destroyed target", () => {
    const v = checkRideLegality(arena(pilot(), { ...pcMech(), statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] }), "p1", "mech1");
    expect(v.ok).toBe(false);
  });

  test("rejects when the pilot is already Riding", () => {
    const v = checkRideLegality(
      arena(pilot({ statuses: [{ name: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: "other" }] }), pcMech()),
      "p1",
      "mech1",
    );
    expect(v.ok).toBe(false);
  });

  test("rejects when the pilot is already Jockeying (no stacking across the marker family)", () => {
    const v = checkRideLegality(
      arena(pilot({ statuses: [{ name: JOCKEYING_STATUS, expiry: { kind: "until_removed" }, partner: "other" }] }), pcMech()),
      "p1",
      "mech1",
    );
    expect(v.ok).toBe(false);
  });

  test("rejects when the target already has a rider (Ridden)", () => {
    const v = checkRideLegality(
      arena(pilot(), { ...pcMech(), statuses: [{ name: RIDDEN_STATUS, expiry: { kind: "until_removed" }, partner: "other" }] }),
      "p1",
      "mech1",
    );
    expect(v.ok).toBe(false);
  });

  test("rejects a non-adjacent target", () => {
    const v = checkRideLegality(arena(pilot({ pos: hexCell(5, 0, -5) }), pcMech()), "p1", "mech1");
    expect(v.ok).toBe(false);
  });

  test("accepts an adjacent, same-side, unpaired, non-Destroyed target", () => {
    const v = checkRideLegality(arena(pilot(), pcMech()), "p1", "mech1");
    expect(v.ok).toBe(true);
  });
});

describe("rideAttachSteps", () => {
  test("pairs Riding/Ridden (partner-stamped) and moves the rider onto the carrier's cell", () => {
    const s = arena(pilot(), pcMech());
    const steps = rideAttachSteps(s, "p1", "mech1");
    expect(steps).toEqual([
      { op: "status_add", target: "p1", status: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: "mech1" },
      { op: "status_add", target: "mech1", status: RIDDEN_STATUS, expiry: { kind: "until_removed" }, partner: "p1" },
      { op: "move", target: "p1", from: hexCell(1, 0, -1), to: hexCell(0, 0, 0) },
    ]);
  });

  test("applying + inverting round-trips to the original state (undo is free)", () => {
    const s = arena(pilot(), pcMech());
    const steps = rideAttachSteps(s, "p1", "mech1");
    const applied = applyResolved(s, steps);
    expect(applied.combatants.p1?.pos).toEqual(hexCell(0, 0, 0));
    const undone = applyResolved(applied, invertSteps(steps));
    expect(undone.combatants.p1?.pos).toEqual(hexCell(1, 0, -1));
  });

  test("rideDetachSteps clears the pair — cross-contamination-free w.r.t. Jockey's own markers", () => {
    const s = arena(pilot(), pcMech());
    const attach = rideAttachSteps(s, "p1", "mech1");
    const applied = applyResolved(s, attach);
    const detach = rideDetachSteps(applied, "p1", "mech1");
    expect(detach).toEqual([
      { op: "status_remove", target: "p1", status: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: "mech1" },
      { op: "status_remove", target: "mech1", status: RIDDEN_STATUS, expiry: { kind: "until_removed" }, partner: "p1" },
    ]);
    const cleared = applyResolved(applied, detach);
    expect(cleared.combatants.p1?.statuses.some((st) => st.name === JOCKEYING_STATUS)).toBe(false);
    expect(cleared.combatants.mech1?.statuses.some((st) => st.name === JOCKEYED_STATUS)).toBe(false);
  });
});

/** A co-located `Riding`/`Ridden` pair, sharing `carrierPos` (mirrors an already-attached Ride). */
function riddenArena(args: { carrierPos?: Combatant["pos"]; carrierId?: string; extra?: Combatant[] } = {}): EncounterState {
  const { carrierPos = hexCell(0, 0, 0), carrierId = "mech1", extra = [] } = args;
  const rider = pilot({ pos: carrierPos, statuses: [{ name: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: carrierId }] });
  const carrier = { ...pcMech({ id: carrierId, pos: carrierPos }), statuses: [{ name: RIDDEN_STATUS, expiry: { kind: "until_removed" } as const, partner: "p1" }] };
  return arena(rider, carrier, ...extra);
}

describe("checkRideDismountLegality", () => {
  test("rejects an unknown rider", () => {
    expect(checkRideDismountLegality(arena(pcMech()), "ghost", hexCell(1, 0, -1)).ok).toBe(false);
  });

  test("rejects a non-pilot actor", () => {
    expect(checkRideDismountLegality(arena(pcMech({ id: "m2" })), "m2", hexCell(1, 0, -1)).ok).toBe(false);
  });

  test("rejects a rider that isn't currently Riding", () => {
    expect(checkRideDismountLegality(arena(pilot(), pcMech()), "p1", hexCell(1, 0, -1)).ok).toBe(false);
  });

  test("rejects when the Riding marker's partner doesn't resolve to a live combatant", () => {
    const s = arena(pilot({ statuses: [{ name: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: "ghost" }] }));
    expect(checkRideDismountLegality(s, "p1", hexCell(1, 0, -1)).ok).toBe(false);
  });

  test("rejects when the carrier isn't placed on the map", () => {
    const s = riddenArena();
    const unplaced = { ...s, combatants: { ...s.combatants, mech1: { ...s.combatants.mech1!, pos: null } } };
    expect(checkRideDismountLegality(unplaced, "p1", hexCell(1, 0, -1)).ok).toBe(false);
  });

  test("rejects a non-adjacent target cell", () => {
    expect(checkRideDismountLegality(riddenArena(), "p1", hexCell(5, 0, -5)).ok).toBe(false);
  });

  test("rejects an adjacent but already-occupied target cell — the boxed-in reject (RAW: 'if there are no free spaces, you cannot DISMOUNT')", () => {
    const blocker = pilot({ id: "blocker", pos: hexCell(1, 0, -1) });
    const s = riddenArena({ extra: [blocker] });
    const v = checkRideDismountLegality(s, "p1", hexCell(1, 0, -1));
    expect(v.ok).toBe(false);
  });

  test("accepts an adjacent, free target cell", () => {
    const v = checkRideDismountLegality(riddenArena(), "p1", hexCell(1, 0, -1));
    expect(v.ok).toBe(true);
  });
});

describe("rideDismountSteps", () => {
  test("clears Riding/Ridden THEN moves the rider onto the target cell", () => {
    const s = riddenArena();
    const steps = rideDismountSteps(s, "p1", hexCell(1, 0, -1));
    expect(steps).toEqual([
      { op: "status_remove", target: "p1", status: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: "mech1" },
      { op: "status_remove", target: "mech1", status: RIDDEN_STATUS, expiry: { kind: "until_removed" }, partner: "p1" },
      { op: "move", target: "p1", from: hexCell(0, 0, 0), to: hexCell(1, 0, -1) },
    ]);
  });

  test("idempotent — a non-riding pilot yields no steps", () => {
    expect(rideDismountSteps(arena(pilot(), pcMech()), "p1", hexCell(1, 0, -1))).toEqual([]);
  });

  test("applying + inverting round-trips to the original co-located state (undo is free)", () => {
    const s = riddenArena();
    const steps = rideDismountSteps(s, "p1", hexCell(1, 0, -1));
    const applied = applyResolved(s, steps);
    expect(applied.combatants.p1?.pos).toEqual(hexCell(1, 0, -1));
    expect(ridePartner(applied, "p1")).toBeUndefined();
    expect(applied.combatants.mech1?.statuses.some((st) => st.name === RIDDEN_STATUS)).toBe(false);
    const undone = applyResolved(applied, invertSteps(steps));
    expect(undone.combatants.p1?.pos).toEqual(hexCell(0, 0, 0));
    expect(ridePartner(undone, "p1")).toBe("mech1");
  });
});

describe("distractSteps", () => {
  test("Impaired + Slowed on the carrier, target_next_turn_end expiry, stamped with the live turnOrdinal", () => {
    const s = emptyEncounter("enc", "Arena", "2d-hex");
    expect(distractSteps(s, "npc1")).toEqual([
      { op: "status_add", target: "npc1", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0 },
      { op: "status_add", target: "npc1", status: "Slowed", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0 },
    ]);
  });
});
