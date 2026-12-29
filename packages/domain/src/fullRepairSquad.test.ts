/**
 * `full_repair_squad` — the GM's one-gesture FULL REPAIR of the whole squad (Core p.82): every
 * named pilot's active mech back to pristine and the pilot's carried HP back to full, as ONE
 * command with ONE undo step in its own scope.
 */

import { describe, expect, test } from "bun:test";
import { CommandError, unwrap, type Result } from "@lancer-vtt/shared";
import { emptyRoster } from "./migrate";
import { applyRoster } from "./reducer";
import { RosterHistory, scopeOfRosterCommand, squadRepairScope, squadFullRepairPlan, type RosterCommand, type RosterState } from "./index";
import { loadCoreCompendium } from "@lancer-vtt/compendium";

const GM = "gm";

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

/**
 * Three lancers. ROOK: active mech M1b damaged (its other mech M1a damaged too, and left alone),
 * on-foot HP 3. GHOST: active mech a wreck. WISP: active mech vaporized, HP 1.
 */
function squad(): RosterState {
  return run(emptyRoster(), [
    { type: "create_pilot", actorId: GM, pilotId: "P1", callsign: "ROOK", name: "Ada", owner: "s1" },
    { type: "create_mech", actorId: GM, pilotId: "P1", mechId: "M1a", loadoutId: "L1a", name: "Spare" },
    { type: "create_mech", actorId: GM, pilotId: "P1", mechId: "M1b", loadoutId: "L1b", name: "Main" },
    { type: "set_active_mech", actorId: GM, pilotId: "P1", mechId: "M1b" },
    { type: "apply_printed_mech_state", actorId: GM, pilotId: "P1", mechId: "M1a", hp: 1 },
    { type: "apply_printed_mech_state", actorId: GM, pilotId: "P1", mechId: "M1b", hp: 2, stress: 1, repairsRemaining: 0, limitedUsed: { "0:0": 1 } },
    { type: "set_pilot_hp", actorId: GM, pilotId: "P1", hp: 3 },
    { type: "create_pilot", actorId: GM, pilotId: "P2", callsign: "GHOST", name: "Nyx", owner: "s2" },
    { type: "create_mech", actorId: GM, pilotId: "P2", mechId: "M2", loadoutId: "L2", name: "Two" },
    { type: "apply_printed_mech_state", actorId: GM, pilotId: "P2", mechId: "M2", destroyed: "wreck" },
    { type: "create_pilot", actorId: GM, pilotId: "P3", callsign: "WISP", name: "Kade", owner: "s3" },
    { type: "create_mech", actorId: GM, pilotId: "P3", mechId: "M3", loadoutId: "L3", name: "Three" },
    { type: "apply_printed_mech_state", actorId: GM, pilotId: "P3", mechId: "M3", destroyed: "vaporized" },
    { type: "set_pilot_hp", actorId: GM, pilotId: "P3", hp: 1 },
  ]);
}

const cmd = (pilotIds: string[]): RosterCommand => ({ type: "full_repair_squad", actorId: GM, pilotIds });

describe("full_repair_squad", () => {
  test("repairs every named pilot's ACTIVE mech and on-foot HP, and leaves the rest alone", () => {
    const s = unwrap(applyRoster(squad(), cmd(["P1", "P2", "P3"]))).state;
    expect(s.pilots.P1!.printedMechs.M1b).toBeUndefined();
    expect(s.pilots.P1!.printedMechs.M1a).toEqual({ hp: 1 }); // not the active mech
    expect(s.pilots.P1!.currentHp).toBeUndefined();
    expect(s.pilots.P2!.printedMechs.M2).toBeUndefined(); // a wreck is full-repairable (RAW p.82)
    expect(s.pilots.P3!.printedMechs.M3).toEqual({ destroyed: "vaporized" }); // only a reprint clears it
    expect(s.pilots.P3!.currentHp).toBeUndefined(); // the pilot still rests to full
  });

  test("only touches the pilots it names", () => {
    const s = unwrap(applyRoster(squad(), cmd(["P1"]))).state;
    expect(s.pilots.P2!.printedMechs.M2).toEqual({ destroyed: "wreck" });
    expect(s.pilots.P3!.currentHp).toBe(1);
  });

  test("one inverse restores every pilot exactly", () => {
    const before = squad();
    const r = unwrap(applyRoster(before, cmd(["P1", "P2", "P3"])));
    const undone = unwrap(applyRoster(r.state, r.inverse)).state;
    expect(undone).toEqual(before);
  });

  test("is one undo step in the squad-repair scope", () => {
    expect(scopeOfRosterCommand(cmd(["P1"]))).toBe(squadRepairScope());
    const h = new RosterHistory(squad(), loadCoreCompendium());
    expect(h.applyCommand(cmd(["P1", "P2", "P3"]), GM).ok).toBe(true);
    expect(h.state.pilots.P1!.printedMechs.M1b).toBeUndefined();
    expect(h.undo(GM, squadRepairScope()).ok).toBe(true);
    expect(h.state).toEqual(squad());
  });

  test("the plan names what will change, per pilot", () => {
    expect(squadFullRepairPlan(squad(), ["P1", "P2", "P3"])).toEqual([
      { pilotId: "P1", callsign: "ROOK", mechId: "M1b", mechName: "Main", mech: "repair", pilotHp: true, prototypeReroll: false },
      { pilotId: "P2", callsign: "GHOST", mechId: "M2", mechName: "Two", mech: "repair", pilotHp: false, prototypeReroll: false },
      { pilotId: "P3", callsign: "WISP", mechId: "M3", mechName: "Three", mech: "vaporized", pilotHp: true, prototypeReroll: false },
    ]);
  });

  test("rejects when nothing needs repair", () => {
    const s = unwrap(applyRoster(squad(), cmd(["P1", "P2", "P3"]))).state;
    expect(expectRejected(applyRoster(s, cmd(["P1", "P2", "P3"]))).message).toContain("nothing to repair");
  });

  test("rejects an empty squad and an unknown pilot, with no mutation", () => {
    expect(expectRejected(applyRoster(squad(), cmd([]))).message).toContain("no pilots");
    expectRejected(applyRoster(squad(), cmd(["P1", "NOPE"])));
  });
});
