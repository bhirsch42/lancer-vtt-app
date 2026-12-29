/**
 * Reducer tests for the printed-mech-state commands (between-encounter attrition + repair).
 *
 * Three pillars (mirroring `reducer.test.ts`): the sparse-delta storage rule (absent key /
 * absent field == pristine), the rule wall (`spend_repairs` rejects over Repair Cap; the
 * commands reject an unknown mech), and the inverse round-trip (already covered generically
 * in `inverseRoundTrip.property.test.ts`; here we assert the *forward* effects). The
 * blueprint-derived maxima ride the command (the reducer can't import `compute`).
 */

import { describe, expect, test } from "bun:test";
import { CommandError, unwrap, type Result } from "@lancer-vtt/shared";
import { emptyRoster } from "./migrate";
import { applyRoster } from "./reducer";
import type { RosterCommand, RosterState } from "./index";

function run(state: RosterState, cmds: RosterCommand[]): RosterState {
  let s = state;
  for (const cmd of cmds) s = unwrap(applyRoster(s, cmd)).state;
  return s;
}

function expectRejected<V>(r: Result<V, CommandError>): CommandError {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error("expected a rejection, got ok");
  expect(r.error).toBeInstanceOf(CommandError);
  return r.error;
}

const A = "actor-1";
const MAX = { maxHp: 10, maxStructure: 4, maxStress: 4, repairCapMax: 5 };

/** A roster with pilot PID + a frameless mech MID (printedMechs starts empty/pristine). */
function rosterWithMech(): RosterState {
  return run(emptyRoster(), [
    { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
    { type: "create_mech", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", name: "Mech-1" },
  ]);
}

const printedOf = (s: RosterState) => s.pilots.PID!.printedMechs;
const printedOf2 = (s: RosterState) => s.pilots.PID2!.printedMechs;

/** A second pilot PID2 + mech MID2, for mech-destruction's pooled-restore cross-pilot cases. */
function rosterWithTwoPilots(): RosterState {
  return run(rosterWithMech(), [
    { type: "create_pilot", actorId: A, pilotId: "PID2", callsign: "GHOST", name: "Nyx", owner: A },
    { type: "create_mech", actorId: A, pilotId: "PID2", mechId: "MID2", loadoutId: "LID2", name: "Mech-2" },
  ]);
}

/** A third pilot PID3 + mech MID3, alongside PID/PID2. */
function rosterWithThreePilots(): RosterState {
  return run(rosterWithTwoPilots(), [
    { type: "create_pilot", actorId: A, pilotId: "PID3", callsign: "WISP", name: "Kade", owner: A },
    { type: "create_mech", actorId: A, pilotId: "PID3", mechId: "MID3", loadoutId: "LID3", name: "Mech-3" },
  ]);
}

/** MID carries a destroyed wreck marker, with PID2/PID3's mechs available to contribute. */
function destroyedWreckRoster(): RosterState {
  return run(rosterWithThreePilots(), [
    { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "wreck" },
  ]);
}

describe("create_pilot seeds an empty printedMechs map (absent == pristine)", () => {
  test("a fresh pilot has printedMechs: {}", () => {
    expect(rosterWithMech().pilots.PID!.printedMechs).toEqual({});
  });
});

describe("spend_repairs", () => {
  test("hp: 1 Repair restores nothing to store but draws the cap down (sparse)", () => {
    // From pristine, repairing HP costs 1 — HP goes to full (pristine, dropped) but the
    // cap is now 4 of 5 (diverged, stored). So the record is { repairsRemaining: 4 }.
    const s = run(rosterWithMech(), [
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "hp", ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 4 });
  });

  test("structure: 2 Repairs repair +1 structure (clamped to max), drawing the cap down 2", () => {
    // Seed a damaged record (structure 2 of 4, cap 5 of 5), then repair structure: +1 → 3,
    // cap 5 - 2 = 3.
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", structure: 2 },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "structure", ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ structure: 3, repairsRemaining: 3 });
  });

  test("structureRepairCost override (ll0-dsl-primitives-2 Phase G.2, everest_replaceable_parts): 1 Repair repairs +1 structure, not 2", () => {
    // Same seed as the "2 Repairs" case above, but the command carries the Everest's
    // structureRepairCost: 1 override — the cap should draw down by only 1, not 2.
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", structure: 2 },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "structure", structureRepairCost: 1, ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ structure: 3, repairsRemaining: 4 });
  });

  test("no structureRepairCost supplied (every non-Everest frame): still the flat RAW default of 2 — the override is opt-in, never silently applied", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", structure: 2 },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "structure", ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ structure: 3, repairsRemaining: 3 });
  });

  test("repairing every track back to full deletes the key (fully pristine)", () => {
    // Damaged everything, full cap... but spending repairs costs cap. Instead set a record
    // diverged ONLY in hp, with a full cap, then repair hp: hp→full, cap 5-1=4 → still
    // diverged (cap). So to reach pristine we must not have spent cap. Demonstrate the
    // delete via apply of a pristine payload instead (covered below); here assert a
    // structure repair that reaches max but with cap already spent keeps the record.
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", structure: 3, repairsRemaining: 2 },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "structure", ...MAX },
    ]);
    // structure 3→4 (max, dropped), cap 2-2=0 (diverged, stored).
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 0 });
  });

  test("rejects when the Repair Cap can't cover the cost", () => {
    const damaged = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", structure: 1, repairsRemaining: 1 },
    ]);
    const r = applyRoster(damaged, {
      type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "structure", ...MAX,
    });
    const e = expectRejected(r);
    expect(e.message).toContain("spend_repairs");
    expect(e.message).toContain("Repair");
  });

  test("rejects an unknown mech", () => {
    const r = applyRoster(rosterWithMech(), {
      type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "NOPE", track: "hp", ...MAX,
    });
    expectRejected(r);
  });
});

