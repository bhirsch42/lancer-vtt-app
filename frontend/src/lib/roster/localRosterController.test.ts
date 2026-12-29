/**
 * `LocalRosterController` unit tests.
 *
 * The proof: the local controller applies the **same `applyRoster` reducer + the
 * same per-actor undo** as the remote path — they share `RosterHistory`, so a
 * sequence of commands run through the local controller lands on byte-identical
 * `RosterState` to the same sequence run through a bare `RosterHistory` (which is
 * exactly the authority the remote controller reconciles to). We assert state
 * equality after a build, after an undo, and that the captured command log replays
 * to the same state (the commit-by-replay seam).
 */
import { describe, expect, test } from "bun:test";
import { RosterHistory, scopeOfRosterCommand, type RosterCommand } from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { LocalRosterController } from "./localRosterController";

const compendium = loadCoreCompendium();
const ACTOR = "alice";
const EVEREST = "mf_standard_pattern_i_everest";
const HMG = "mw_heavy_machine_gun";

/** A representative build: create a pilot, a mech, a frame, HASE, and a weapon. */
function buildSequence(): RosterCommand[] {
  return [
    { type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "Jane", owner: ACTOR },
    { type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "hull", value: 2 },
    { type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Mech 1" },
    { type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: EVEREST },
    // The HMG is a Heavy weapon — it fits Everest's mount 2 (Heavy), not mount 0 (Main).
    { type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: HMG },
  ];
}

describe("LocalRosterController", () => {
  test("applies the same applyRoster reducer as a bare RosterHistory (same final state)", () => {
    const local = new LocalRosterController(compendium, ACTOR);
    // The reference authority is a bare RosterHistory seeded from the same empty
    // roster — it is exactly the reducer + undo machinery the remote path reconciles
    // to, so matching it proves "same editing semantics as remote".
    const ref = new RosterHistory(local.getSnapshot().state, compendium);
    for (const cmd of buildSequence()) {
      const r = local.dispatch(cmd);
      expect(r.ok).toBe(true);
      ref.applyCommand(cmd, ACTOR);
    }

    expect(local.getSnapshot().state).toEqual(ref.state);
  });

  test("undo matches a bare RosterHistory's undo (same state after one undo)", () => {
    const seq = buildSequence();
    const local = new LocalRosterController(compendium, ACTOR);
    const ref = new RosterHistory(local.getSnapshot().state, compendium);
    for (const cmd of seq) {
      local.dispatch(cmd);
      ref.applyCommand(cmd, ACTOR);
    }

    expect(local.undo()).toBe(true);
    // The reference history is scope-partitioned too (roster-scoped-undo): undoing the
    // last command means naming *its* scope — exactly what the controller derives from
    // its log. The last command is the HMG equip, a `mech:m1` build edit.
    ref.undo(ACTOR, scopeOfRosterCommand(seq[seq.length - 1]!));
    expect(local.getSnapshot().state).toEqual(ref.state);
  });

  test("redo restores the undone command (round-trips back to the built state)", () => {
    const local = new LocalRosterController(compendium, ACTOR);
    for (const cmd of buildSequence()) local.dispatch(cmd);
    const built = structuredClone(local.getSnapshot().state);

    local.undo();
    expect(local.getSnapshot().state).not.toEqual(built);
    expect(local.redo()).toBe(true);
    expect(local.getSnapshot().state).toEqual(built);
  });

  test("the captured command log replays to the identical state on a fresh roster", () => {
    const local = new LocalRosterController(compendium, ACTOR);
    for (const cmd of buildSequence()) local.dispatch(cmd);

    const replay = new RosterHistory(new LocalRosterController(compendium, ACTOR).getSnapshot().state, compendium);
    for (const cmd of local.commandLog()) replay.applyCommand(cmd, ACTOR);

    expect(replay.state).toEqual(local.getSnapshot().state);
  });

  test("undo pops the command log so the replay reflects the post-undo state", () => {
    const local = new LocalRosterController(compendium, ACTOR);
    for (const cmd of buildSequence()) local.dispatch(cmd);
    local.undo();

    const replay = new RosterHistory(new LocalRosterController(compendium, ACTOR).getSnapshot().state, compendium);
    for (const cmd of local.commandLog()) replay.applyCommand(cmd, ACTOR);

    expect(replay.state).toEqual(local.getSnapshot().state);
  });

  test("a rejected command is a no-op: state unchanged and nothing added to the log", () => {
    const local = new LocalRosterController(compendium, ACTOR);
    local.dispatch(buildSequence()[0]!); // create_pilot
    const before = structuredClone(local.getSnapshot().state);
    const logLen = local.commandLog().length;

    // Over-budget HASE. The budget is `2 + level` (RAW p.19), so at level 0 it is 2 and hull=3
    // is one past it. Deliberately 3 and not some huge number: the per-skill range check
    // (0–6) fires first for anything above 6, so a `value: 99` would prove the range guard
    // rejects, not the budget wall this test is named for.
    const res = local.dispatch({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "hull", value: 3 });
    expect(res.ok).toBe(false);
    expect(String(res.ok ? "" : res.error)).toContain("budget");
    expect(local.getSnapshot().state).toEqual(before);
    expect(local.commandLog().length).toBe(logLen);
  });

  test("loading is always false (no welcome handshake)", () => {
    expect(new LocalRosterController(compendium, ACTOR).loading).toBe(false);
  });
});
