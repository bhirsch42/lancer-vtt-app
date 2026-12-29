/**
 * Entry test — `ms_eva_module`: "Your mech has a propulsion system suitable for use in low or zero
 * gravity and underwater environments. In those environments, you can fly and are not Slowed."
 * The flight half is a turn-start trigger gated on `scene_environment` being `zero_g` or
 * `underwater`, granting `Flying` to self until that turn's end (the same grant shape as
 * `ms_rapid_burst_jump_jet_system`). The Slowed half is an `immunity` to Slowed under the same gate:
 * in those environments an `add_status` Slowed on the carrier is refused.
 *
 * **Reachability** (`decisions/0083`): the fixture carries the entry in `base.equippedSystems`,
 * where a system really lives, never `pilotEffectIds`, and `verifyEntryCarrier` checks that.
 * `packs/core-rulebook` doesn't depend on `@lancer-vtt/compendium`, so the real-spawn half (real
 * mech, real compendium, real `set_environment`) lives at
 * `packages/rules/src/encounter/evaModuleReachability.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { diceInputSource, resolveLifecycleTrigger, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type OverlayEntry, type Predicate } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_eva_module";
const SYSTEM_NAME = "EVA Module";

/** A combatant carrying the EVA Module WHERE IT REALLY LIVES — `base.equippedSystems`, the exact shape `spawn.ts`'s `freezeSystems` produces. */
function evaCarrier(id: string, opts: { destroyed?: boolean; pilotEffectIds?: string[] } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons: [],
      equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: SYSTEM_NAME }],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: {
      hp: 10,
      heat: 0,
      ...(opts.destroyed ? { resources: { "destroyed:system:0": 1 } } : {}),
    },
    statuses: [],
  };
}

function arena(environment: EncounterState["environment"], ...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return { ...state, environment };
}

const statusAdds = (steps: readonly { op: string }[]) =>
  steps.filter((s) => s.op === "status_add").map((s) => (s as unknown as { status: string }).status);

describe("ms_eva_module — turn_start Flying grant gated on scene_environment", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as a turn_start Flying grant and a Slowed immunity, both scene_environment-gated", () => {
    const gate: Predicate = {
      op: "or",
      preds: [
        { op: "scene_environment", value: "zero_g" },
        { op: "scene_environment", value: "underwater" },
      ],
    };
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "start_turn",
          condition: gate,
          effect: [{ op: "add_status", status: "Flying", target: "self", until: { kind: "turn", edge: "end", who: "target" } }],
        },
        { kind: "modifier", condition: gate, mod: { immunity: [{ kind: "status", name: "Slowed" }] } },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena("zero_g", evaCarrier("A"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("POSITIVE (zero_g): a real equippedSystems carrier in a zero_g encounter gains Flying at turn_start, fired through resolveLifecycleTrigger", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena("zero_g", evaCarrier("A"));
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_start to fire");
    expect(statusAdds(fired.steps)).toContain("Flying");
    const applied = unwrap(applyEncounter(state, fired.command));
    expect(applied.state.combatants.A!.statuses.some((s) => s.name === "Flying")).toBe(true);
  });

  test("POSITIVE (underwater): the SAME clause also fires in an underwater encounter — the OR branch is live, not just zero_g", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena("underwater", evaCarrier("A"));
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_start to fire");
    expect(statusAdds(fired.steps)).toContain("Flying");
  });

  test("DISCRIMINATING NEGATIVE: no environment set at all — turn_start grants nothing", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(undefined, evaCarrier("A"));
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    expect(fired === null || !statusAdds(fired.steps).includes("Flying")).toBe(true);
  });

  test("DISCRIMINATING NEGATIVE: the clause is turn_start-ONLY — it does not also fire at turn_end for the same carrier/environment", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena("zero_g", evaCarrier("A"));
    const fired = resolveLifecycleTrigger({ state, point: "turn_end", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    expect(fired === null || !statusAdds(fired.steps).includes("Flying")).toBe(true);
  });

  test("control: a DESTROYED system's turn_start clause does not fire (system-trauma-destruction parity)", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena("zero_g", evaCarrier("A", { destroyed: true }));
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    expect(fired).toBeNull();
  });

  test("control: without the entity in the overlay, turn_start grants nothing (honest degrade)", () => {
    const state = arena("zero_g", evaCarrier("A"));
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay: SEED_OVERLAY });
    expect(fired === null || !statusAdds(fired.steps).includes("Flying")).toBe(true);
  });
});

describe("ms_eva_module — not Slowed in zero-g or underwater (an immunity to the Slowed status)", () => {
  const shipped = loadEntry(ENTITY_ID);
  // A test-only clause on the carrier that Slows itself at turn start: its `add_status` atom is the
  // production path the immunity refuses (`statusBlockedByImmunity`, `interpret.ts`).
  const SELF_SLOW: OverlayEntry = {
    id: "t_test_self_slow:1",
    effects: [{ kind: "triggered", on: "start_turn", effect: [{ op: "add_status", status: "Slowed", target: "self", until: { kind: "turn", edge: "end", who: "target" } }] }],
  };
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [SELF_SLOW.id]: SELF_SLOW };

  function slowedAtTurnStart(environment: EncounterState["environment"]): boolean {
    const state = arena(environment, evaCarrier("A", { pilotEffectIds: [SELF_SLOW.id] }));
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_start to fire");
    return statusAdds(fired.steps).includes("Slowed");
  }

  test("underwater: the Slowed application is refused", () => {
    expect(slowedAtTurnStart("underwater")).toBe(false);
  });

  test("zero-g: the Slowed application is refused", () => {
    expect(slowedAtTurnStart("zero_g")).toBe(false);
  });

  test("control: no environment set, the carrier is Slowed as usual", () => {
    expect(slowedAtTurnStart(undefined)).toBe(true);
  });
});