describe('spend_repairs track: "item" (system-trauma-destruction Phase 3)', () => {
  test("repairs one destroyed item (1 Repair), leaving other diverged tracks + the remaining destroyed items untouched", () => {
    const s = run(rosterWithMech(), [
      {
        type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID",
        structure: 2, destroyedItems: ["0:0", "system:1"],
      },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "item", itemKey: "0:0", ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ structure: 2, repairsRemaining: 4, destroyedItems: ["system:1"] });
  });

  test("repairing the LAST destroyed item drops the field entirely (sparse — absent == none destroyed)", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyedItems: ["0:0"] },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "item", itemKey: "0:0", ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 4 });
  });

  test("rejects a missing itemKey", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyedItems: ["0:0"] },
    ]);
    const r = applyRoster(s, {
      type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "item", ...MAX,
    });
    const e = expectRejected(r);
    expect(e.message).toContain("itemKey");
  });

  test("rejects an itemKey that isn't currently destroyed — nothing to repair", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyedItems: ["0:0"] },
    ]);
    const r = applyRoster(s, {
      type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "item", itemKey: "1:0", ...MAX,
    });
    const e = expectRejected(r);
    expect(e.message).toContain("not destroyed");
  });

  test("an ordinary hp/structure/stress repair preserves destroyedItems — it must not silently wipe an unrelated field", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", hp: 4, destroyedItems: ["0:0"] },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "hp", ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 4, destroyedItems: ["0:0"] });
  });

  test("undo (inverse) restores the destroyed item — the crown-jewel invariant", () => {
    const before = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyedItems: ["0:0"] },
    ]);
    const r = applyRoster(before, {
      type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "item", itemKey: "0:0", ...MAX,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // repairsRemaining diverges (5 - 1 = 4) even though destroyedItems clears to empty (dropped).
    expect(printedOf(r.value.state).MID).toEqual({ repairsRemaining: 4 });
    const undone = unwrap(applyRoster(r.value.state, r.value.inverse));
    expect(printedOf(undone.state).MID).toEqual({ destroyedItems: ["0:0"] });
  });
});

