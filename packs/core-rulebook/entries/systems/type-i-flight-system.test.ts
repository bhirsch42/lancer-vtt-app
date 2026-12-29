/**
 * Entry test — `ms_type_i_flight_system`: "You may choose to count any and all of your movement as
 * flying; however, you take Size +1 Heat at the end of any of your turns in which you fly this
 * way." Two pieces:
 *   - **The election:** a free `action` (RAW prints no Protocol tag) that stamps `Flying` on self until the start of its next turn, with a
 *     literal `sourceOverride: "ms_type_i_flight_system"`. The compendium record has no
 *     `actions[]`, so the row reaches the bar only through the enumerate-time union
 *     (`packages/rules/src/encounter/actionRegistryOverlayMint.test.ts` proves the real-spawn mint).
 *   - **The heat cost:** a `turn_end` trigger gated `has_status(self, "Flying", source: { id:
 *     "ms_type_i_flight_system" })`, a literal comparison (`has_status` with `source: "carrier"` can't tell the
 *     sources apart; see `predicate.ts`). A mech flying off an RBJJ Boost holds a `Flying` sourced
 *     to itself and takes no heat: the provenance negative below, and
 *     `packages/rules/src/encounter/typeIFlightElection.test.ts` with a real spawn.
 *
 * **Reachability** (`decisions/0083`): the fixture carries the entry in `base.equippedSystems`, in
 * the shape `freezeSystems` produces (`{id, instanceId, name}`), never `pilotEffectIds` (an
 * injection once passed this test while a real carrier couldn't reach the clause), and
 * `verifyEntryCarrier` checks that. The pack has no `@lancer-vtt/compendium` dependency, so
 * `resolve.systemCarriedGather.test.ts` proves a real `spawnMech`'d system fires its `turn_end`
 * clause.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import {
  diceInputSource,
  gatherActions,
  resolveLifecycleTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
  verifyEntryCarrier,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_type_i_flight_system";
const SYSTEM_NAME = "Type-I Flight System";

/**
 * A combatant carrying the Type-I Flight System WHERE IT REALLY LIVES — `base.equippedSystems`,
 * the exact shape `spawn.ts`'s `freezeSystems` produces for a loadout-equipped system. NEVER
 * `pilotEffectIds` (the false-clear shape this entry's own history warns about).
 *
 * **`flyingSource`** — when `flying` is true, the carried `Flying`
 * instance's `StatusInstance.source` is stamped to this value, mirroring what a real
 * `add_status`/`sourceOverride` would produce. Pass `ENTITY_ID` to simulate a Type-I-elected
 * Flying (the heat clause's `has_status` with `source: { id }` should fire); pass any OTHER value (e.g. a
 * combatant id, simulating an RBJJ-Boost self-stamped grant) to simulate a differently-sourced
 * Flying (the heat clause should NOT fire) — the discriminating negative this provenance fix
 * exists to prove. Omitting it entirely (`undefined`) simulates a source-less instance (a GM
 * manual apply), which also must not charge Type-I's heat.
 */
