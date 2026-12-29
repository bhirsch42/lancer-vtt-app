/**
 * **Every halt echoes every die drawn before it** (kernel 1.4). When `refereeIntent` halts for a
 * decision, the room re-submits the echoed intent with the answer and the resolution re-runs from
 * the top, replaying `recordedDice` before drawing fresh. That only reproduces the halted pass if
 * the echo holds every die the pass drew: a die drawn off the raw source and not logged is re-drawn
 * on the re-run, so the replay diverges (the BC-013 class).
 *
 * The property, checked generically: walk a scenario's halts in turn, answering each with its first
 * option, and at every halt require `recordedDice` to equal exactly the faces handed out so far
 * (the replayed prefix plus every fresh draw this pass). The dice are a scripted stream, so a
 * missing, extra or reordered die fails.
 *
 * The property counts draws from the source `refereeIntent` is handed. A die drawn from some other
 * source is invisible to it, so each scenario also pins how many dice its halts echo.
 *
 * The scenarios cover the halt routes `refereeIntent` reaches through `resolve()`: the damage
 * window (Brace), the structure cascade (System Trauma), a reaction to the outcome (a turret), an on-hit
 * `choose`, an activation's `choose` after a roll, the declared window ahead of a later halt, and a
 * nested forced attack's own Brace. The walk's followups (the observed-move halt) are pinned by
 * `packs/core-rulebook/entries/npcs/rapid-response-walk.recording-dice.test.ts` (BC-013). Not walked
 * here: Overcharge's Reactor Stabilizer reroll and an activation walk's provoked reactions (Impale);
 * both draw from the same recording source by reading. The kernel's event loop takes over the dice
 * in Phase 2.4 and keeps this file green.
 *
 * Red-witnessed (2026-10-11) by handing raw, unrecorded dice to: the attack branch of
 * `resolveIntentPlan`; its activation branch; `resolveForcedAttacks`; the declared window.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate, type RequestAttack } from "@lancer-vtt/shared";
import { scriptedDiceSource, type DiceSource } from "../../dice";
import { SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "../effects";
import { refereeIntent, type GenericResolutionIntent } from "./refereeIntent";

const GM = "gm";

const gun = (id: string, range: WeaponProfile["range"] = [{ kind: "range", val: 10 }]): WeaponProfile => ({ id, name: id, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range, ap: false, overkill: false, reliable: 0 });

function unit(id: string, x: number, opts: { npc?: boolean; y?: number; base?: Partial<Combatant["base"]>; statuses?: Combatant["statuses"] } = {}): Combatant {
  return {
    id,
    kind: opts.npc ? "npc" : "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 1, edef: 1, speed: 4, size: 1, attackBonus: 0, allegiance: opts.npc ? "npc" : "pc", weapons: [gun("w_gun")], ...opts.base },
    current: { hp: 20, heat: 0 },
    statuses: opts.statuses ?? [],
    pos: squareCell(x, opts.y ?? 0),
  };
}

function arena(cs: Combatant[], activate: string): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: activate })).state;
}

/** Counts the fresh draws a pass makes. */
function counting(src: DiceSource): DiceSource & { count: () => number } {
  let n = 0;
  return {
    roll(sides) {
      const v = src.roll(sides);
      n++;
      return v;
    },
    count: () => n,
  };
}

// Faces chosen so every die is legal on a d6 or a d20 and every attack hits Evasion 1 without a crit.
const FACES = [3, 4, 2, 5, 3, 4, 2, 5, 3, 4, 2, 5, 3, 4, 2, 5];

type Halt = { promptId: string; echoed: number[]; drawnBefore: number[] };

/**
 * Walk every halt of `intent`, answering each with its first option, until the plan resolves.
 * Returns each halt's echoed dice beside the faces actually handed out before it.
 */
function walk(state: EncounterState, intent: GenericResolutionIntent, overlay: LoadedOverlay): { halts: Halt[]; resolved: boolean } {
  const faces = FACES;
  const halts: Halt[] = [];
  let current: GenericResolutionIntent = intent;
  for (let i = 0; i < 12; i++) {
    const replayed = "recordedDice" in current ? current.recordedDice?.length ?? 0 : 0;
    const fresh = counting(scriptedDiceSource(faces.slice(replayed)));
    const plan = refereeIntent(state, current, { actorId: "authority", dice: fresh, overlay, checkpointConsumers: [] });
    if (plan.rejection !== undefined) throw new Error(`rejected: ${plan.rejection.message}`);
    const nd = plan.needsDecision;
    if (nd === undefined) return { halts, resolved: plan.entries.length > 0 };
    const echo = nd.intent as GenericResolutionIntent;
    const echoed = "recordedDice" in echo ? [...(echo.recordedDice ?? [])] : [];
    halts.push({ promptId: nd.promptId, echoed, drawnBefore: faces.slice(0, replayed + fresh.count()) });
    const prior = "choices" in echo ? echo.choices ?? {} : {};
    current = { ...echo, choices: { ...prior, [nd.promptId]: nd.options[0]!.id } } as GenericResolutionIntent;
  }
  throw new Error("never resolved");
}

/**
 * Assert the property at every halt, and pin the walk: the prompts in order, with how many dice
 * each echoes (so a halt that drew nothing cannot pass for one that drew its dice).
 */
