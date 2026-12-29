/**
 * **Every event carries a cause, rooted in a declaration** (kernel 4.1 and 4.3, `decisions/0212`
 * items 1 and 8). Each scenario runs an intent through `refereeIntent` with a loop the test holds,
 * then walks the log: the first event is the intent's `action_declared`, the only root, and every
 * other event's cause names an event that landed before it. Each scenario also checks that the fire
 * site it exercises raised into the intent's loop rather than one of its own. The to-hit lane's
 * attempt, rolls and outcome land there too (`event-engine-to-hit` Phase 1).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate, type RequestAttack } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "../effects";
import type { Happened, KernelEvent } from "../events/loop";
import { createIntentLoop, refereeIntent, type GenericResolutionIntent } from "./refereeIntent";

const GM = "gm";
const gun: WeaponProfile = { id: "w_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };

function unit(id: string, x: number, opts: { npc?: boolean; base?: Partial<Combatant["base"]>; hp?: number } = {}): Combatant {
  return {
    id,
    kind: opts.npc ? "npc" : "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 1, edef: 1, speed: 4, size: 1, attackBonus: 0, allegiance: opts.npc ? "npc" : "pc", weapons: [gun], ...opts.base },
    current: { hp: opts.hp ?? 20, heat: 0 },
    statuses: [],
    pos: squareCell(x, 0),
  };
}

function arena(cs: Combatant[], activate: string): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: activate })).state;
}

/** Run `intent` to a resolved plan with a loop the test holds; return the loop's log. */
function run(state: EncounterState, intent: GenericResolutionIntent, given: { overlay: LoadedOverlay; dice: number[] }): readonly Happened[] {
  const { overlay, dice } = given;
  const intentLoop = createIntentLoop(intent, scriptedDiceSource(dice));
  const plan = refereeIntent(state, intent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [], intentLoop });
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return intentLoop.loop.log;
}

/** The tree invariants: one root, the declaration, first; every cause names an earlier event. */
function expectRootedTree(log: readonly Happened[]): void {
  expect(log[0]?.event.kind).toBe("action_declared");
  const seen = new Set<string>();
  for (const h of log) {
    if (h !== log[0]) expect({ id: h.id, cause: h.cause === null ? "orphan" : seen.has(h.cause.event) ? "earlier" : "unknown" }).toEqual({ id: h.id, cause: "earlier" });
    seen.add(h.id);
  }
  expect(log[0]!.cause).toBeNull();
}

function label(e: KernelEvent): string {
  switch (e.kind) {
    case "family":
      return e.family;
    case "cost":
      return `cost:${e.cost.kind}`;
    case "action_declared":
      return `declared:${e.actor}`;
    case "roll":
      return `roll:${e.purpose.kind}`;
    case "attack_outcome":
      return `outcome:${e.verdict}`;
    default:
      return e.kind;
  }
}

/** The chain of causes from `h` back to the root, as labels. */
function ancestry(log: readonly Happened[], h: Happened): string[] {
  const byId = new Map(log.map((x) => [x.id, x]));
  const out: string[] = [];
  for (let cur: Happened | undefined = h; cur !== undefined; cur = cur.cause !== null ? byId.get(cur.cause.event) : undefined) out.push(label(cur.event));
  return out;
}