function flightSystemCarrier(
  id: string,
  size: number,
  opts: { flying?: boolean; flyingSource?: string; destroyed?: boolean } = {},
): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 12,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size,
      attackBonus: 0,
      weapons: [],
      equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: SYSTEM_NAME }],
    },
    current: {
      hp: 10,
      heat: 0,
      ...(opts.destroyed ? { resources: { "destroyed:system:0": 1 } } : {}),
    },
    statuses: opts.flying
      ? [{ name: "Flying", expiry: { kind: "until_removed" }, ...(opts.flyingSource !== undefined ? { source: opts.flyingSource } : {}) }]
      : [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("ms_type_i_flight_system — turn_end Size-scaled heat while Flying", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as a turn_end/Flying-gated stat-scaled add_heat clause PLUS a free election clause", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "end_turn",
          condition: { op: "has_status", who: "self", status: "Flying", source: { id: ENTITY_ID } },
          effect: [{ op: "add_heat", amount: { stat: "size", add: 1 }, target: "self" }],
        },
        {
          kind: "action",
          activation: "free",
          effect: [
            {
              op: "add_status",
              status: "Flying",
              target: "self",
              sourceOverride: ENTITY_ID,
              until: { kind: "turn", edge: "start", who: "target" },
            },
          ],
        },
      ],
    });
  });

  test("the election clause is the entry's ONLY action clause, so its composite id is `ms_type_i_flight_system:0` (decisions/0123's :N grammar — the entry has zero actions[]/deployables[], so :0 is free)", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const bareGathered = gatherActions({ ownerId: "A", entityId: ENTITY_ID, overlay });
    expect(bareGathered).toHaveLength(1);
    const indexed = gatherActions({ ownerId: "A", entityId: `${ENTITY_ID}:0`, overlay });
    expect(indexed).toHaveLength(1);
    expect(indexed[0]?.effect.activation).toBe("free");
    expect(indexed[0]?.effect.effect).toEqual([
      { op: "add_status", status: "Flying", target: "self", sourceOverride: ENTITY_ID, until: { kind: "turn", edge: "start", who: "target" } },
    ]);
    // The offset pin: a second, out-of-range index resolves to nothing (there is exactly one action clause).
    expect(gatherActions({ ownerId: "A", entityId: `${ENTITY_ID}:1`, overlay })).toEqual([]);
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const c = flightSystemCarrier("A", 2, { flying: true });
    const state = arena(c);
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("control: the exact false-clear shape (pilotEffectIds injection) is REJECTED by verifyEntryCarrier — the mistake this entry's history warns against", () => {
    const hacked: Combatant = {
      id: "A",
      kind: "mech",
      name: "A",
      base: {
        allegiance: "pc",
        maxHp: 10,
        maxHeat: 12,
        armor: 0,
        evasion: 8,
        edef: 8,
        speed: 4,
        size: 2,
        attackBonus: 0,
        weapons: [],
        pilotEffectIds: [ENTITY_ID],
      },
      current: { hp: 10, heat: 0 },
      statuses: [{ name: "Flying", expiry: { kind: "until_removed" } }],
    };
    const state = arena(hacked);
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.reason).toContain("pilotEffectIds-hack shape that let ms_type_i_flight_system ship a false clear");
    }
  });

  test("Flying carrier, Size 2, REAL equippedSystems fixture, Type-I-sourced Flying: turn_end takes Size+1 = 3 heat, fired through resolveLifecycleTrigger", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const c = flightSystemCarrier("A", 2, { flying: true, flyingSource: ENTITY_ID });
    const state = arena(c);
    const fired = resolveLifecycleTrigger({ state, point: "turn_end", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_end to fire");
    expect(fired.steps).toContainEqual({ op: "heat_delta", target: "A", delta: 3 });
    const applied = unwrap(applyEncounter(state, fired.command));
    expect(applied.state.combatants.A!.current.heat).toBe(3);
  });

  test("Flying carrier, Size 1 vs Size 3, both Type-I-sourced: the SAME authored entry produces DIFFERENT heat per wielder (2 vs 4)", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(
      flightSystemCarrier("A", 1, { flying: true, flyingSource: ENTITY_ID }),
      flightSystemCarrier("B", 3, { flying: true, flyingSource: ENTITY_ID }),
    );
    const fired = resolveLifecycleTrigger({ state, point: "turn_end", carriers: ["A", "B"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_end to fire");
    expect(fired.steps).toContainEqual({ op: "heat_delta", target: "A", delta: 2 });
    expect(fired.steps).toContainEqual({ op: "heat_delta", target: "B", delta: 4 });
  });

  test("control: carrier NOT Flying takes no heat at turn_end", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(flightSystemCarrier("A", 2, { flying: false }));
    const fired = resolveLifecycleTrigger({ state, point: "turn_end", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    expect(fired === null || fired.steps.every((s) => s.op !== "heat_delta")).toBe(true);
  });

  // The provenance gate's discriminating negative: a carrier that is Flying, but NOT because Type-I granted it (e.g. an RBJJ Boost, whose
  // own `add_status` clause was never changed and still self-stamps `source` as the carrier's
  // own combatant id). Under the OLD bare `has_status(self,"Flying")` gate this would incorrectly
  // fire; under the new `has_status` with `source: { id }` literal-id gate it must not.
  test("PROVENANCE NEGATIVE: Flying carrier whose Flying is sourced to itself (an RBJJ-Boost-shaped grant, not Type-I's) takes NO heat at turn_end", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // Mirrors what a real RBJJ Boost grant produces: `add_status`'s auto-stamp sets `source` to
    // the acting combatant itself (`selfId(ctx)`) — RBJJ's own clause carries no `sourceOverride`.
    const c = flightSystemCarrier("A", 2, { flying: true, flyingSource: "A" });
    const state = arena(c);
    const fired = resolveLifecycleTrigger({ state, point: "turn_end", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    expect(fired === null || fired.steps.every((s) => s.op !== "heat_delta")).toBe(true);
  });

  // Same shape, a source-less instance (a GM-applied Flying with no `source` stamped at all) —
  // the other honest-absence case `has_status` with `source: { id }` must also refuse.
  test("PROVENANCE NEGATIVE: Flying carrier with a source-less instance (GM-applied) takes NO heat at turn_end", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const c = flightSystemCarrier("A", 2, { flying: true }); // flyingSource omitted → no `source` field at all
    const state = arena(c);
    const fired = resolveLifecycleTrigger({ state, point: "turn_end", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    expect(fired === null || fired.steps.every((s) => s.op !== "heat_delta")).toBe(true);
  });

  test("control: a DESTROYED system's turn_end clause does not fire (system-trauma-destruction parity)", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(flightSystemCarrier("A", 2, { flying: true, destroyed: true }));
    const fired = resolveLifecycleTrigger({ state, point: "turn_end", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    expect(fired).toBeNull();
  });

  test("control: without the entity in the overlay, turn_end fires nothing (honest degrade)", () => {
    const state = arena(flightSystemCarrier("A", 2, { flying: true }));
    const fired = resolveLifecycleTrigger({ state, point: "turn_end", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay: SEED_OVERLAY });
    expect(fired === null || fired.steps.every((s) => s.op !== "heat_delta")).toBe(true);
  });
});
