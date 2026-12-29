/**
 * Entry test — `t_grease_monkey:1` (Grease Monkey rank 1, "Unsanctioned Capacity Upgrade").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_grease_monkey.ranks[0]): "While resting, you
 * can spend 2 Repairs to replenish 1 use of all Limited weapons and systems." RECIPIENT: the
 * Grease Monkey pilot's own printed mech, at Rest — a between-encounter, roster-level moment,
 * NOT a combat `resolve()`/`Combatant` concern. **This entity ships `effects: []`** (see
 * the module doc) — mirrors `everest_replaceable_parts`'/`pg_assault_hardsuit`'s
 * empty-effects precedent for a construction/roster-lane mechanism that has no overlay
 * footprint at all. Per `TESTING.md`: "An entry test over engine behavior (compute/resolver, no
 * overlay read) must be green NOW" — this entry test pins the REAL `@lancer-vtt/domain` reducer
 * mechanism the prose describes, not a sidecar overlay read (an empty-effects overlay is a
 * no-op).
 *
 * Mechanism traced (LL0 DSL Primitives III, P5 engine, `rest_limited_charge_replenish` —
 * `packages/domain/src/printedMech.ts`/`reducer.ts`): `PrintedMechState.limitedUsed` persists
 * consumed Limited-WEAPON charge counts across a commit/redeploy; `spend_repairs` with
 * `track: "limited"` spends 2 Repairs to decrement every currently-consumed entry by 1 AT ONCE
 * (RAW's "all Limited weapons... " is a blanket spend, not a per-item pick — mirrors
 * `packages/domain/src/printedMech.test.ts`'s own `track: "limited"` describe block, exercised
 * here through the SAME real reducer against a fixture built for this talent's own recipient).
 *
 * **`demands: []` — FULL CLEAR (LL0 DSL Primitives IV, P4, `limited_system_charge_namespace`).**
 * The LIMITED-SYSTEMS half ("...and systems") now mechanizes too: a parallel
 * `PrintedMechState.limitedSystemUsed` bag persists a Limited SYSTEM's consumed
 * `current.affordanceState[<key>].uses` charge across a commit/redeploy, read off the frozen
 * affordance record's `limited` pool alone so an ordinary non-Limited "1/scene"
 * ability (a `cap` rate, `decisions/0202`) is never mistakenly captured/replenished.
 * `spend_repairs track:"limited"` now replenishes BOTH bags in the same blanket 2-Repair
 * spend — this file's tests below exercise that ROSTER-REDUCER mechanism directly (mirroring
 * the Limited-WEAPONS tests one section up, no compendium needed). **The REACHABILITY proof —
 * a REAL `spawnMech`'d mech carrying a real Limited SYSTEM in `base.equippedSystems`,
 * consuming a charge, Resting, and redeploying restored, WHILE an ordinary non-Limited
 * "1/scene" cap in the same state is proven NOT wrongly touched — lives in an ENGINE-layer
 * test instead**: `packages/rules/src/encounter/limitedSystemChargeNamespace.test.ts`. This
 * pack carries no `@lancer-vtt/compendium` dependency (see this project's Gotchas — "a
 * compendium-label entry test goes in an engine test"), and proving a real spawn needs a real
 * `Compendium`, so the reachability entry test lives beside the engine code it exercises rather
 * than here.
 */
import { describe, expect, test } from "bun:test";
import type { RosterCommand, RosterState } from "@lancer-vtt/domain";
import { applyRoster, emptyRoster } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_grease_monkey:1";

function run(state: RosterState, cmds: RosterCommand[]): RosterState {
  let s = state;
  for (const cmd of cmds) s = unwrap(applyRoster(s, cmd)).state;
  return s;
}

const A = "actor-1";
const MAX = { maxHp: 10, maxStructure: 4, maxStress: 4, repairCapMax: 5 };