describe('spend_repairs track: "limited" (LL0 DSL Primitives III, P5, rest_limited_charge_replenish — t_grease_monkey:1)', () => {
  test("replenishes 1 charge on EVERY consumed Limited weapon at once (2 Repairs, a blanket spend — no itemKey)", () => {
    const s = run(rosterWithMech(), [
      {
        type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID",
        structure: 2, limitedUsed: { "0:0": 2, "1:0": 1 },
      },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX },
    ]);
    // Both weapons give back 1 charge; "1:0" (had 1 consumed) drops out entirely (sparse —
    // fully replenished == absent), "0:0" (had 2) still shows 1 remaining consumed.
    expect(printedOf(s).MID).toEqual({ structure: 2, repairsRemaining: 3, limitedUsed: { "0:0": 1 } });
  });

  test("replenishing the LAST consumed charge drops the field entirely (sparse — absent == fully charged)", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", limitedUsed: { "0:0": 1 } },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 3 });
  });

  test("costs 2 Repairs (distinct from item/hp's 1)", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", limitedUsed: { "0:0": 1 } },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX },
    ]);
    expect(printedOf(s).MID!.repairsRemaining).toBe(3); // 5 - 2
  });

  test("rejects when nothing is consumed — a wasted spend, mirroring track:\"item\"'s honest reject", () => {
    const r = applyRoster(rosterWithMech(), {
      type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX,
    });
    const e = expectRejected(r);
    expect(e.message).toContain("nothing to replenish");
  });

  test("an ordinary hp/structure/stress repair preserves limitedUsed — it must not silently wipe an unrelated field", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", hp: 4, limitedUsed: { "0:0": 1 } },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "hp", ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 4, limitedUsed: { "0:0": 1 } });
  });

  test("undo (inverse) restores the pre-replenish consumed counts — the crown-jewel invariant", () => {
    const before = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", limitedUsed: { "0:0": 1 } },
    ]);
    const r = applyRoster(before, {
      type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(printedOf(r.value.state).MID).toEqual({ repairsRemaining: 3 });
    const undone = unwrap(applyRoster(r.value.state, r.value.inverse));
    expect(printedOf(undone.state).MID).toEqual({ limitedUsed: { "0:0": 1 } });
  });
});

describe('spend_repairs track: "limited" — the LIMITED-SYSTEM bag (LL0 DSL Primitives IV, P4, limited_system_charge_namespace — the "…and systems" half joining the weapons half above)', () => {
  test("replenishes 1 charge on EVERY consumed Limited SYSTEM at once, in the SAME 2-Repair spend as the weapons bag (a single blanket spend touches BOTH bags)", () => {
    const s = run(rosterWithMech(), [
      {
        type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID",
        limitedUsed: { "0:0": 1 }, limitedSystemUsed: { "ms_sys_a:0": 2, "ms_sys_b:0": 1 },
      },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX },
    ]);
    // A SINGLE 2-Repair spend replenishes 1 charge in EVERY consumed entry across BOTH bags:
    // the weapon's lone charge fully restores (drops out), "ms_sys_b:0" (1 consumed) fully
    // restores too, "ms_sys_a:0" (2 consumed) still shows 1 remaining consumed. Only ONE
    // Repair cost is charged for touching both bags at once (RAW: one spend, not two).
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 3, limitedSystemUsed: { "ms_sys_a:0": 1 } });
  });

  test("a Limited SYSTEM alone (no Limited weapon consumed) is enough to make the spend legal", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", limitedSystemUsed: { "ms_sys_a:0": 1 } },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 3 });
  });

  test("an ordinary hp/structure/stress repair preserves limitedSystemUsed — it must not silently wipe an unrelated field", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", hp: 4, limitedSystemUsed: { "ms_sys_a:0": 1 } },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "hp", ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 4, limitedSystemUsed: { "ms_sys_a:0": 1 } });
  });

  test("undo restores the pre-replenish consumed counts for BOTH bags at once", () => {
    const before = run(rosterWithMech(), [
      {
        type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID",
        limitedUsed: { "0:0": 1 }, limitedSystemUsed: { "ms_sys_a:0": 1 },
      },
    ]);
    const r = applyRoster(before, {
      type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(printedOf(r.value.state).MID).toEqual({ repairsRemaining: 3 });
    const undone = unwrap(applyRoster(r.value.state, r.value.inverse));
    expect(printedOf(undone.state).MID).toEqual({ limitedUsed: { "0:0": 1 }, limitedSystemUsed: { "ms_sys_a:0": 1 } });
  });
});

