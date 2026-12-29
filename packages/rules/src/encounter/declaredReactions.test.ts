/**
 * The **reactions to an attack's declaration** (`attackDeclaredReactions`, `ll1-granted-reactions` S2), against
 * fixture overlays, both directly and through `refereeIntent`. Stasis Bolt's golden
 * (`packs/core-rulebook/entries/systems/stasis-bolt.test.ts`) proves the real carrier.
 *
 * A (an NPC, at 0) attacks T (a PC, at 5) with a Range 10 gun on A's turn; B, a PC bystander, stands
 * at 3. Everyone's attack bonus is +2 and Evasion 8.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type ContestStep, type EncounterCommand, type EncounterState, type ResolvedStep, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack, RequestBarrage, RequestFullTech } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { attackDeclaredReactions, type DeclaredReactions } from "./declaredReactions";
import { createEventLoop, type EventLoop } from "./events/loop";
import { refereeIntent } from "./referee/refereeIntent";
import type { RefereePlan } from "./referee/types";
import { SEED_OVERLAY, type LoadedOverlay, type TriggeredEffect } from "./effects";

const GUN: WeaponProfile = { id: "mw_fx_gun", name: "Fx Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };

const INTERDICT: TriggeredEffect = {
  kind: "triggered",
  on: "attack",
  match: { family: "attack", phase: "declared", ranged: true },
  condition: { op: "not", pred: { op: "hostile_to", who: "target", relativeTo: "self" } },
  name: "Interdict",
  optional: true,
  bystander: true,
  effect: [{ op: "contested_roll", vs: "attacker", kind: "ranged_attack", on_win: [{ op: "cause_miss" }] }],
};
const BLINK: TriggeredEffect = { ...INTERDICT, name: "Blink", effect: [{ op: "resist_pending_damage" }] };
/** Offered to anyone, so the attacker-skip has nothing else to stop it. */
const ANYONE: TriggeredEffect = { ...INTERDICT, name: "Anyone", condition: undefined, effect: [] };
const RESOLVED_ONLY: TriggeredEffect = { ...INTERDICT, name: "Resolved", match: { family: "attack" } };
const TECHY: TriggeredEffect = { ...ANYONE, name: "Techy", match: { family: "attack", phase: "declared", tech: true } };

/** The Exemplar's Mark shape: an optional miss clause on the target's status, offered to its source (Valiant Aid). */
const FX_MARK = { id: "Fx Mark", effects: [{ kind: "triggered" as const, name: "valiant_aid", on: "attack" as const, match: { family: "attack" as const, hit: false }, optional: true, effect: [] }] };
const overlayOf = (...clauses: TriggeredEffect[]): LoadedOverlay => ({ ...SEED_OVERLAY, fx_sys: { id: "fx_sys", effects: clauses }, "Fx Mark": FX_MARK });

function unit(id: string, x: number, opts: { npc?: boolean; sys?: boolean; gun?: WeaponProfile; statuses?: Combatant["statuses"] } = {}): Combatant {
  return {
    id,
    kind: opts.npc ? "npc" : "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2,
      allegiance: opts.npc ? "npc" : "pc",
      weapons: [opts.gun ?? GUN],
      ...(opts.sys ? { equippedSystems: [{ id: "fx_sys", instanceId: "system:0", name: "fx_sys" }] } : {}),
    },
    current: { hp: 20, heat: 0 },
    statuses: opts.statuses ?? [],
    pos: squareCell(x, 0),
  };
}

type SceneOpts = { A?: boolean; B?: boolean; T?: boolean; gun?: WeaponProfile; marked?: boolean };

/** `marked`: X (a PC at 9) has put a Valiant-Aid-style mark on T, so a miss on T offers X a reroll. */
function scene(carriers: SceneOpts = { B: true }, activate = true): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  const mark = carriers.marked ? [{ name: "Fx Mark", expiry: { kind: "until_removed" as const }, source: "X" }] : [];
  for (const c of [unit("A", 0, { npc: true, sys: carriers.A, ...(carriers.gun ? { gun: carriers.gun } : {}) }), unit("B", 3, { sys: carriers.B }), unit("T", 5, { sys: carriers.T, statuses: mark }), unit("X", 9)]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  if (!activate) return s;
  // The PC side goes first: B takes and ends its turn, then A activates.
  for (const cmd of [
    { type: "activate_unit", actorId: "gm", combatantId: "B" },
    { type: "end_turn", actorId: "gm", combatantId: "B" },
    { type: "activate_unit", actorId: "gm", combatantId: "A" },
  ] as const) {
    s = unwrap(applyEncounter(s, cmd)).state;
  }
  return s;
}