function expectEveryHaltEchoes(run: { halts: Halt[]; resolved: boolean }, expected: [promptId: string, dice: number][]): void {
  expect(run.halts.map((h) => [h.promptId, h.echoed.length])).toEqual(expected);
  for (const h of run.halts) expect({ promptId: h.promptId, echoed: h.echoed }).toEqual({ promptId: h.promptId, echoed: h.drawnBefore });
  expect(run.resolved).toBe(true);
}

/** A marker an activation option lands, so the activation is not a zero-step decline. */
const MARK = { op: "add_status" as const, status: "Echo Mark", target: "self" as const };

const attack = (attacker: string, target: string, weapon = "w_gun"): RequestAttack => ({ type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon, accuracy: 0 });

describe("every halt reachable from refereeIntent echoes every die drawn before it", () => {
  test("the damage window: Brace after the to-hit and damage dice", () => {
    const state = arena([unit("A", 0), unit("B", 3)], "A");
    expectEveryHaltEchoes(walk(state, attack("A", "B"), SEED_OVERLAY), [["brace:B", 2]]);
  });

  test("the structure cascade: Brace, then System Trauma's pick after the structure and category dice", () => {
    // 1 HP and Brace halves 4 to 2: structure roll 2 (System Trauma), category 5 (a system).
    const b = unit("B", 3, { base: { maxStructure: 4, equippedSystems: [{ id: "ms_echo_a", instanceId: "system:a", name: "Echo A" }, { id: "ms_echo_b", instanceId: "system:b", name: "Echo B" }] } });
    const state = arena([unit("A", 0), { ...b, current: { ...b.current, hp: 1 } }], "A");
    expectEveryHaltEchoes(walk(state, attack("A", "B"), SEED_OVERLAY), [
      ["brace:B", 2],
      ["system_trauma:B:3", 4],
    ]);
  });

  test("a reaction to the outcome: a turret's offer after the to-hit and damage dice (R4, BC-052)", () => {
    const TURRET = "echo_turret_sys";
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [TURRET]: { id: TURRET, effects: [{ kind: "triggered", on: "attack", optional: true, name: "turret_attack", match: { family: "attack", hit: true }, effect: [] }] } };
    const deployer = unit("D", 0, { y: 2, base: { equippedSystems: [{ id: TURRET, instanceId: `system:${TURRET}`, name: TURRET }] } });
    const drone: Combatant = { ...unit("T", 1, { y: 2 }), kind: "object", base: { ...unit("T", 1).base, size: 0.5, speed: 0 }, objectGroupId: "D:turret_drones" };
    const state = arena([deployer, drone, unit("A", 0), unit("B", 3, { npc: true })], "A");
    expectEveryHaltEchoes(walk(state, attack("A", "B"), overlay), [["D#B#0:D", 2]]);
  });

  test("an on-hit choose after the damage dice", () => {
    const PICK: OverlayEntry = {
      id: "echo_pick",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "choose", prompt: "echo_pick", options: [{ id: "left", effect: [] }, { id: "right", effect: [] }] }] }],
    };
    const state = arena([unit("A", 0, { base: { pilotEffectIds: [PICK.id] } }), unit("B", 3, { npc: true })], "A");
    expectEveryHaltEchoes(walk(state, attack("A", "B"), { ...SEED_OVERLAY, [PICK.id]: PICK }), [["echo_pick", 2]]);
  });

  test("an activation: a roll, then a choose", () => {
    const ACT: OverlayEntry = {
      id: "echo_act",
      effects: [{ kind: "action", activation: "quick", effect: [{ op: "roll", count: 1, sides: 6, threshold: 1, on_hit: [{ op: "choose", prompt: "echo_act_pick", options: [{ id: "left", effect: [MARK] }, { id: "right", effect: [MARK] }] }] }] }],
    };
    const state = arena([unit("A", 0, { base: { equippedSystems: [{ id: ACT.id, instanceId: `system:${ACT.id}`, name: ACT.id }] } })], "A");
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: `${ACT.id}:0` };
    expectEveryHaltEchoes(walk(state, intent, { ...SEED_OVERLAY, [ACT.id]: ACT }), [["echo_act_pick", 1]]);
  });

  test("the declared window rolls first, then the attack halts at Brace", () => {
    const ROLLER: OverlayEntry = {
      id: "echo_declared",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, name: "Roller", optional: true, bystander: true, effect: [{ op: "roll", count: 1, sides: 6, threshold: 7, on_hit: [] }] }],
    };
    const state = arena([unit("A", 0), unit("C", 2, { y: 1, base: { equippedSystems: [{ id: ROLLER.id, instanceId: `system:${ROLLER.id}`, name: ROLLER.id }] } }), unit("B", 3)], "A");
    expectEveryHaltEchoes(walk(state, attack("A", "B"), { ...SEED_OVERLAY, [ROLLER.id]: ROLLER }), [
      ["C#B#0:C", 0],
      ["brace:B", 3],
    ]);
  });

  test("a nested forced attack: the target's swing back halts at the attacker's Brace", () => {
    const BACK: OverlayEntry = {
      id: "echo_swing_back",
      effects: [{ kind: "triggered", on: "damage", match: { family: "damage", dealt: true }, effect: [{ op: "forced_attack", weapon: "w_gun", target: "attacker" }] }],
    };
    const state = arena([unit("A", 0), unit("B", 3, { npc: true, base: { npcFeatureEffectIds: [BACK.id] } })], "A");
    expectEveryHaltEchoes(walk(state, attack("A", "B"), { ...SEED_OVERLAY, [BACK.id]: BACK }), [["brace:A", 4]]);
  });
});
