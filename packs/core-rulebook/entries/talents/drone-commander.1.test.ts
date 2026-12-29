/**
 * Entry test — `t_drone_commander:1` (Drone Commander rank 1, "Shepherd").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_drone_commander.ranks[0], synergies[0]
 * detail): "Your Drone systems gain +5 HP. Additionally, gain the Shepherd Drone Protocol" /
 * "As a protocol, you may move one this drone up to 4 spaces if it is within Sensors." The +5
 * HP bonus is construction-lane compendium data, not an overlay concern.
 *
 * Mechanized (`LL0 DSL Primitives III`, P4): the Shepherd Drone Protocol converges on the
 * ALREADY-SHIPPED `move_self_toward_target` (P2) — `{who:"target", toward:"chosen", dist:4}`
 * on a `protocol`-activation action clause. `resolveActivate` threads `intent.target` (the
 * granted drone) and `intent.toward` (the player-chosen destination) onto the effect context;
 * `who:"target"` resolves to the ALLY, never the acting pilot. Distance capped at RAW's "up to
 * 4 spaces." "If it is within Sensors" is the clause's condition (`range_to` `max: "sensors"`,
 * `ll1-drones` 8.2), with the pilot itself refused as the target. The pilot here has Sensors 6.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ForcedMoveStep } from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, scriptedDiceSource, SEED_OVERLAY, type EffectsConfig } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_drone_commander:1";

function mech(id: string, pos: Combatant["pos"], opts: { kind?: Combatant["kind"]; pilotEffectIds?: string[] } = {}): Combatant {
  return {
    id,
    kind: opts.kind ?? "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, sensors: 6, weapons: [], ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}) },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("t_drone_commander:1 — Shepherd Drone Protocol moves the ALLY, not the acting pilot", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as a protocol-activation move_self_toward_target clause, gated on a target other than the pilot within its Sensors", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "protocol",
          condition: { op: "and", preds: [{ op: "not", pred: { op: "target_is", who: "self" } }, { op: "range_to", who: "target", relativeTo: "self", max: "sensors" }] },
          effect: [{ op: "move_self_toward_target", who: "target", toward: "chosen", dist: 4 }],
        },
      ],
    });
  });

  test("activating with target=drone + a chosen cell moves the DRONE up to 4 spaces; the pilot's own position is untouched", () => {
    const pilot = mech("P", squareCell(0, 0));
    const drone = mech("D", squareCell(5, 5), { kind: "drone" });
    const state = arena(pilot, drone);
    const intent: RequestActivate = { type: "request_activate", actor: "P", action: ENTITY_ID, target: "D", toward: { grid: "square", x: 8, y: 5 } };
    const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const move = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(move).toBeDefined();
    expect(move!.target).toBe("D");
    expect(move!.to).toEqual({ grid: "square", x: 8, y: 5 });
    // The drone travels (5,5)→(8,5): exactly 3 spaces, short of the authored "up to 4" ceiling.
    // TIGHTENED (`granted-movement-allowances` Phase 2.3) from `toBeLessThanOrEqual(4)`, which was
    // VACUOUS — it passed unconditionally both before this fix (when `distance` always echoed the
    // authored `dist:4` regardless of the real travel) AND under a deliberate corruption forcing
    // `distance` to `0` (verified live: forcing the emission to always return 0 left this file's
    // suite at 4 pass / 0 fail, since 0 <= 4 too) — a `<=` bound against a hardcoded ceiling can
    // never catch a wrong-but-small value. An exact `toBe(3)` is the smallest change that actually
    // pins the real travelled distance, discriminating both directions (too far AND too short).
    expect(move!.distance).toBe(3);
    expect(r.steps.some((s) => s.op === "forced_move" && (s as ForcedMoveStep).target === "P")).toBe(false);
  });

  test("without a chosen destination, the grant is an honest no-op (toward:\"chosen\" with no recorded cell)", () => {
    const pilot = mech("P", squareCell(0, 0));
    const drone = mech("D", squareCell(5, 5), { kind: "drone" });
    const state = arena(pilot, drone);
    const intent: RequestActivate = { type: "request_activate", actor: "P", action: ENTITY_ID, target: "D" };
    const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const move = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(move).toBeDefined();
    expect(move!.to).toBeNull();
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  test("out of Sensors: a drone 7 spaces from a Sensors-6 pilot is not moved, and the condition is reported unmet", () => {
    const state = arena(mech("P", squareCell(0, 0)), mech("D", squareCell(7, 0), { kind: "drone" }));
    const intent: RequestActivate = { type: "request_activate", actor: "P", action: ENTITY_ID, target: "D", toward: { grid: "square", x: 9, y: 0 } };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(r.warnings.some((w) => w.includes("condition unmet"))).toBe(true);
  });

  test("with no target the protocol does not move the pilot", () => {
    const state = arena(mech("P", squareCell(0, 0)), mech("D", squareCell(5, 5), { kind: "drone" }));
    const intent: RequestActivate = { type: "request_activate", actor: "P", action: ENTITY_ID, toward: { grid: "square", x: 2, y: 0 } };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("control: without the entity in the overlay, activating the (unregistered) action throws — honest degrade", () => {
    const pilot = mech("P", squareCell(0, 0));
    const drone = mech("D", squareCell(5, 5), { kind: "drone" });
    const state = arena(pilot, drone);
    const intent: RequestActivate = { type: "request_activate", actor: "P", action: ENTITY_ID, target: "D", toward: { grid: "square", x: 8, y: 5 } };
    expect(() => resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } })).toThrow();
  });
});
