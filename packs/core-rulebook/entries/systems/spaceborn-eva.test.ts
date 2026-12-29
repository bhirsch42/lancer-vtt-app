/**
 * Entry test — `ms_spaceborn_1` (Spaceborn EVA) and `t_spaceborn:1` (Home in the Void), Long Rim.
 *
 * RAW (`@massif/long-rim-data@1.2.2`): "All of your mechs that you build come with built-in EVA
 * capabilities ... As a quick action, you can shunt power into this component to fly 3 spaces and
 * take Heat equal to your mech's Size + 1".
 *
 * The carrier is real: an Everest spawned (`spawnEverest`) for a pilot holding Spaceborn 1, whose
 * integrated system lands in `base.equippedSystems`. Its Quick action, resolved, flies the mech for
 * one movement, adds 3 to its move budget and deals Size + 1 Heat to itself.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type EncounterState } from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { spawnEverest } from "../_helpers/spawn-mech";
import { loadEntry } from "../_helpers/test-helpers";

const SYSTEM_ID = "ms_spaceborn_1";
const overlay = { ...SEED_OVERLAY, [SYSTEM_ID]: loadEntry(SYSTEM_ID), "t_spaceborn:1": loadEntry("t_spaceborn:1") };

/** The spawned Everest, placed and taking its turn. */
function acting(talents: Record<string, number>): EncounterState {
  const mech = { ...spawnEverest({ id: "fox", talents }), pos: squareCell(0, 0) };
  const s = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: mech })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "fox" })).state;
}

describe("ms_spaceborn_1 — Spaceborn 1's EVA system", () => {
  test("Spaceborn 1 integrates the system into base.equippedSystems, the carrier its clauses gather from", () => {
    const state = acting({ t_spaceborn: 1 });
    expect(state.combatants.fox!.base.equippedSystems?.map((s) => s.id)).toContain(SYSTEM_ID);
    expect(verifyEntryCarrier({ state, combatantId: "fox", entryId: SYSTEM_ID })).toMatchObject({ ok: true });
  });

  test("control: a pilot without the talent carries no such system", () => {
    expect(acting({}).combatants.fox!.base.equippedSystems?.map((s) => s.id) ?? []).not.toContain(SYSTEM_ID);
  });

  test("the Quick action: Flying for one movement, +3 move budget, and Size + 1 Heat to self", () => {
    const state = acting({ t_spaceborn: 1 });
    const intent: RequestActivate = { type: "request_activate", actor: "fox", action: SYSTEM_ID };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const after = unwrap(applyEncounter(state, r.command)).state;
    const fox = after.combatants.fox!;
    expect(fox.statuses.find((s) => s.name === "Flying")?.expiry).toEqual({ kind: "movement" });
    expect(fox.current.heat).toBe(state.combatants.fox!.base.size + 1);
    const move = (s: EncounterState) => (s.activation.turn.phase === "acting" ? s.activation.turn.budget.move : NaN);
    expect(move(after)).toBe(move(state) + 3);
  });
});
