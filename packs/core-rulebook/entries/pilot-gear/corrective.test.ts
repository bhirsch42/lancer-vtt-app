/**
 * Entry test — `pg_corrective` (the "Use Corrective" pilot-gear action).
 *
 * Follows the `tg_inaccurate`/`tg_heat_self` worked shape (`TESTING.md`):
 *   1. **Load the SHIPPED pure data.** Reads this pack's own exported sidecar file
 *      (`loadEntry`) and runs it through the schema gate — validates the artifact we
 *      ship, not a TS copy.
 *   2. **Setup.** Two fixture on-foot PILOT combatants (`destructionOutcome: "downAndOut"`,
 *      the real `pilots-on-foot-combat` D9.7 frozen shape — mirrors `tables.test.ts`'s own
 *      pilot fixture): "A" (the rescuer) and "B" (Down and Out, at 0 HP).
 *   3. **Fixed intent, no dice needed** (the action rolls nothing — no save, no roll).
 *      Fires `resolveActivate` with `RequestActivate { actor: "A", action: "pg_corrective",
 *      target: "B" }` — mirrors `bolster.test.ts`'s `act_bolster` shape exactly (a
 *      cross-actor `action` clause).
 *   4. **End-state assertions are primary.** The resolved step list carries, in order,
 *      a `status_remove` on B (`Down and Out`) and an `hp_delta` on B (+1, landing at
 *      exactly 1 HP) — the full RAW revival clause end to end through the engine's
 *      native atom interpreter.
 *   5. **The gate control isolates the authored `condition`, not just the atoms.** B NOT
 *      Down and Out → no steps at all — proving the `has_status` gate is real, not
 *      just decorative.
 *
 * **The Limited 1 charge is DELIBERATELY NOT tested here** (`LL0 DSL Primitives` Phase
 * 2a): the reducer's `freezePilotGearActionCaps` scene-cap gate now enforces it
 * NATIVELY before this clause ever resolves — that enforcement is proven by
 * `spawn.test.ts` (the frozen cap) and `economy.test.ts` (a 6th activation of a
 * Limited-1 pilot-gear action is rejected). Re-testing the charge here would duplicate
 * engine-level coverage of a mechanism this entry no longer authors at all — the manual
 * `resource`/`add_resource` gate + its zero-charges control are RETIRED along with the
 * entry's hand-rolled charge bookkeeping (the old notes are in git at `4a83ea50`).
 *
 * Faithfulness (SRD `pg_corrective`): "Expend a charge to apply correctives to Down and
 * Out pilots, immediately bringing them back to consciousness at 1 HP." Full action,
 * Limited 1 (charge cap now engine-native, not authored).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type HpDeltaStep,
  type StatusRemoveStep,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, parseOverlayEntry, resolveActivate, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

/** A frozen on-foot PILOT combatant (`pilots-on-foot-combat` D9.7 shape — mirrors `tables.test.ts`'s `mech(...)` fixture with `kind: "pilot"`). */
function pilot(id: string, cur: Partial<Combatant["current"]> = {}, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "pilot",
    name: id,
    base: {
      maxHp: 8,
      armor: 0,
      evasion: 6,
      edef: 6,
      speed: 4,
      size: 0.5,
      saveTarget: 10,
      attackBonus: 0,
      // No maxHeat/maxStructure/maxStress — an on-foot pilot has no consequence tracks
      // (`capabilities-over-kinds` Phase 2.2/2.3), exactly like `tables.test.ts`'s pilot fixture.
      destructionOutcome: "downAndOut",
      allegiance: "pc",
    },
    current: { hp: 8, ...cur },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

const ACTIVATE = (over: Partial<RequestActivate> = {}): RequestActivate => ({
  type: "request_activate",
  actor: "A",
  action: "pg_corrective",
  target: "B",
  ...over,
});

function fire(rescuer: Combatant, downed: Combatant, overlay: Record<string, OverlayEntry>) {
  const state = arena(rescuer, downed);
  const r = resolveActivate({ state, intent: ACTIVATE(), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r.steps;
}

describe("pg_corrective — Use Corrective revives a Down and Out ally to 1 HP", () => {
  const shipped = loadEntry("pg_corrective");

  test("the shipped entry schema-validates and is the gated revival action (no manual charge gate)", () => {
    expect(shipped).toEqual({
      id: "pg_corrective",
      effects: [
        {
          kind: "action",
          activation: "full",
          condition: { op: "has_status", who: "target", status: "Down and Out" },
          effect: [
            { op: "remove_status", status: "Down and Out", target: "target" },
            { op: "set_hp", val: 1, target: "target" },
          ],
        },
      ],
    });
  });

  test("A uses Corrective on B (Down and Out, 0 HP): status cleared, B lands at exactly 1 HP", () => {
    const rescuer = pilot("A");
    const downed = pilot("B", { hp: 0 }, [{ name: "Down and Out", expiry: { kind: "until_removed" } }]);
    const steps = fire(rescuer, downed, { ...SEED_OVERLAY, pg_corrective: shipped });

    const removed = steps.find((s): s is StatusRemoveStep => s.op === "status_remove" && s.target === "B");
    expect(removed?.status).toBe("Down and Out");

    const hp = steps.find((s): s is HpDeltaStep => s.op === "hp_delta" && s.target === "B");
    expect(hp?.delta).toBe(1);

    const applied = unwrap(applyEncounter(arena(rescuer, downed), (() => {
      const state = arena(rescuer, downed);
      const r = resolveActivate({ state, intent: ACTIVATE(), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, pg_corrective: shipped } } });
      if (r.kind !== "resolved") throw new Error("expected resolved");
      return r.command;
    })()));
    expect(applied.state.combatants.B!.current.hp).toBe(1);
    expect(applied.state.combatants.B!.statuses.some((s) => s.name === "Down and Out")).toBe(false);
  });

  test("control: B is NOT Down and Out — the has_status gate blocks the whole action, no steps at all", () => {
    const rescuer = pilot("A");
    const healthyAlly = pilot("B", { hp: 8 }); // no Down and Out status
    const steps = fire(rescuer, healthyAlly, { ...SEED_OVERLAY, pg_corrective: shipped });
    expect(steps).toHaveLength(0);
  });
});
