/**
 * **CHARACTERIZATION — which losses fire `on_status_lost`** (`event-engine-lifecycle` 1.3, 4.3).
 * Status-lost is raised for every removal with a `reason` (D5, D7): `expired` when a status's own
 * duration ends it (a cleanup listener, a `while_status` tie), `removed` when anything else does (a
 * GM's `remove_status`, an effect's `remove_status` atom).
 *
 * Two shipped entries depend on the reason. Pause Engine Shield Stuns its carrier when the shield
 * wears off at the start of the Bastion's next turn (Core p.292); a GM clearing the shield early
 * must not Stun. Stay of Execution's lost clause has the same shape. Both match `reason: "expired"`.
 * The probe below matches no reason, so it fires on every loss; until 4.3 only expiry raised
 * status-lost and it fired on none of the others (BC-056).
 *
 * Red witness (2026-10-11, at 1.3): firing lost handlers from `refereeCommand`'s `remove_status`
 * case turned the GM-removal row red. At 4.3: dropping the reason match from Pause Engine Shield
 * turns the GM-removal row's Stun on.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import type { DiceSource } from "../dice";
import { parseOverlayEntry, SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "./effects";
import { refereeCommand } from "./referee/refereeCommand";
import { refereeIntent } from "./referee/refereeIntent";

const GM = "gm";
const SHIELD = "Pause Engine Shield";
const PROBE = "Probe Lost";
const ANCHOR = "Probe Anchor";

function shipped(id: string): OverlayEntry {
  const gated = parseOverlayEntry(JSON.parse(readFileSync(join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay", `${id}.json`), "utf8")) as unknown);
  if (!gated.success) throw new Error(`shipped entry ${id} failed the schema gate: ${gated.error.message}`);
  return gated.data;
}

/** A status whose loss marks `probe:lost` on its carrier. */
const PROBE_ENTRY: OverlayEntry = { id: PROBE, effects: [{ kind: "triggered", on: "status", match: { family: "status", change: "lost" }, effect: [{ op: "add_resource", key: "probe:lost", delta: 1, target: "self" }] }] };
/** An action that strips the probe off its user. */
const STRIP: OverlayEntry = { id: "probe_strip", effects: [{ kind: "action", activation: "quick", effect: [{ op: "remove_status", status: PROBE, target: "self" }] }] };
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [SHIELD]: shipped("pause-engine-shield"), [PROBE]: PROBE_ENTRY, [STRIP.id]: STRIP };

/** `B` carries the shield (its own, to the start of its next turn) and the probe (to the same edge); `X` acts first. */
function arena(probeExpiry: Combatant["statuses"][number]["expiry"] = { kind: "turn", edge: "start", who: "target" }): EncounterState {
  const unit = (id: string, x: number, statuses: Combatant["statuses"]): Combatant => ({
    id,
    kind: "mech",
    name: id,
    pos: squareCell(x, 2),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, maxStructure: 4, maxStress: 4, allegiance: "pc", weapons: [], equippedSystems: [{ id: STRIP.id, instanceId: `system:${STRIP.id}`, name: STRIP.id }] },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses,
  });
  const statuses: Combatant["statuses"] = [
    { name: SHIELD, expiry: { kind: "turn", edge: "start", who: "source" }, source: "B", appliedTurn: 1 },
    { name: PROBE, expiry: probeExpiry, appliedTurn: 1 },
    { name: ANCHOR, expiry: { kind: "until_removed" } },
  ];
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of [unit("B", 2, statuses), unit("X", 6, [])]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return { ...s, activation: { ...s.activation, round: 1, activeSide: "pc", turnOrdinal: 2 } };
}

const TOP_FACE: DiceSource = { roll: (sides) => sides };
const ctx = { actorId: GM, dice: TOP_FACE, overlay: OVERLAY };

function command(state: EncounterState, c: Parameters<typeof refereeCommand>[1]): EncounterState {
  const plan = refereeCommand(state, c, ctx);
  expect(plan.rejection).toBeUndefined();
  return plan.finalState;
}

