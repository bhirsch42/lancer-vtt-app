/**
 * **Every die is a `roll` event** (`event-engine-to-hit` 1.4). Each scenario runs an attack through
 * `refereeIntent` with an intent loop the test holds, then checks that the faces of the loop's
 * `roll` events, in log order, are exactly the intent's recording dice log: no die is drawn outside
 * a roll event, and none is counted twice. The purposes list pins which roll drew which dice.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "../effects";
import { createIntentLoop, refereeIntent } from "../referee/refereeIntent";
import type { RollEvent } from "./rollEvents";

const GUN: WeaponProfile = { id: "w_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };
const OVERKILL: WeaponProfile = { ...GUN, id: "w_overkill", name: "Overkill Gun", overkill: true };
const BLAST: WeaponProfile = { ...GUN, id: "w_blast", name: "Mortar", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }] };

const ADVANTAGE: OverlayEntry = { id: "Pin Advantage", effects: [{ kind: "replacement", name: "Pin Advantage", on: "roll", roll: "attack", instead: { op: "advantage" } }] };
const VALIANT_AID: OverlayEntry = { id: "Pin Mark", effects: [{ kind: "triggered", on: "attack", optional: true, name: "valiant_aid", match: { family: "attack", hit: false }, effect: [] }] };
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [ADVANTAGE.id]: ADVANTAGE, [VALIANT_AID.id]: VALIANT_AID };

type UnitOpts = { npc?: boolean; base?: Partial<Combatant["base"]>; statuses?: Combatant["statuses"]; weapons?: WeaponProfile[] };

function unit(id: string, [x, y]: [number, number], opts: UnitOpts = {}): Combatant {
  return {
    id,
    kind: opts.npc ? "npc" : "mech",
    name: id,
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: opts.npc ? "npc" : "pc", weapons: opts.weapons ?? [GUN, OVERKILL, BLAST], ...opts.base },
    current: { hp: 30, heat: 0 },
    statuses: opts.statuses ?? [],
    pos: squareCell(x, y),
  };
}

function arena(cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

const attack = (weapon: WeaponProfile, over: Partial<RequestAttack> = {}): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weapon.id, accuracy: 0, ...over });

/** Run `intent` to a plan with an intent loop the test holds. */
function run(state: EncounterState, intent: RequestAttack, dice: number[]) {
  const intentLoop = createIntentLoop(intent, scriptedDiceSource(dice));
  const plan = refereeIntent(state, intent, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [], intentLoop });
  const rolls = intentLoop.loop.log.flatMap((h) => (h.event.kind === "roll" ? [h.event] : []));
  if (plan.needsDecision === undefined) expect(plan.entries.length).toBeGreaterThan(0);
  return { plan, rolls, drawn: intentLoop.recordingDice.log() };
}

/** The pin: the rolls' faces are the recording log, die for die, and every roll filled its faces. */
function expectEveryDieRolled(r: { rolls: RollEvent[]; drawn: readonly number[] }): void {
  expect(r.rolls.every((e) => e.faces !== undefined)).toBe(true);
  expect(r.rolls.flatMap((e) => e.faces ?? [])).toEqual([...r.drawn]);
}

const purposes = (rolls: RollEvent[]): string[] => rolls.map((e) => (e.purpose.kind === "damage" ? `damage${e.purpose.crit ? ":crit" : ""}${e.purpose.shared ? ":shared" : ""}` : e.purpose.kind));