const attack = (choices: Record<string, string> = {}): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "T" }, weapon: GUN.id, accuracy: 0, choices });
const B_PROMPT = "B#T#0:B";

/** What the reactions did to the attack, read off the loop as the attack reads it: forced misses by target, and Resistance. */
type Declared = { forcedMiss: Map<string, string>; resistant: Set<string> } | undefined;

function factsOf(loop: EventLoop): Declared {
  const forcedMiss = new Map<string, string>();
  const resistant = new Set<string>();
  for (const { event: e } of loop.log) {
    if (e.kind === "attack_forced_miss") forcedMiss.set(e.target, e.by);
    if (e.kind === "attack_resisted") resistant.add(e.target);
  }
  return forcedMiss.size > 0 || resistant.size > 0 ? { forcedMiss, resistant } : undefined;
}

function gather(state: EncounterState, overlay: LoadedOverlay, args: { choices?: Record<string, string>; dice?: number[]; interactive?: boolean } = {}) {
  const dice = scriptedDiceSource(args.dice ?? []);
  const loop = createEventLoop({ dice });
  const r = attackDeclaredReactions({ state, intent: attack(args.choices), targetIds: ["T"], overlay, dice, interactive: args.interactive ?? true, loop });
  return r.kind === "settled" ? { ...r, declared: factsOf(loop) } : r;
}

function settled(r: ReturnType<typeof gather>): DeclaredReactions & { declared: Declared } {
  if (r.kind !== "settled") throw new Error(`expected settled, got ${r.kind}`);
  return r;
}

function referee(state: EncounterState, overlay: LoadedOverlay, run: { intent: RequestAttack; dice: number[] }): RefereePlan {
  return refereeIntent(state, run.intent, { actorId: "authority", dice: scriptedDiceSource(run.dice), overlay, checkpointConsumers: [] });
}

const stepsOf = (c: EncounterCommand): ResolvedStep[] => (c.type === "apply_resolved" ? c.steps : c.type === "batch" ? c.commands.flatMap(stepsOf) : []);
const planSteps = (plan: RefereePlan): ResolvedStep[] => plan.entries.flatMap((e) => stepsOf(e.command));

describe("attackDeclaredReactions — the reactions to an attack's declaration", () => {
  test("halts for the bystander before any die is drawn, naming it as the decider", () => {
    const r = gather(scene(), overlayOf(INTERDICT));
    expect(r).toMatchObject({ kind: "needs_decision", who: "B", promptId: B_PROMPT, title: "Interdict", options: [{ id: "use" }, { id: "decline" }] });
  });

  test("the target itself is scanned (\"you or an ally\"), the attacker never is", () => {
    expect(gather(scene({ T: true }), overlayOf(INTERDICT))).toMatchObject({ kind: "needs_decision", who: "T", promptId: "T#T#0:T" });
    expect(settled(gather(scene({ A: true }), overlayOf(ANYONE))).steps).toEqual([]);
  });

  test("only a declared-phase clause is offered here", () => {
    expect(settled(gather(scene(), overlayOf(RESOLVED_ONLY)))).toMatchObject({ steps: [], reactionSpentBy: [], declared: undefined });
  });

  test("outside sequenced combat nothing is offered", () => {
    expect(settled(gather(scene({ B: true }, false), overlayOf(INTERDICT))).steps).toEqual([]);
  });

  test("non-interactive with no answer declines", () => {
    expect(settled(gather(scene(), overlayOf(INTERDICT), { interactive: false })).steps).toEqual([]);
  });

  test("an accepted win raises a forced miss on the target and spends the reactor", () => {
    const state = scene();
    const r = settled(gather(state, overlayOf(INTERDICT), { choices: { [B_PROMPT]: "use" }, dice: [12, 3] }));
    expect(r.steps.map((s) => s.op)).toEqual(["contest"]);
    expect(r.reactionSpentBy).toEqual([{ combatantId: "B", name: "fx_sys" }]);
    expect([...r.declared!.forcedMiss]).toEqual([["T", "B"]]);
    expect(state.activation.reactionSlot["B"] ?? 1).toBe(1);
  });

  test("pure over (state, choices): the same inputs give the same settlement and leave the input state untouched", () => {
    const state = scene();
    const before = structuredClone(state);
    const once = gather(state, overlayOf(INTERDICT), { choices: { [B_PROMPT]: "use" }, dice: [12, 3] });
    const twice = gather(state, overlayOf(INTERDICT), { choices: { [B_PROMPT]: "use" }, dice: [12, 3] });
    expect(twice).toEqual(once);
    expect(state).toEqual(before);
  });

  test("resist_pending_damage settles Resistance for the target, and the hit's damage is halved", () => {
    const overlay = overlayOf(BLINK);
    const r = settled(gather(scene(), overlay, { choices: { [B_PROMPT]: "use" } }));
    expect([...r.declared!.resistant]).toEqual(["T"]);
    // A hits T (d20 15) for 5 (d6 5), halved to 3.
    const plan = referee(scene(), overlay, { intent: attack({ [B_PROMPT]: "use", "brace:T": "decline" }), dice: [15, 5] });
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants["T"]!.current.hp).toBe(20 - 3);
  });
});