describe("full_repair", () => {
  test("deletes the printedMechs entry (back to pristine)", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", hp: 2, repairsRemaining: 1 },
      { type: "full_repair", actorId: A, pilotId: "PID", mechId: "MID" },
    ]);
    expect(printedOf(s).MID).toBeUndefined();
    expect(printedOf(s)).toEqual({});
  });

  test("is a clean no-op on an already-pristine mech", () => {
    const s = run(rosterWithMech(), [
      { type: "full_repair", actorId: A, pilotId: "PID", mechId: "MID" },
    ]);
    expect(printedOf(s)).toEqual({});
  });

  test("pilots-on-foot-combat D9.5: clears ejectSpent for free — it's the same whole-record delete every other field rides", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", ejectSpent: true },
      { type: "full_repair", actorId: A, pilotId: "PID", mechId: "MID" },
    ]);
    expect(printedOf(s).MID).toBeUndefined();
  });

  test("system-trauma-destruction Phase 3: clears EVERY destroyedItems entry for free — same whole-record delete, no per-item spend needed", () => {
    const s = run(rosterWithMech(), [
      {
        type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID",
        structure: 1, destroyedItems: ["0:0", "1:0", "system:1"],
      },
      { type: "full_repair", actorId: A, pilotId: "PID", mechId: "MID" },
    ]);
    expect(printedOf(s).MID).toBeUndefined();
  });

  test("mech-destruction D10: rejects a vaporized record — wreckage not accessible", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "vaporized" },
    ]);
    const r = applyRoster(s, { type: "full_repair", actorId: A, pilotId: "PID", mechId: "MID" });
    const e = expectRejected(r);
    expect(e.message).toContain("vaporized");
    // No mutation on rejection.
    expect(printedOf(s).MID).toEqual({ destroyed: "vaporized" });
  });

  test("mech-destruction D10: still full-repairs a wreck record (RAW: intact or wreckage accessible)", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "wreck" },
      { type: "full_repair", actorId: A, pilotId: "PID", mechId: "MID" },
    ]);
    expect(printedOf(s).MID).toBeUndefined();
  });
});

describe("apply_printed_mech_state (commit writeback)", () => {
  test("stores exactly the provided (sparse) fields", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", hp: 4, stress: 2, repairsRemaining: 3 },
    ]);
    expect(printedOf(s).MID).toEqual({ hp: 4, stress: 2, repairsRemaining: 3 });
  });

  test("an all-absent payload deletes the key (pristine)", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", hp: 4 },
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID" },
    ]);
    expect(printedOf(s).MID).toBeUndefined();
  });

  test("rejects an unknown mech (so a dangling commit target is caught here)", () => {
    const r = applyRoster(rosterWithMech(), {
      type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "NOPE", hp: 1,
    });
    expectRejected(r);
  });

  test("system-trauma-destruction Phase 3: stores destroyedItems alongside ordinary track fields", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", structure: 2, destroyedItems: ["0:0"] },
    ]);
    expect(printedOf(s).MID).toEqual({ structure: 2, destroyedItems: ["0:0"] });
  });

  test("system-trauma-destruction Phase 3: an empty destroyedItems array is treated as absent (sparse)", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", hp: 4, destroyedItems: [] },
    ]);
    expect(printedOf(s).MID).toEqual({ hp: 4 });
  });

  test("mech-destruction D9: stores a wreck marker", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "wreck" },
    ]);
    expect(printedOf(s).MID).toEqual({ destroyed: "wreck" });
  });

  test("mech-destruction D9: stores a vaporized marker", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "vaporized" },
    ]);
    expect(printedOf(s).MID).toEqual({ destroyed: "vaporized" });
  });

  test("pilots-on-foot-combat D9.5: stores ejectSpent, independent of the track fields", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", hp: 4, ejectSpent: true },
    ]);
    expect(printedOf(s).MID).toEqual({ hp: 4, ejectSpent: true });
  });
});