/** What `B` holds afterwards: whether each status is still on, whether it was Stunned and whether the probe fired. */
function outcome(state: EncounterState) {
  const b = state.combatants["B"]!;
  const has = (name: string) => b.statuses.some((s) => s.name === name);
  return { shield: has(SHIELD), probe: has(PROBE), stunned: has("Stunned"), probeFired: (b.current.resources?.["probe:lost"] ?? 0) > 0 };
}

describe("CHARACTERIZATION: status-lost fires on every loss, and an expired-only clause on expiry alone", () => {
  test("expiry: the shield and the probe wear off at B's turn start; the Stun lands and the probe fires", () => {
    expect(outcome(command(arena(), { type: "activate_unit", actorId: GM, combatantId: "B" }))).toEqual({ shield: false, probe: false, stunned: true, probeFired: true });
  });

  test("a GM's remove_status: the shield's expired-only Stun does not land; the probe, matching any loss, fires", () => {
    let s = command(arena(), { type: "remove_status", actorId: GM, combatantId: "B", status: SHIELD });
    s = command(s, { type: "remove_status", actorId: GM, combatantId: "B", status: PROBE });
    expect(outcome(s)).toEqual({ shield: false, probe: false, stunned: false, probeFired: true });
  });

  test("an effect's remove_status atom takes the probe off, and the probe fires", () => {
    // The probe lasts until removed here, so B's turn start leaves it on for the strip action.
    const active = command(arena({ kind: "until_removed" }), { type: "activate_unit", actorId: GM, combatantId: "B" });
    expect(outcome(active)).toMatchObject({ probe: true, probeFired: false });
    const intent: RequestActivate = { type: "request_activate", actor: "B", action: `${STRIP.id}:0` };
    const plan = refereeIntent(active, intent, { ...ctx, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    expect(outcome(plan.finalState)).toMatchObject({ probe: false, probeFired: true });
  });

  test("the while_status tie takes the probe off when its anchor goes, and the probe fires", () => {
    const s = command(arena({ kind: "while_status", status: ANCHOR }), { type: "remove_status", actorId: GM, combatantId: "B", status: ANCHOR });
    expect(outcome(s)).toEqual({ shield: true, probe: false, stunned: false, probeFired: true });
  });
});

describe("a source destroyed in play: its source-turn statuses end and fire their lost clauses (4.3)", () => {
  test("B destroys X, the source of B's probe; the probe ends with reason expired and fires", () => {
    const GUN = { id: "w_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };
    const EXPIRED_PROBE: OverlayEntry = { id: PROBE, effects: [{ kind: "triggered", on: "status", match: { family: "status", change: "lost", reason: "expired" }, effect: [{ op: "add_resource", key: "probe:lost", delta: 1, target: "self" }] }] };
    const b: Combatant = {
      id: "B", kind: "mech", name: "B", pos: squareCell(2, 2),
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, maxStructure: 4, maxStress: 4, attackBonus: 0, allegiance: "pc", weapons: [GUN] },
      current: { hp: 20, heat: 0, structure: 4, stress: 4 },
      statuses: [{ name: PROBE, expiry: { kind: "turn", edge: "start", who: "source" }, source: "X", appliedTurn: 0 }],
    };
    const x: Combatant = { id: "X", kind: "npc", name: "X", pos: squareCell(5, 2), base: { maxHp: 1, armor: 0, evasion: 1, edef: 1, speed: 4, size: 1, allegiance: "npc", maxStructure: 1, maxStress: 1 }, current: { hp: 1, heat: 0, structure: 1, stress: 1 }, statuses: [] };
    let s = emptyEncounter("enc", "Arena", "2d-square");
    for (const c of [b, x]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
    s = unwrap(applyEncounter({ ...s, activation: { ...s.activation, round: 1, activeSide: "pc" } }, { type: "activate_unit", actorId: GM, combatantId: "B" })).state;
    const plan = refereeIntent(s, { type: "request_attack", attacker: "B", target: { kind: "unit", id: "X" }, weapon: GUN.id, accuracy: 0 }, { ...ctx, overlay: { ...OVERLAY, [PROBE]: EXPIRED_PROBE }, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants.X?.statuses.some((st) => st.name === "Destroyed") ?? true).toBe(true);
    expect(outcome(plan.finalState)).toMatchObject({ probe: false, probeFired: true });
  });
});