describe("the cause tree", () => {
  test("an attack: declared fire, resolved fire and a cost all descend from the declaration", () => {
    const CASE = "ms_tree_case";
    const RIDER: OverlayEntry = { id: "tree_rider", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [] }] };
    const overlay: LoadedOverlay = {
      ...SEED_OVERLAY,
      [RIDER.id]: RIDER,
      [CASE]: { id: CASE, effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: [{ op: "expend_charges", items: [CASE], count: 1 }] }] },
    };
    const a = unit("A", 0, { base: { pilotEffectIds: [RIDER.id], equippedSystems: [{ id: CASE, instanceId: "s:0", name: "Case" }], affordances: [{ key: CASE, source: { kind: "effect", entityId: CASE }, limited: { max: 6, pool: CASE } }] } });
    const log = run(arena([a, unit("B", 3, { npc: true })], "A"), { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: gun.id, accuracy: 0 }, { overlay, dice: [10, 3] });
    expectRootedTree(log);
    expect(log.map((h) => label(h.event))).toEqual(["declared:A", "attack", "cost:expend_charges", "attack_attempt", "roll:attack", "outcome:hit", "roll:damage", "damage_packet", "attack", "cost:action_points", "attack_resolved"]);
    expect(log[0]!.event).toEqual({ kind: "action_declared", actor: "A", action: "skirmish", isReaction: false, targets: ["B"] });
    expect(ancestry(log, log[2]!)).toEqual(["cost:expend_charges", "attack", "declared:A"]);
    // The hit's damage packet is caused by the outcome that dealt it (event-engine-damage D1).
    expect(ancestry(log, log[7]!)).toEqual(["damage_packet", "outcome:hit", "attack_attempt", "declared:A"]);
  });

  test("a forced attack: the swing back opens its own declaration, descended from the triggering one", () => {
    const BACK: OverlayEntry = { id: "tree_swing_back", effects: [{ kind: "triggered", on: "damage", match: { family: "damage", dealt: true }, effect: [{ op: "forced_attack", weapon: "w_gun", target: "attacker" }] }] };
    const state = arena([unit("A", 0), unit("B", 3, { npc: true, base: { npcFeatureEffectIds: [BACK.id] } })], "A");
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: gun.id, accuracy: 0, choices: { "brace:A": "decline" } };
    const log = run(state, intent, { overlay: { ...SEED_OVERLAY, [BACK.id]: BACK }, dice: [10, 3, 10, 3] });
    expectRootedTree(log);
    const declarations = log.filter((h) => h.event.kind === "action_declared");
    expect(declarations.map((h) => h.event)).toEqual([
      { kind: "action_declared", actor: "A", action: "skirmish", isReaction: false, targets: ["B"] },
      { kind: "action_declared", actor: "B", action: "forced_attack", isReaction: false, targets: ["A"] },
    ]);
    expect(ancestry(log, declarations[1]!).at(-1)).toBe("declared:A");
  });

  test("an activation and its on_action_taken trigger land in the intent's loop", () => {
    const ACT: OverlayEntry = { id: "tree_act", effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Tree Mark", target: "self" }] }] };
    const TAKEN: OverlayEntry = { id: "tree_taken", effects: [{ kind: "triggered", on: "action", effect: [{ op: "add_status", status: "Took It", target: "self" }] }] };
    const a = unit("A", 0, { base: { equippedSystems: [{ id: ACT.id, instanceId: "s:act", name: ACT.id }], pilotEffectIds: [TAKEN.id] } });
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: `${ACT.id}:0` };
    const log = run(arena([a], "A"), intent, { overlay: { ...SEED_OVERLAY, [ACT.id]: ACT, [TAKEN.id]: TAKEN }, dice: [] });
    expectRootedTree(log);
    expect(log.map((h) => label(h.event))).toEqual(["declared:A", "cost:action_points", "action"]);
  });

  test("a structure loss after the hit: the track observer's trigger lands in the intent's loop", () => {
    const LOSS: OverlayEntry = { id: "tree_loss", effects: [{ kind: "triggered", on: "track_damage", effect: [{ op: "add_status", status: "Lost One", target: "self" }] }] };
    const b = unit("B", 3, { hp: 1, base: { maxStructure: 4, pilotEffectIds: [LOSS.id] } });
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: gun.id, accuracy: 0, choices: { "brace:B": "decline" } };
    const log = run(arena([unit("A", 0), b], "A"), intent, { overlay: { ...SEED_OVERLAY, [LOSS.id]: LOSS }, dice: [10, 3, 6] });
    expectRootedTree(log);
    expect(log.map((h) => label(h.event))).toContain("track_damage");
  });
});