/** A roster with pilot PID + a frameless mech MID (printedMechs starts empty/pristine) — the Grease Monkey's own mech, standing in for the talent's recipient. */
function rosterWithMech(): RosterState {
  return run(emptyRoster(), [
    { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "WRENCH", name: "Kit", owner: A },
    { type: "create_mech", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", name: "Grease Monkey's Mech" },
  ]);
}

const printedOf = (s: RosterState) => s.pilots.PID!.printedMechs;

describe("t_grease_monkey:1 — Unsanctioned Capacity Upgrade (empty-effects marker, engine-native mechanism)", () => {
  test("the shipped entry ships effects: []", () => {
    const shipped = loadEntry(ENTITY_ID);
    expect(shipped).toEqual({ id: ENTITY_ID, effects: [] });
  });

  test("Limited-WEAPONS half: 2 Repairs replenish 1 charge across EVERY consumed Limited weapon at once (a blanket spend, no per-item pick)", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", limitedUsed: { "0:0": 2, "1:0": 1 } },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX },
    ]);
    // "1:0" (1 consumed) fully replenishes and drops out entirely (sparse); "0:0" (2 consumed) still shows 1.
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 3, limitedUsed: { "0:0": 1 } });
  });

  test("costs 2 Repairs, not the 1-Repair item/hp rate", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", limitedUsed: { "0:0": 1 } },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX },
    ]);
    expect(printedOf(s).MID!.repairsRemaining).toBe(3); // 5 - 2
  });

  test("control: rejects when nothing is consumed — an honest 'nothing to replenish' reject, not a silent no-op spend", () => {
    const r = applyRoster(rosterWithMech(), { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.message).toContain("nothing to replenish");
  });

  test("undo round-trips: the replenish is undoable back to the pre-Rest consumed counts", () => {
    const before = run(rosterWithMech(), [{ type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", limitedUsed: { "0:0": 1 } }]);
    const r = unwrap(applyRoster(before, { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX }));
    expect(printedOf(r.state).MID).toEqual({ repairsRemaining: 3 });
    const undone = unwrap(applyRoster(r.state, r.inverse));
    expect(printedOf(undone.state).MID).toEqual({ limitedUsed: { "0:0": 1 } });
  });

  test("Limited-SYSTEMS half (LL0 DSL Primitives IV, P4): 2 Repairs replenish 1 charge across EVERY consumed Limited SYSTEM at once, in the SAME blanket spend as the weapons bag", () => {
    const s = run(rosterWithMech(), [
      {
        type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID",
        limitedUsed: { "0:0": 1 }, limitedSystemUsed: { "ms_sys_a:0": 2, "ms_sys_b:0": 1 },
      },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX },
    ]);
    // ONE 2-Repair spend replenishes 1 charge in EVERY consumed entry across BOTH bags at
    // once: the weapon's lone charge and "ms_sys_b:0" (1 consumed) both fully restore and
    // drop out (sparse); "ms_sys_a:0" (2 consumed) still shows 1 remaining consumed.
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 3, limitedSystemUsed: { "ms_sys_a:0": 1 } });
  });

  test("a Limited SYSTEM's consumed charge alone (no Limited weapon touched) is enough to legalize the spend", () => {
    const s = run(rosterWithMech(), [
      { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", limitedSystemUsed: { "ms_sys_a:0": 1 } },
      { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX },
    ]);
    expect(printedOf(s).MID).toEqual({ repairsRemaining: 3 });
  });

  test("undo round-trips the Limited-SYSTEMS bag too, alongside the weapons bag", () => {
    const before = run(rosterWithMech(), [
      {
        type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID",
        limitedUsed: { "0:0": 1 }, limitedSystemUsed: { "ms_sys_a:0": 1 },
      },
    ]);
    const r = unwrap(applyRoster(before, { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "limited", ...MAX }));
    expect(printedOf(r.state).MID).toEqual({ repairsRemaining: 3 });
    const undone = unwrap(applyRoster(r.state, r.inverse));
    expect(printedOf(undone.state).MID).toEqual({ limitedUsed: { "0:0": 1 }, limitedSystemUsed: { "ms_sys_a:0": 1 } });
  });
});
