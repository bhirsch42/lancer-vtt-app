/**
 * `record_encounter_commit` — the roster's `encounterCommits` record, and the undo scope a
 * commit batch files under.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyRoster } from "./reducer";
import { emptyRoster } from "./migrate";
import { encounterCommitScope, pilotScope, scopeOfRosterCommand } from "./history";
import type { RosterCommand } from "./commands";

const AT_1 = "2026-09-22T21:00:00.000Z";
const AT_2 = "2026-09-26T20:00:00.000Z";
const record = (encounterId: string, at: string | null): RosterCommand => ({ type: "record_encounter_commit", actorId: "gm", encounterId, at });

describe("record_encounter_commit", () => {
  test("records a commit, and its inverse removes the field entirely", () => {
    const r = unwrap(applyRoster(emptyRoster(), record("fight-a", AT_1)));
    expect(r.state.encounterCommits).toEqual({ "fight-a": AT_1 });
    expect(r.inverse).toEqual(record("fight-a", null));
    expect(r.events).toEqual([{ type: "roster_ledger_changed", ledger: "encounterCommits", key: "fight-a" }]);
    expect(unwrap(applyRoster(r.state, r.inverse)).state).toEqual(emptyRoster());
  });

  test("a re-commit overwrites the time, and its inverse restores the prior one", () => {
    const first = unwrap(applyRoster(emptyRoster(), record("fight-a", AT_1))).state;
    const again = unwrap(applyRoster(first, record("fight-a", AT_2)));
    expect(again.state.encounterCommits).toEqual({ "fight-a": AT_2 });
    expect(again.inverse).toEqual(record("fight-a", AT_1));
  });

  test("clearing one encounter leaves the others", () => {
    const two = unwrap(applyRoster(unwrap(applyRoster(emptyRoster(), record("a", AT_1))).state, record("b", AT_2))).state;
    expect(unwrap(applyRoster(two, record("a", null))).state.encounterCommits).toEqual({ b: AT_2 });
  });
});

describe("the encounter-commit undo scope", () => {
  test("a commit batch files under its encounter, not the first pilot it touches", () => {
    const batch: RosterCommand = {
      type: "batch",
      commands: [
        { type: "apply_printed_mech_state", actorId: "gm", pilotId: "p1", mechId: "m1", hp: 3 },
        record("fight-a", AT_1),
      ],
    };
    expect(scopeOfRosterCommand(batch)).toBe(encounterCommitScope("fight-a"));
    expect(scopeOfRosterCommand(record("fight-a", AT_1))).toBe("encounter-commit:fight-a");
  });

  test("any other batch still scopes by its first leaf", () => {
    const batch: RosterCommand = { type: "batch", commands: [{ type: "set_level", actorId: "gm", pilotId: "p1", level: 2 }] };
    expect(scopeOfRosterCommand(batch)).toBe(pilotScope("p1"));
  });
});
