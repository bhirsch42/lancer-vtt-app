/**
 * `loadoutPickLock` — the pair-agreement pin. The editor affordance's `withCandidate`
 * and the reducer's `writeComposedSlot` (`@lancer-vtt/domain`'s `equip_weapon`) are two
 * hand-written definitions of the SAME native-mount write, deliberately NOT unified into
 * one shared helper (`withCandidate` is the affordance's tentative twin). So the only
 * thing keeping them from drifting apart is a test that builds the identical candidate
 * through both and asserts they agree — this file is that test.
 *
 * Also covers the plain `loadoutPickLock` grey-out surface for the `"flex"` tenant,
 * mirroring the `unique`/`ai`/`superheavy` coverage shape.
 */
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyRoster,
  emptyRoster,
  type MechData,
  type PilotData,
  type RosterCommand,
  type RosterState,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadoutPickLock, withCandidate } from "./loadoutPickLock";

const compendium: Compendium = loadCoreCompendium();
const A = "actor-1";
const EVEREST = "mf_standard_pattern_i_everest"; // GMS, mounts [Main(0), Flex(1), Heavy(2)]
const W_MAIN = "mw_assault_rifle"; // size Main
const W_AUX = "mw_missile_rack"; // size Auxiliary
const W_SUPER = "mw_cyclone_pulse_rifle"; // size Superheavy

/** Apply a sequence of commands; return the final state. */
function run(state: RosterState, cmds: RosterCommand[]): RosterState {
  let s = state;
  for (const cmd of cmds) s = unwrap(applyRoster(s, cmd, { compendium })).state;
  return s;
}

/** A real pilot + Everest mech (via the reducer), 0 weapons equipped. */
function everestFixture(): { pilot: PilotData; mech: MechData } {
  const s = run(emptyRoster(), [
    { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
    { type: "create_mech", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", name: "Mech-1" },
    { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
  ]);
  const pilot = s.pilots.PID!;
  return { pilot, mech: pilot.mechs[0]! };
}

describe("D3: withCandidate and equip_weapon's writeComposedSlot agree on a Flex slot-1 write", () => {
  test("both write paths produce the SAME loadout for a fresh 1-slot-on-disk Flex mount reaching its D2-normalized slot 1", () => {
    const { pilot, mech } = everestFixture();

    // Path A: the editor affordance (pure, no reducer).
    const viaAffordance = withCandidate({
      mech,
      pilot,
      compendium,
      candidate: { surface: "weapon", mountIdx: 1, slotIdx: 1, id: W_AUX },
    });

    // Path B: the real reducer wall.
    const viaReducer = unwrap(applyRoster(run(emptyRoster(), [
      { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
      { type: "create_mech", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", name: "Mech-1" },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
    ]), {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 1, slotIdx: 1, weaponId: W_AUX,
    }, { compendium })).state.pilots.PID!.mechs[0]!;

    expect(viaAffordance.loadouts[0]!.mounts).toEqual(viaReducer.loadouts[0]!.mounts);
    // Both actually reached slot 1 — a non-vacuous agreement, not two vacuous no-ops.
    expect(viaAffordance.loadouts[0]!.mounts[1]!.slots[1]!.weaponId).toBe(W_AUX);
    expect(viaReducer.loadouts[0]!.mounts[1]!.slots[1]!.weaponId).toBe(W_AUX);
  });

  test("both write paths preserve the mount's OTHER slot untouched", () => {
    const withSlot0 = run(emptyRoster(), [
      { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
      { type: "create_mech", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", name: "Mech-1" },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_AUX },
    ]);
    const mechWithSlot0 = withSlot0.pilots.PID!.mechs[0]!;

    const viaAffordance = withCandidate({
      mech: mechWithSlot0,
      pilot: withSlot0.pilots.PID!,
      compendium,
      candidate: { surface: "weapon", mountIdx: 1, slotIdx: 1, id: W_AUX },
    });
    const viaReducer = unwrap(applyRoster(withSlot0, {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 1, slotIdx: 1, weaponId: W_AUX,
    }, { compendium })).state.pilots.PID!.mechs[0]!;

    expect(viaAffordance.loadouts[0]!.mounts[1]!.slots[0]!.weaponId).toBe(W_AUX); // untouched
    expect(viaReducer.loadouts[0]!.mounts[1]!.slots[0]!.weaponId).toBe(W_AUX); // untouched
    expect(viaAffordance.loadouts[0]!.mounts).toEqual(viaReducer.loadouts[0]!.mounts);
  });
});

describe("loadoutPickLock: the flex tenant greys the illegal combination", () => {
  test("no lock: Aux into slot 1 with slot 0 empty", () => {
    const { pilot, mech } = everestFixture();
    expect(
      loadoutPickLock({ pilot, mech, compendium, candidate: { surface: "weapon", mountIdx: 1, slotIdx: 1, id: W_AUX } }),
    ).toBeNull();
  });

  test("locked: Aux into slot 1 while slot 0 already holds a Main", () => {
    const withMain = run(emptyRoster(), [
      { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
      { type: "create_mech", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", name: "Mech-1" },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_MAIN },
    ]);
    const pilot = withMain.pilots.PID!;
    const mech = pilot.mechs[0]!;
    const lock = loadoutPickLock({
      pilot, mech, compendium,
      candidate: { surface: "weapon", mountIdx: 1, slotIdx: 1, id: W_AUX },
    });
    expect(lock).not.toBeNull();
    expect(lock!.label).toContain("Flexible");
  });

  test("the flex lock never fires for an unrelated candidate (superheavy still locks off its own tenant)", () => {
    const filled = run(emptyRoster(), [
      { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
      { type: "create_mech", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", name: "Mech-1" },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_AUX },
    ]);
    const pilot = filled.pilots.PID!;
    const mech = pilot.mechs[0]!;
    // Both other mounts full — mounting the Superheavy in Heavy (2) has no spare
    // to brace; the SUPERHEAVY tenant locks it, not the flex one.
    const lock = loadoutPickLock({
      pilot, mech, compendium,
      candidate: { surface: "weapon", mountIdx: 2, slotIdx: 0, id: W_SUPER },
    });
    expect(lock).not.toBeNull();
    expect(lock!.label).toContain("Superheavy");
  });
});
