/**
 * `system_carried_effect_gather`. Proves the `gatherSystemHandlers` vector
 * (`effects/loader.ts`) wired into `resolveLifecycleTrigger` (`resolve.ts`) against a **REAL
 * `spawnMech`'d combatant**, not a `pilotEffectIds` fixture hack — a `pilotEffectIds`-injection
 * shortcut for a system carrier is precisely how `ms_type_i_flight_system` shipped a false clear.
 *
 * Without it, a mech-SYSTEM-carried `triggered` clause has NO gather path outside the
 * `force_save` carrier-self fold (`gatherSystemModifiers`'s one wired consumer) — every
 * lifecycle/handler fire site gathered only status- and pilot/frame-borne handlers. This file
 * spawns a real Everest through the real compendium with a real, simple passive system
 * (`ms_custom_paint_job` — the SAME system `spawnMech`'s own `equippedSystems`-freeze test
 * uses, `spawn.test.ts`) equipped via its loadout's `systems` field (never `pilotEffectIds`),
 * authors a TEST-ONLY overlay entry against that real system id with a `turn_end` triggered
 * clause (mirroring `ms_type_i_flight_system`'s own real demand shape — a lifecycle add_heat —
 * without touching the pack: `ms_custom_paint_job` itself carries no such clause in the shipped
 * pack, this is a synthetic overlay layered on top for the test), and proves the clause fires
 * through `resolveLifecycleTrigger` end to end.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { scriptedDiceSource } from "../dice";
import { spawnMech } from "./spawn";
import { resolveLifecycleTrigger, diceInputSource } from "./resolve";
import { loadOverlay, gatherSystemHandlers, type LoadedOverlay } from "./effects";

const GM = "gm";
const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
// A real, simple, passive core-rulebook system — the SAME id `spawn.test.ts`'s own
// `equippedSystems`-freeze proof uses. Carries no `turn_end` clause in the real pack; this
// file layers a synthetic test-only overlay entry on top of it (never touching the pack).
const PAINT_JOB = "ms_custom_paint_job";

/** An Everest whose loadout equips `systemId` — via the REAL loadout `systems` field, never `pilotEffectIds`. */
function everestWithSystem(systemId: string): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Everest One",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [systemId] }],
      },
    ],
    owner: "actor-1",
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

/** Spawn the real Everest+Paint-Job combatant, or throw (test setup, not the thing under test). */
function realSystemCarrier(id: string): Combatant {
  const r = spawnMech({ combatantId: id, pilotData: everestWithSystem(PAINT_JOB), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn setup failed: ${r.error}`);
  return r.value;
}

// Mirrors `ms_type_i_flight_system`'s own real demand shape (a `turn_end` `add_heat` clause) —
// authored here as a synthetic overlay entry keyed on the REAL `ms_custom_paint_job` id, so the
// only thing under test is the gather+fire PATH, not pack content (the pack re-author is a
// separate, later windowed session).
const SYSTEM_TURN_END_OVERLAY: LoadedOverlay = loadOverlay([
  { id: PAINT_JOB, effects: [{ kind: "triggered", on: "end_turn", effect: [{ op: "add_heat", amount: 1 }] }] },
]);

describe("gatherSystemHandlers (LL0 DSL Primitives IV, P1(a), system_carried_effect_gather)", () => {
  test("the system really lives in equippedSystems, NOT pilotEffectIds (the reachability convention this test itself must honor)", () => {
    const c = realSystemCarrier("atk");
    expect(c.base.equippedSystems?.map((s) => s.id)).toContain(PAINT_JOB);
    expect(c.base.pilotEffectIds ?? []).not.toContain(PAINT_JOB);
  });

  test("gatherSystemHandlers itself finds the real carrier's turn_end handler", () => {
    const c = realSystemCarrier("atk");
    const state = arena(c);
    const handlers = gatherSystemHandlers({ state, carrierId: c.id, overlay: SYSTEM_TURN_END_OVERLAY, family: "end_turn" });
    expect(handlers).toHaveLength(1);
    expect(handlers[0]?.source).toBe(c.id);
    expect(handlers[0]?.effect.on).toBe("end_turn");
  });

  test("gatherSystemHandlers finds nothing at an unrelated family (start_turn) — family-parameterized, not a blanket match", () => {
    const c = realSystemCarrier("atk");
    const state = arena(c);
    const handlers = gatherSystemHandlers({ state, carrierId: c.id, overlay: SYSTEM_TURN_END_OVERLAY, family: "start_turn" });
    expect(handlers).toHaveLength(0);
  });

  test("a REAL spawnMech'd system's turn_end clause fires end-to-end through resolveLifecycleTrigger", () => {
    const c = realSystemCarrier("atk");
    const state = arena(c);
    const fired = resolveLifecycleTrigger({
      state,
      point: "turn_end",
      carriers: [c.id],
      input: diceInputSource(scriptedDiceSource([])),
      overlay: SYSTEM_TURN_END_OVERLAY,
      actorId: GM,
    });
    expect(fired).not.toBeNull();
    expect(fired?.steps).toEqual([{ op: "heat_delta", target: c.id, delta: 1 }]);
  });

  test("a DESTROYED system's turn_end clause does NOT fire (system-trauma-destruction parity, mirrors gatherSystemModifiers's own destroyed-skip)", () => {
    const c = realSystemCarrier("atk");
    const instanceId = c.base.equippedSystems![0]!.instanceId;
    const destroyed: Combatant = { ...c, current: { ...c.current, resources: { [`destroyed:${instanceId}`]: 1 } } };
    const state = arena(destroyed);
    const fired = resolveLifecycleTrigger({
      state,
      point: "turn_end",
      carriers: [destroyed.id],
      input: diceInputSource(scriptedDiceSource([])),
      overlay: SYSTEM_TURN_END_OVERLAY,
      actorId: GM,
    });
    expect(fired).toBeNull();
  });

  test("without SYSTEM_TURN_END_OVERLAY (the seed/pack overlay, which carries no such clause on ms_custom_paint_job), nothing fires — the gather vector doesn't invent content", () => {
    const c = realSystemCarrier("atk");
    const state = arena(c);
    const fired = resolveLifecycleTrigger({
      state,
      point: "turn_end",
      carriers: [c.id],
      input: diceInputSource(scriptedDiceSource([])),
      // default overlay (SEED_OVERLAY) — no synthetic clause layered on.
      actorId: GM,
    });
    expect(fired).toBeNull();
  });
});