describe("every die an attack draws is a roll event", () => {
  test("a plain hit: the d20, then the damage", () => {
    const r = run(arena([unit("A", [0, 0]), unit("B", [3, 0], { npc: true })]), attack(GUN, { choices: { "brace:B": "decline" } }), [10, 3]);
    expect(r.plan.needsDecision).toBeUndefined();
    expectEveryDieRolled(r);
    expect(purposes(r.rolls)).toEqual(["attack", "damage"]);
    expect(r.rolls[0]!.spec).toEqual({ dice: [{ count: 1, sides: 20 }], accuracy: 0 });
  });

  test("advantage: two d20s in one roll, kept highest", () => {
    const state = arena([unit("A", [0, 0], { statuses: [{ name: ADVANTAGE.id, expiry: { kind: "until_removed" } }] }), unit("B", [3, 0], { npc: true })]);
    const r = run(state, attack(GUN), [4, 12, 3]);
    expectEveryDieRolled(r);
    expect(purposes(r.rolls)).toEqual(["attack", "damage"]);
    expect(r.rolls[0]).toMatchObject({ spec: { dice: [{ count: 2, sides: 20 }], keepHighest: 1 }, faces: [4, 12] });
  });

  test("a crit with Overkill: the crit pool's rerolled 1 is in the damage roll's faces, with its heat", () => {
    const state = arena([unit("A", [0, 0]), unit("B", [3, 0], { npc: true })]);
    const r = run(state, attack(OVERKILL), [20, 1, 4, 5]);
    expectEveryDieRolled(r);
    expect(purposes(r.rolls)).toEqual(["attack", "damage:crit"]);
    expect(r.rolls[1]).toMatchObject({ spec: { dice: [{ count: 2, sides: 6 }], keepHighest: 1, rerollOnes: true }, faces: [1, 4, 5], overkillHeat: 1 });
  });

  test("an Invisible target: the coin is a roll before the d20, and a coin miss draws nothing else", () => {
    const state = arena([unit("A", [0, 0]), unit("B", [3, 0], { npc: true, statuses: [{ name: "Invisible", expiry: { kind: "until_removed" } }] })]);
    const proceed = run(state, attack(GUN), [2, 10, 3]);
    expectEveryDieRolled(proceed);
    expect(purposes(proceed.rolls)).toEqual(["miss_chance", "attack", "damage"]);
    const missed = run(state, attack(GUN), [1]);
    expectEveryDieRolled(missed);
    expect(purposes(missed.rolls)).toEqual(["miss_chance"]);
  });

  test("a Valiant Aid reroll: a second attack roll after the first, whose result stands", () => {
    const state = arena([unit("A", [4, 0]), unit("B", [10, 0], { npc: true, base: { evasion: 15 }, statuses: [{ name: VALIANT_AID.id, expiry: { kind: "until_removed" }, source: "X" }] }), unit("X", [0, 0])]);
    const choices: Record<string, string> = {};
    let r = run(state, attack(GUN, { choices }), [5, 16, 3]);
    for (let i = 0; i < 3 && r.plan.needsDecision !== undefined; i++) {
      choices[r.plan.needsDecision.promptId] = "use";
      r = run(state, attack(GUN, { choices }), [5, 16, 3]);
    }
    expect(r.plan.needsDecision).toBeUndefined();
    expect(Object.keys(choices)).toHaveLength(2);
    expectEveryDieRolled(r);
    expect(purposes(r.rolls)).toEqual(["attack", "attack", "damage"]);
    expect(r.rolls[1]!.faces).toEqual([16]);
  });

  test("a six-target Blast: one shared pool (base and crit extension) before the six d20s", () => {
    const targets: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]];
    const state = arena([unit("A", [6, 0]), ...targets.map((cell, i) => unit(`T${i}`, cell, { npc: true, base: { evasion: 1 } }))]);
    const intent = attack(BLAST, { target: { kind: "cell", cell: squareCell(0, 0) } });
    const r = run(state, intent, [4, 6, 10, 11, 12, 13, 14, 15]);
    expect(r.plan.needsDecision).toBeUndefined();
    expectEveryDieRolled(r);
    expect(purposes(r.rolls)).toEqual(["damage:shared", "attack", "attack", "attack", "attack", "attack", "attack"]);
    expect(r.rolls[0]).toMatchObject({ spec: { dice: [{ count: 1, sides: 6 }, { count: 1, sides: 6 }] }, faces: [4, 6] });
  });
});