describe("the declared window through refereeIntent", () => {
  const overlay = overlayOf(INTERDICT);

  test("dice replay across a later halt: the echoed contest replays, whatever the live dice would draw", () => {
    // B loses the contest (5 v 10), A hits T (15), damage 3, and T's Brace halts.
    const first = referee(scene(), overlay, { intent: attack({ [B_PROMPT]: "use" }), dice: [5, 10, 15, 3] });
    expect(first.needsDecision?.promptId).toBe("brace:T");
    const echoed = first.needsDecision!.intent as RequestAttack;
    expect(echoed.recordedDice?.slice(0, 2)).toEqual([5, 10]);
    const answered = referee(scene(), overlay, { intent: { ...echoed, choices: { ...echoed.choices, "brace:T": "decline" } }, dice: [20, 1, 1, 1] });
    expect(answered.needsDecision).toBeUndefined();
    const contest = planSteps(answered).find((s): s is ContestStep => s.op === "contest")!;
    expect([contest.challengerRoll.d20, contest.defenderRoll.d20, contest.winner]).toEqual([5, 10, "defender"]);
    expect(answered.finalState.combatants["T"]!.current.hp).toBe(20 - 3);
  });

  test("4.3: a declared answer, then a later Brace halt, resumes to the same record as one pass", () => {
    // B takes Interdict and loses (5 v 10), A hits T (15) for 3, and T's Brace halts.
    const first = referee(scene(), overlay, { intent: attack({ [B_PROMPT]: "use" }), dice: [5, 10, 15, 3] });
    expect(first.needsDecision?.promptId).toBe("brace:T");
    const echoed = first.needsDecision!.intent as RequestAttack;
    const resumed = referee(scene(), overlay, { intent: { ...echoed, choices: { ...echoed.choices, "brace:T": "decline" } }, dice: [] });
    const onePass = referee(scene(), overlay, { intent: attack({ [B_PROMPT]: "use", "brace:T": "decline" }), dice: [5, 10, 15, 3] });
    expect(resumed.needsDecision).toBeUndefined();
    expect(planSteps(resumed)).toEqual(planSteps(onePass));
    expect(resumed.finalState).toEqual(onePass.finalState);
  });

  test("4.4: the attacker's own declared clauses come before the reactions to them (the declarer is the F2a subject)", () => {
    const OWN = { id: "fx_own", effects: [{ kind: "triggered" as const, on: "attack" as const, match: { family: "attack" as const, phase: "declared" as const }, effect: [{ op: "add_resource" as const, key: "declared", delta: 1 }] }] };
    const s0 = scene();
    const a = s0.combatants["A"]!;
    const state = { ...s0, combatants: { ...s0.combatants, A: { ...a, base: { ...a.base, pilotEffectIds: [OWN.id] } } } };
    const plan = referee(state, { ...overlay, [OWN.id]: OWN }, { intent: attack({ [B_PROMPT]: "use", "brace:T": "decline" }), dice: [5, 10, 15, 3] });
    const ops = planSteps(plan).map((st) => st.op);
    expect(ops.indexOf("resource_delta")).toBeLessThan(ops.indexOf("contest"));
  });

  test("one undo removes the reaction and the attack together", () => {
    const state = scene();
    // B loses (5 v 10), so the attack lands: T takes 3.
    const plan = referee(state, overlay, { intent: attack({ [B_PROMPT]: "use", "brace:T": "decline" }), dice: [5, 10, 15, 3] });
    expect(plan.needsDecision).toBeUndefined();
    const [entry] = plan.entries;
    expect(stepsOf(entry!.command).map((s) => s.op)).toEqual(expect.arrayContaining(["contest", "to_hit", "hp_delta"]));
    const applied = unwrap(applyEncounter(state, entry!.command));
    expect(applied.state.activation.reactionSlot["B"]).toBe(0);
    expect(applied.state.combatants["T"]!.current.hp).toBe(20 - 3);
    const undone = unwrap(applyEncounter(applied.state, applied.inverse)).state;
    expect(undone.activation.reactionSlot["B"] ?? 1).toBe(1);
    expect(undone.combatants["T"]!.current.hp).toBe(20);
  });

  test("the attacker contests with its attack's to-hit bonus: a +10 gun turns B's 12 v 5 into a loss", () => {
    const plan = referee(scene({ B: true, gun: { ...GUN, attackBonus: 10 } }), overlay, { intent: attack({ [B_PROMPT]: "use", "brace:T": "decline" }), dice: [12, 5, 1, 3] });
    expect(planSteps(plan).find((s): s is ContestStep => s.op === "contest")).toMatchObject({ challengerRoll: { total: 14 }, defenderRoll: { bonus: 10, total: 15 }, winner: "defender" });
  });

  test("the attack resolves against the post-reaction state: T interdicts for itself, loses, and is not offered Brace with its spent reaction", () => {
    const plan = referee(scene({ T: true }), overlay, { intent: attack({ "T#T#0:T": "use" }), dice: [5, 10, 15, 3] });
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants["T"]!.current.hp).toBe(20 - 3);
  });

  test("an automatic miss opens no Valiant Aid reroll; a rolled miss on the same marked target does", () => {
    const won = referee(scene({ B: true, marked: true }), overlay, { intent: attack({ [B_PROMPT]: "use" }), dice: [12, 3] });
    expect(won.needsDecision).toBeUndefined();
    const rolled = referee(scene({ B: true, marked: true }), overlay, { intent: attack({ [B_PROMPT]: "decline" }), dice: [1] });
    expect(rolled.needsDecision).toMatchObject({ who: "X", title: "Valiant Aid" });
  });

  test("one reaction per reactor: after B takes one declared clause, its second is not offered", () => {
    const plan = referee(scene(), overlayOf(INTERDICT, BLINK), { intent: attack({ [B_PROMPT]: "use" }), dice: [12, 3] });
    expect(plan.needsDecision).toBeUndefined();
  });

  test("a Barrage shot and a Full Tech sub-attack open the window too", () => {
    // With no frozen mounts, a weapon's mount key is its own id.
    const barrage: RequestBarrage = { type: "request_barrage", attacker: "A", weapon: GUN.id, mounts: [GUN.id], target: { kind: "unit", id: "T" }, accuracy: 0 };
    expect(refereeIntent(scene(), barrage, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] }).needsDecision).toMatchObject({ who: "B", promptId: B_PROMPT });
    const fullTech: RequestFullTech = { type: "request_full_tech", actor: "A", option: "invade", target: "T", choices: { invade_option: "fragment_signal" } };
    expect(refereeIntent(scene(), fullTech, { actorId: "authority", dice: scriptedDiceSource([]), overlay: overlayOf(TECHY), checkpointConsumers: [] }).needsDecision).toMatchObject({ who: "B", title: "Techy" });
  });

  test("a forced miss records no d20 and is named on the to_hit step", () => {
    const plan = referee(scene(), overlay, { intent: attack({ [B_PROMPT]: "use" }), dice: [12, 3] });
    expect(planSteps(plan).find((s): s is ToHitStep => s.op === "to_hit")).toMatchObject({ d20: 0, total: 2, result: "miss", forcedMiss: { interdictedBy: "B" } });
  });
});
