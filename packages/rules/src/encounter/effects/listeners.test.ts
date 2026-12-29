/**
 * `listenersFor` (`decisions/0212` item 5): the gatherers walked in the canonical order, re-derived
 * from the state it is handed, so a status's listeners leave with the status.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { gatherHandlersAt, SEED_OVERLAY, type LoadedOverlay, type TriggeredEffect } from ".";
import { listenersFor } from "./listeners";

const clause = (on: TriggeredEffect["on"], label: string): TriggeredEffect => ({ kind: "triggered", on, effect: [{ op: "add_status", status: label, target: "self" }] });

const overlay: LoadedOverlay = {
  ...SEED_OVERLAY,
  "Lis Status": { id: "Lis Status", effects: [clause("start_turn", "status"), clause("attack", "status")] },
  lis_pilot: { id: "lis_pilot", effects: [clause("start_turn", "pilot"), clause("attack", "pilot")] },
  lis_sys: { id: "lis_sys", effects: [clause("start_turn", "system"), clause("attack", "system")] },
  w_lis: { id: "w_lis", effects: [clause("attack", "weapon")] },
};

function carrier(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", pilotEffectIds: ["lis_pilot"], equippedSystems: [{ id: "lis_sys", instanceId: "system:lis", name: "lis_sys" }] },
    current: { hp: 20, heat: 0 },
    statuses: [{ name: "Lis Status", expiry: { kind: "until_removed" } }],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const labels = (hs: { source: string; effect: TriggeredEffect }[]) => hs.map((h) => `${h.source}:${h.effect.effect[0]!.op === "add_status" ? h.effect.effect[0]!.status : "?"}`);

describe("listenersFor", () => {
  test("one carrier: pilot, status, system; the same listeners the lifecycle gather finds, in the canonical order", () => {
    const state = arena(carrier("A"));
    const canonical = listenersFor({ event: { kind: "family", family: "start_turn", subject: "A" }, state, overlay });
    expect(labels(canonical)).toEqual(["A:pilot", "A:status", "A:system"]);
    // The lifecycle fire site's own gather (its override until Phase 6): status first.
    expect(labels(gatherHandlersAt({ state, carrierId: "A", overlay, family: "start_turn" }))).toEqual(["A:status", "A:pilot", "A:system"]);
  });

  test("an attack: the subject's listeners, then the actor's, the weapon vector first and the actor's alone", () => {
    const state = arena(carrier("A"), carrier("B"));
    const hs = listenersFor({ event: { kind: "family", family: "attack", subject: "B", actor: "A" }, state, overlay, weapon: { id: "w_lis" } });
    expect(labels(hs)).toEqual(["B:pilot", "B:status", "B:system", "A:weapon", "A:pilot", "A:status", "A:system"]);
  });

  test("re-derived from state: a status removed takes its listener with it", () => {
    const state = arena({ ...carrier("A"), statuses: [] });
    expect(labels(listenersFor({ event: { kind: "family", family: "start_turn", subject: "A" }, state, overlay }))).toEqual(["A:pilot", "A:system"]);
  });
});