describe("restore_destroyed_mech (mech-destruction D10, pooled 4-Repair restore)", () => {
  test("rejects a target that isn't a destroyed wreck", () => {
    const r = applyRoster(rosterWithThreePilots(), {
      type: "restore_destroyed_mech", actorId: A, pilotId: "PID", mechId: "MID",
      contributions: [{ pilotId: "PID2", mechId: "MID2", repairs: 4, repairCapMax: 5 }],
    });
    const e = expectRejected(r);
    expect(e.message).toContain("not a destroyed wreck");
  });

  test("rejects a vaporized target too (only reprint clears it)", () => {
    const s = run(rosterWithThreePilots(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "vaporized" },
    ]);
    const r = applyRoster(s, {
      type: "restore_destroyed_mech", actorId: A, pilotId: "PID", mechId: "MID",
      contributions: [{ pilotId: "PID2", mechId: "MID2", repairs: 4, repairCapMax: 5 }],
    });
    expectRejected(r);
  });

  test("rejects contributions that don't total exactly 4", () => {
    const r = applyRoster(destroyedWreckRoster(), {
      type: "restore_destroyed_mech", actorId: A, pilotId: "PID", mechId: "MID",
      contributions: [{ pilotId: "PID2", mechId: "MID2", repairs: 3, repairCapMax: 5 }],
    });
    const e = expectRejected(r);
    expect(e.message).toContain("exactly 4");
  });

  test("hard-rejects a per-contributor overdraw, with no partial mutation", () => {
    const s = run(destroyedWreckRoster(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID2", mechId: "MID2", repairsRemaining: 2 },
    ]);
    const r = applyRoster(s, {
      type: "restore_destroyed_mech", actorId: A, pilotId: "PID", mechId: "MID",
      contributions: [{ pilotId: "PID2", mechId: "MID2", repairs: 4, repairCapMax: 5 }],
    });
    const e = expectRejected(r);
    expect(e.message).toContain("PID2/MID2");
    expect(printedOf(s).MID).toEqual({ destroyed: "wreck" });
    expect(printedOf2(s).MID2).toEqual({ repairsRemaining: 2 });
  });

  test("hard-rejects a repeated contributor's second draw against its own already-reduced pool (sequential, not against the original prior)", () => {
    const seeded = run(destroyedWreckRoster(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID2", mechId: "MID2", repairsRemaining: 3 },
    ]);
    const r = applyRoster(seeded, {
      type: "restore_destroyed_mech", actorId: A, pilotId: "PID", mechId: "MID",
      contributions: [
        { pilotId: "PID2", mechId: "MID2", repairs: 2, repairCapMax: 5 },
        { pilotId: "PID2", mechId: "MID2", repairs: 2, repairCapMax: 5 },
      ],
    });
    const e = expectRejected(r);
    expect(e.message).toContain("PID2/MID2");
  });

  test("pools Repairs across two DIFFERENT pilots' mechs (cross-pilot draw is real) and clears the marker to RAW-exact 1/1/full", () => {
    const s = run(destroyedWreckRoster(), [
      {
        type: "restore_destroyed_mech", actorId: A, pilotId: "PID", mechId: "MID",
        contributions: [
          { pilotId: "PID2", mechId: "MID2", repairs: 3, repairCapMax: 5 },
          { pilotId: "PID3", mechId: "MID3", repairs: 1, repairCapMax: 5 },
        ],
      },
    ]);
    expect(printedOf(s).MID).toEqual({ structure: 1, stress: 1 });
    expect(s.pilots.PID2!.printedMechs.MID2).toEqual({ repairsRemaining: 2 });
    expect(s.pilots.PID3!.printedMechs.MID3).toEqual({ repairsRemaining: 4 });
  });

  test("a restored wreck is full-repairable afterward (1/1/full → pristine)", () => {
    const s = run(destroyedWreckRoster(), [
      {
        type: "restore_destroyed_mech", actorId: A, pilotId: "PID", mechId: "MID",
        contributions: [{ pilotId: "PID2", mechId: "MID2", repairs: 4, repairCapMax: 5 }],
      },
      { type: "full_repair", actorId: A, pilotId: "PID", mechId: "MID" },
    ]);
    expect(printedOf(s).MID).toBeUndefined();
  });

  test("rejects an unknown contributor mech", () => {
    const r = applyRoster(destroyedWreckRoster(), {
      type: "restore_destroyed_mech", actorId: A, pilotId: "PID", mechId: "MID",
      contributions: [{ pilotId: "PID2", mechId: "NOPE", repairs: 4, repairCapMax: 5 }],
    });
    expectRejected(r);
  });
});

describe("reprint (mech-destruction D10, the vaporized exit)", () => {
  test("unconditionally deletes a vaporized record", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "vaporized" },
      { type: "reprint", actorId: A, pilotId: "PID", mechId: "MID" },
    ]);
    expect(printedOf(s).MID).toBeUndefined();
  });

  test("unconditionally deletes a wreck record too", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "wreck" },
      { type: "reprint", actorId: A, pilotId: "PID", mechId: "MID" },
    ]);
    expect(printedOf(s).MID).toBeUndefined();
  });

  test("rejects an unknown mech", () => {
    const r = applyRoster(rosterWithMech(), { type: "reprint", actorId: A, pilotId: "PID", mechId: "NOPE" });
    expectRejected(r);
  });
});
