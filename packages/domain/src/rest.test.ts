/**
 * `rest` — a pilot's one-hour Rest (Core p.82): restore half the pilot's max HP (rounded up,
 * Core p.10), which also clears DOWN AND OUT. Heat and statuses are cleared already, since the
 * roster never carries them past END COMBAT; Repairs are spent separately (`spend_repairs`).
 */

import { describe, expect, test } from "bun:test";
import { CommandError, unwrap, type Result } from "@lancer-vtt/shared";
import { emptyRoster } from "./migrate";
import { applyRoster } from "./reducer";
import { scopeOfRosterCommand, pilotScope, type RosterCommand, type RosterState } from "./index";

const A = "alice";

function hurt(hp: number | undefined): RosterState {
  let s = unwrap(applyRoster(emptyRoster(), { type: "create_pilot", actorId: A, pilotId: "P", callsign: "ROOK", name: "Ada", owner: A })).state;
  if (hp !== undefined) s = unwrap(applyRoster(s, { type: "set_pilot_hp", actorId: A, pilotId: "P", hp })).state;
  return s;
}

function expectRejected<V>(r: Result<V, CommandError>): CommandError {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error("expected a rejection, got ok");
  return r.error;
}

const rest = (maxHp = 7): RosterCommand => ({ type: "rest", actorId: A, pilotId: "P", maxHp });

describe("rest", () => {
  test("restores half the pilot's max HP, rounded up", () => {
    expect(unwrap(applyRoster(hurt(1), rest(7))).state.pilots.P!.currentHp).toBe(5); // 1 + ceil(7/2)
  });

  test("clears DOWN AND OUT (0 HP)", () => {
    expect(unwrap(applyRoster(hurt(0), rest(6))).state.pilots.P!.currentHp).toBe(3);
  });

  test("caps at full, and full is stored as absent", () => {
    expect(unwrap(applyRoster(hurt(5), rest(7))).state.pilots.P!.currentHp).toBeUndefined();
  });

  test("undoes in the pilot's scope, restoring the prior HP exactly", () => {
    const before = hurt(2);
    const r = unwrap(applyRoster(before, rest(7)));
    expect(scopeOfRosterCommand(rest())).toBe(pilotScope("P"));
    expect(unwrap(applyRoster(r.state, r.inverse)).state).toEqual(before);
  });

  test("rejects a pilot already at full HP, and a bad max", () => {
    expect(expectRejected(applyRoster(hurt(undefined), rest(7))).message).toContain("full HP");
    expectRejected(applyRoster(hurt(2), rest(0)));
  });
});
