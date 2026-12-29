/**
 * Entry test — `t_leader:1` (Field Commander rank 1 "Issue Order", migrated from
 * seedEntries.ts's ISSUE_ORDER_ACTION const — `sidecar-runtime-loading` Phase 2).
 *
 * RAW (reference/lancer-data/lib/talents.json t_leader, rank 1, actions[0].detail): "1/turn,
 * on your turn as a free action, you may issue an order to an allied PC you can
 * communicate with... give them a Leadership Die." Modeled as a `free` action granting
 * the target ONE `leadership_die` resource + the Leadership Die marker status
 * (`until_removed`).
 *
 * **The gather mechanism**: talent-rank pilot-effect actions are gathered the SAME way a
 * gear-granted action is — `gatherActions({ ownerId, entityId, overlay })` — the id
 * `t_leader:1` is a real granted-action id `resolveActivate` looks up directly (a pilot
 * effect action is activated by naming its id, same as any other granted action). The
 * sidecar filesystem swaps the id's `:` for `-` (`t_tactician:1`'s entry test precedent).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_leader:1";

function combatant(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("t_leader:1 — Issue Order grants a Leadership Die (pilot-effect action)", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped sidecar entry schema-validates and is the free-action grant", () => {
    expect(shipped).toEqual({
      id: "t_leader:1",
      effects: [
        {
          kind: "action",
          activation: "free",
          limitedUses: { max: 3, pool: "t_leader" },
          effect: [
            { op: "add_resource", key: "leadership_die", delta: 1, target: "target" },
            { op: "add_status", status: "Leadership Die", until: { kind: "until_removed" }, target: "target" },
          ],
        },
      ],
    });
  });

  test("activating grants the ally +1 leadership_die and the Leadership Die marker", () => {
    const state = arena(combatant("A"), combatant("B"));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([
      { op: "resource_delta", target: "B", key: "leadership_die", delta: 1 },
      { op: "status_add", target: "B", status: "Leadership Die", expiry: { kind: "until_removed" }, source: "A" },
    ]);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.resources?.leadership_die).toBe(1);
    expect(applied.combatants.B!.statuses.some((s) => s.name === "Leadership Die")).toBe(true);
  });
});
