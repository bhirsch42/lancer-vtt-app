/**
 * Entry test — `ms_argonaut_shield`, Quick action: "Choose a character adjacent to you, giving them
 * Resistance to all damage; however, you take half of the damage your target would take before
 * calculating Armor and Resistance." Plants the `Argonaut Shield` status marker on the chosen ally,
 * `partner: "self"` (the Drake).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

function combatant(id: string, opts: { pos?: Cell } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
    ...(opts.pos !== undefined ? { pos: opts.pos } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("ms_argonaut_shield — quick action plants the Argonaut Shield marker, partner: self", () => {
  const shipped = loadEntry("ms_argonaut_shield");

  test("the shipped entry schema-validates and is the quick-action plant", () => {
    expect(shipped).toEqual({
      id: "ms_argonaut_shield",
      effects: [
        { kind: "action", activation: "quick", condition: { op: "adjacent_to", who: "self", relativeTo: "target" }, effect: [{ op: "add_status", status: "Argonaut Shield", until: { kind: "until_removed" }, target: "target", partner: "self" }] },
      ],
    });
  });

  test("activating plants Argonaut Shield on the target, partnered to the Drake", () => {
    const state = arena(combatant("A", { pos: squareCell(0, 0) }), combatant("B", { pos: squareCell(1, 0) }));
    const overlay = { ...SEED_OVERLAY, ms_argonaut_shield: shipped };
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "ms_argonaut_shield", target: "B" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([
      { op: "status_add", target: "B", status: "Argonaut Shield", expiry: { kind: "until_removed" }, source: "A", partner: "A" },
    ]);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.statuses).toEqual([{ name: "Argonaut Shield", expiry: { kind: "until_removed" }, source: "A", partner: "A" }]);
  });
});
