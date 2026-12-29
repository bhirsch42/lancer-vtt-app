/**
 * Entry test — `pg_patch` (the "Use Patch" pilot-gear action).
 *
 * Follows the `pg_corrective` worked shape (`TESTING.md`):
 *   1. **Load the SHIPPED pure data.** Reads this pack's own exported sidecar file
 *      (`../../../sidecar/overlay/pg_patch.json`) and runs it through the schema gate
 *      (`parseOverlayEntry`) — validates the artifact we ship, not a TS copy.
 *   2. **Setup.** On-foot PILOT combatants (`destructionOutcome: "downAndOut"`, the real
 *      `pilots-on-foot-combat` D9.7 frozen shape — mirrors `pg_corrective`'s own fixture)
 *      with DELIBERATELY DIFFERENT `maxHp` across fixtures, to prove the heal amount is
 *      derived per-target (the `heal` atom's stat-relative `MagnitudeValue`), not a fixed
 *      literal.
 *   3. **Fixed intent, no dice needed** (the action rolls nothing). Fires `resolveActivate`
 *      with `RequestActivate { actor, action: "pg_patch", target }`. The condition's
 *      `adjacent_to` arm reads the live map (an unplaced combatant reads false), so the
 *      ally-target fixtures place A at the origin and B 1 cell away (adjacent) or 3 (not).
 *   4. **End-state assertions are primary.** The resolved step list carries a single
 *      `hp_delta` on the target, equal to `ceil(target.base.maxHp * 0.5)` (clamped into
 *      `[0, maxHp]`, per Golden Rule II — "always round up") — proving BOTH the heal
 *      magnitude (stat-relative, differs per target's own maxHp) and the atom wiring end to
 *      end through the engine's native interpreter. `dsl-vocabulary-convergence` Phase 1
 *      re-authored this entry from the bespoke `heal_fraction_max_hp` atom onto the general
 *      `heal { amount: MagnitudeValue }` — the SAME `MagnitudeValue`/`StatScaledAmount`
 *      widening `add_heat` already carried — with the amount UNCHANGED for every case here
 *      (both fixture `maxHp`s below are even, so `round` and `ceil` coincide; the pinned
 *      round-UP rule only diverges from the prior `round()` on an odd `maxHp * 0.5`, exercised
 *      directly in `interpret.test.ts`, not re-derived here to keep this entry test's "amount
 *      unchanged" proof clean).
 *   5. **Controls isolate the authored gate, not just the effect.** Three negative cases
 *      prove the `condition` (not just the atom) is real: a Down and Out target (even when
 *      adjacent) → the `not has_status` gate blocks, no steps; a target that is NEITHER self
 *      NOR adjacent → the `self OR adjacent` gate blocks, no steps; self-heal needs no map
 *      position at all (`target_is self` is independent of the adjacency arm).
 *
 * Faithfulness (SRD `pg_patch`): "Expend a charge to apply a patch to either yourself or an
 * adjacent pilot, restoring half their maximum HP. Patches have no effect on Down and Out
 * pilots." Full action, Limited 1. No RAW rounding override is stated for the "half" fraction,
 * so the core rulebook's own GOLDEN RULE II applies ("Always round up (to the nearest whole
 * number)") — the full cross-check is in git at `4a83ea50`. The Limited-1 charge is frozen at
 * spawn (`freezePilotGearActionCaps`), and the granted action keys as the composite
 * `pg_patch:0`, which `gatherActions`' composite-to-bare fallback resolves — this entry test
 * fires `resolveActivate` directly with the bare action id `"pg_patch"`, which does not depend
 * on that composite-id lookup.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type HpDeltaStep,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, parseOverlayEntry, resolveActivate, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

/** A frozen on-foot PILOT combatant (`pilots-on-foot-combat` D9.7 shape — mirrors `pg_corrective`'s fixture). */
function pilot(
  id: string,
  maxHp: number,
  opts: { cur?: Partial<Combatant["current"]>; statuses?: Combatant["statuses"]; pos?: Combatant["pos"] } = {},
): Combatant {
  return {
    id,
    kind: "pilot",
    name: id,
    base: {
      maxHp,
      armor: 0,
      evasion: 6,
      edef: 6,
      speed: 4,
      size: 0.5,
      saveTarget: 10,
      attackBonus: 0,
      destructionOutcome: "downAndOut",
      allegiance: "pc",
    },
    current: { hp: maxHp, ...opts.cur },
    statuses: opts.statuses ?? [],
    ...(opts.pos !== undefined ? { pos: opts.pos } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function activate(over: Partial<RequestActivate> = {}): RequestActivate {
  return { type: "request_activate", actor: "A", action: "pg_patch", target: "A", ...over };
}

function fire(cs: Combatant[], overlay: Record<string, OverlayEntry>, intentOver: Partial<RequestActivate> = {}) {
  const state = arena(...cs);
  const r = resolveActivate({
    state,
    intent: activate(intentOver),
    input: diceInputSource(scriptedDiceSource([])),
    actorId: "authority",
    effects: { overlay },
  });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r.steps;
}

describe("pg_patch — Use Patch heals half the target's own max HP (self or an adjacent pilot, never a mech)", () => {
  const shipped = loadEntry("pg_patch");
  const overlay = { ...SEED_OVERLAY, pg_patch: shipped };

  test("the shipped entry schema-validates and is the gated heal action", () => {
    expect(shipped).toEqual({
      id: "pg_patch",
      effects: [
        {
          kind: "action",
          activation: "full",
          condition: {
            op: "and",
            preds: [
              { op: "has_capability", who: "target", capability: "downAndOut" },
              { op: "not", pred: { op: "has_status", who: "target", status: "Down and Out" } },
              {
                op: "or",
                preds: [
                  { op: "target_is", who: "self" },
                  { op: "adjacent_to", who: "self", relativeTo: "target" },
                ],
              },
            ],
          },
          effect: [{ op: "heal", amount: { stat: "maxHp", who: "target", mult: 0.5 }, target: "target" }],
        },
      ],
    });
  });

  test("A (maxHp 8, at half) Patches SELF: heals ceil(8*0.5)=4, no map position needed", () => {
    const a = pilot("A", 8, { cur: { hp: 4 } });
    const steps = fire([a], overlay, { actor: "A", target: "A" });

    const hp = steps.find((s): s is HpDeltaStep => s.op === "hp_delta" && s.target === "A");
    expect(hp?.delta).toBe(4);

    const applied = unwrap(applyEncounter(arena(a), (() => {
      const state = arena(a);
      const r = resolveActivate({ state, intent: activate({ actor: "A", target: "A" }), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
      if (r.kind !== "resolved") throw new Error("expected resolved");
      return r.command;
    })()));
    expect(applied.state.combatants.A!.current.hp).toBe(8);
  });

  test("A Patches an ADJACENT ally B with a DIFFERENT maxHp (20, at 0): heals ceil(20*0.5)=10 — proves stat-relative per target", () => {
    const a = pilot("A", 8, { pos: squareCell(0, 0) });
    const b = pilot("B", 20, { cur: { hp: 0 }, pos: squareCell(1, 0) });
    const steps = fire([a, b], overlay, { actor: "A", target: "B" });

    const hp = steps.find((s): s is HpDeltaStep => s.op === "hp_delta" && s.target === "B");
    expect(hp?.delta).toBe(10); // different absolute delta than the maxHp-8 self case above, off B's OWN maxHp
  });

  test("control: B is Down and Out (even though adjacent) — the not-has_status gate blocks, no steps", () => {
    const a = pilot("A", 8, { pos: squareCell(0, 0) });
    const b = pilot("B", 20, { cur: { hp: 0 }, statuses: [{ name: "Down and Out", expiry: { kind: "until_removed" } }], pos: squareCell(1, 0) });
    const steps = fire([a, b], overlay, { actor: "A", target: "B" });
    expect(steps).toHaveLength(0);
  });

  test("control: an ADJACENT MECH is not a pilot — refused, and the refusal names why", () => {
    const a = pilot("A", 8, { pos: squareCell(0, 0) });
    const m: Combatant = {
      id: "M",
      kind: "mech",
      name: "Everest",
      base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, attackBonus: 0, maxHeat: 6, maxStructure: 4, maxStress: 4, allegiance: "pc" },
      current: { hp: 2, heat: 0, structure: 4, stress: 4 },
      statuses: [],
      pos: squareCell(1, 0),
    };
    const r = resolveActivate({
      state: arena(a, m),
      intent: activate({ actor: "A", target: "M" }),
      input: diceInputSource(scriptedDiceSource([])),
      actorId: "authority",
      effects: { overlay },
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toHaveLength(0);
    expect(r.disposition).toBe("gated");
    // The room renders this as "pg_patch: A can't use this now (requires: a pilot — Everest is not a pilot)".
    expect(r.unmetCondition).toBe("a pilot — Everest is not a pilot");
  });

  test("control: B is NEITHER self nor adjacent — the (self OR adjacent) gate blocks, no steps", () => {
    const a = pilot("A", 8, { pos: squareCell(0, 0) });
    const b = pilot("B", 20, { cur: { hp: 0 }, pos: squareCell(3, 0) });
    const steps = fire([a, b], overlay, { actor: "A", target: "B" });
    expect(steps).toHaveLength(0);
  });
});
