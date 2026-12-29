/**
 * The Engineer's re-roll at a Full Repair (`ll1-readiness` 3.4; Core p.98: "each time you perform a
 * Full Repair, reroll 1d6+2 to determine this weapon's Limited uses"). `full_repair` and
 * `full_repair_squad` mark a rolled prototype `rerollDue`; the old roll stays until the player rolls
 * again; undo restores the unmarked record. A prototype with no roll yet is left alone (it already
 * reads as owed).
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { emptyRoster } from "./migrate";
import { applyRoster } from "./reducer";
import type { RosterCommand, RosterState } from "./index";

const GM = "gm";
const ids = { actorId: GM, pilotId: "P1", mechId: "M1" };

function run(state: RosterState, cmds: RosterCommand[]): RosterState {
  let s = state;
  for (const cmd of cmds) s = unwrap(applyRoster(s, cmd)).state;
  return s;
}

/** ROOK's active mech M1, damaged, its prototype rolled (`prototype` absent: no record). */
function engineer(prototype?: { limitedUses?: number; revisions?: ("optics" | "computer" | "shielding")[] }): RosterState {
  return run(emptyRoster(), [
    { type: "create_pilot", actorId: GM, pilotId: "P1", callsign: "ROOK", name: "Ada", owner: "s1" },
    { type: "create_mech", ...ids, loadoutId: "L1", name: "Tinker" },
    { type: "apply_printed_mech_state", ...ids, hp: 2 },
    ...(prototype ? [{ type: "set_mech_prototype", ...ids, prototype } as RosterCommand] : []),
  ]);
}
const prototypeOf = (s: RosterState) => s.pilots.P1!.mechs[0]!.prototype;

describe("Full Repair marks the prototype's re-roll", () => {
  test("full_repair: a rolled prototype is marked due, the roll and Revisions kept; undo unmarks it", () => {
    const s = engineer({ limitedUses: 6, revisions: ["optics", "computer"] });
    const r = unwrap(applyRoster(s, { type: "full_repair", ...ids }));
    expect(prototypeOf(r.state)).toEqual({ limitedUses: 6, revisions: ["optics", "computer"], rerollDue: true });
    expect(r.state.pilots.P1!.printedMechs.M1).toBeUndefined();
    expect(unwrap(applyRoster(r.state, r.inverse)).state).toEqual(s);
  });

  test("full_repair: no roll yet, no record or already due: nothing to mark", () => {
    for (const s of [engineer(), engineer({ revisions: ["optics", "shielding"] })]) {
      const r = unwrap(applyRoster(s, { type: "full_repair", ...ids }));
      expect(prototypeOf(r.state)).toEqual(prototypeOf(s));
      expect(r.inverse.type).toBe("restore_printed_mech_state");
    }
  });

  test("the next roll clears it", () => {
    const due = unwrap(applyRoster(engineer({ limitedUses: 6 }), { type: "full_repair", ...ids })).state;
    const rolled = unwrap(applyRoster(due, { type: "set_mech_prototype", ...ids, prototype: { limitedUses: 4 } })).state;
    expect(prototypeOf(rolled)).toEqual({ limitedUses: 4 });
  });

  test("full_repair_squad: the repaired active mech is marked; one undo restores it", () => {
    const s = engineer({ limitedUses: 5 });
    const r = unwrap(applyRoster(s, { type: "full_repair_squad", actorId: GM, pilotIds: ["P1"] }));
    expect(prototypeOf(r.state)).toEqual({ limitedUses: 5, rerollDue: true });
    expect(unwrap(applyRoster(r.state, r.inverse)).state).toEqual(s);
  });
});
