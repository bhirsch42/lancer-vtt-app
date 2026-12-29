/**
 * Entry test — `t_exemplar:2` (Exemplar rank 2, "Punishment", Core p.91).
 *
 * RAW: "1/round, when the character with your Mark attacks a character within Range 3 of you,
 * other than you, they trigger your Overwatch."
 *
 * Authored as a bystander reaction (`ll1-granted-reactions` 4.2): the Exemplar is neither the
 * attacker nor the target, so `compileBystanderOffers` offers it at the marked character's to-hit
 * window. Its effect is a Threat-reach weapon-picked `forced_attack` on the marked attacker (the
 * Overwatch), resolved after the triggering attack, and accepting spends the talent's 1/round and
 * the Exemplar's `overwatch`.
 *
 * The scene is real end to end: Guvna (G) marks Ronin (R) with rank 1 on her own turn through
 * `refereeIntent`, hands the turn over, and Ronin attacks Fire Horse (F) through `refereeIntent`.
 * G stands at 0,0, R at 2,0 and F at 3,0, so F is within Range 3 of G, and R is inside the Threat of
 * G's Blade (2) but not her Rifle's (1, a ranged weapon's default).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type EncounterCommand, type EncounterState, type ResolvedStep, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { GenericResolutionIntent, OverlayEntry, RefereePlan } from "@lancer-vtt/rules";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_exemplar:2";
const RANK_1 = "t_exemplar:1";
const MARK = "Exemplar's Mark";

const weapon = (id: string, range: WeaponProfile["range"], extra: Partial<WeaponProfile> = {}): WeaponProfile => ({
  id,
  name: id,
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  ...(range !== undefined ? { range } : {}),
  ...extra,
});
const RIFLE = weapon("Rifle", [{ kind: "range", val: 10 }]);
const BLADE = weapon("Blade", [{ kind: "threat", val: 2 }], { type: "Melee" });
/** A ranged weapon whose Threat would reach, but which can never Overwatch. */
const SUPERHEAVY = weapon("Cannon", [{ kind: "range", val: 10 }, { kind: "threat", val: 3 }], { mount: "Superheavy" });

const G = "guvna";
const R = "ronin";
const F = "firehorse";
const X = "other_exemplar";

const PUNISH = `${G}#${F}#`; // the offer id's prefix; the clause index follows
const BRACE_F = { [`brace:${F}`]: "decline" };

type SceneOpts = { talents?: string[]; weapons?: WeaponProfile[]; fireHorseX?: number; markedBy?: string; extra?: Combatant[]; reactionUses?: Record<string, number> };

/**
 * G marks R on G's own turn (rank 1, opted in), ends her turn, and R activates. `markedBy: X` has a
 * second Exemplar, X, place the mark instead (G never attacks).
 */
function scene(overlay: Record<string, OverlayEntry>, opts: SceneOpts = {}): EncounterState {
  const marker = opts.markedBy ?? G;
  let s = arena(
    combatant(G, { weapons: opts.weapons ?? [RIFLE, BLADE], pilotEffectIds: opts.talents ?? [RANK_1, ENTITY_ID], pos: squareCell(0, 0) }),
    combatant(R, { allegiance: "npc", weapons: [RIFLE], pos: squareCell(2, 0) }),
    combatant(F, { weapons: [RIFLE], pos: squareCell(opts.fireHorseX ?? 3, 0) }),
    ...(opts.markedBy === X ? [combatant(X, { weapons: [RIFLE], pilotEffectIds: [RANK_1], pos: squareCell(0, 3) })] : []),
    ...(opts.extra ?? []),
  );
  const act = (cmd: EncounterCommand) => (s = unwrap(applyEncounter(s, cmd)).state);
  act({ type: "activate_unit", actorId: "gm", combatantId: marker });
  const markAttack: RequestAttack = { type: "request_attack", attacker: marker, target: { kind: "unit", id: R }, weapon: RIFLE.id, accuracy: 0, choices: { "optIn:exemplar_mark": "true" } };
  s = settled(refereeIntent(s, markAttack as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([1]), overlay, checkpointConsumers: [] }));
  expect(s.combatants[R]!.statuses.filter((st) => st.name === MARK).map((st) => st.source)).toEqual([marker]);
  act({ type: "end_turn", actorId: "gm", combatantId: marker });
  act({ type: "activate_unit", actorId: "gm", combatantId: R });
  if (opts.reactionUses) s = { ...s, activation: { ...s.activation, reactionUses: { ...s.activation.reactionUses, [G]: opts.reactionUses } } };
  return s;
}

function settled(plan: RefereePlan): EncounterState {
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
}

/** R attacks `target` with its Rifle. d20 10 (+2 vs Evasion 8) hits, 1 misses. */
function ronAttacks(state: EncounterState, overlay: Record<string, OverlayEntry>, args: { target?: string; dice: number[]; choices?: Record<string, string> }): RefereePlan {
  const intent: RequestAttack = { type: "request_attack", attacker: R, target: { kind: "unit", id: args.target ?? F }, weapon: RIFLE.id, accuracy: 0, choices: { ...BRACE_F, ...args.choices } };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource(args.dice), overlay, checkpointConsumers: [] });
}

const stepsOf = (c: EncounterCommand): ResolvedStep[] => (c.type === "apply_resolved" ? c.steps : c.type === "batch" ? c.commands.flatMap(stepsOf) : []);
const toHits = (plan: RefereePlan) => plan.entries.flatMap((e) => stepsOf(e.command)).filter((st): st is ToHitStep => st.op === "to_hit").map((t) => [t.attacker, t.target]);

/** No Punishment offer: Ronin's attack on `target` resolves with no prompt and no counter-attack. */
function expectNoPunishment(plan: RefereePlan, target = F): void {
  settled(plan);
  expect(toHits(plan)).toEqual([[R, target]]);
}

describe("t_exemplar:2 — Punishment, a bystander reaction that fires the Exemplar's Overwatch at her marked target", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [RANK_1]: loadEntry(RANK_1), [MARK]: loadEntry(MARK), [ENTITY_ID]: shipped };

  test("the entry is one optional bystander attack clause: marked attacker, target within Range 3, a Threat-picked forced attack on the attacker, spending Overwatch too", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack" },
          condition: {
            op: "and",
            preds: [
              { op: "has_status", who: "attacker", status: MARK, source: { actor: "self" } },
              { op: "range_to", who: "target", relativeTo: "self", max: 3 },
            ],
          },
          name: "Punishment",
          optional: true,
          bystander: true,
          alsoSpends: ["overwatch"],
          effect: [{ op: "forced_attack", weapon: { pick: { reach: "threat" } }, target: "attacker" }],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier accepts it", () => {
    const state = arena(combatant(G, { pilotEffectIds: [ENTITY_ID] }));
    expect(verifyEntryCarrier({ state, combatantId: G, entryId: ENTITY_ID })).toEqual({ ok: true, kind: "talent" });
  });

  test("the marked Ronin attacks Fire Horse: Guvna is offered Punishment with the weapon whose Threat reaches Ronin, plus Decline", () => {
    const plan = ronAttacks(scene(overlay, { weapons: [RIFLE, BLADE, SUPERHEAVY] }), overlay, { dice: [10, 3] });
    expect(plan.needsDecision?.who).toBe(G);
    expect(plan.needsDecision?.promptId.startsWith(PUNISH)).toBe(true);
    // The Rifle threatens 1 and the Superheavy Cannon may never Overwatch; only the Blade reaches.
    expect(plan.needsDecision?.options).toEqual([
      { id: BLADE.id, label: BLADE.name },
      { id: "decline", label: "Decline" },
    ]);
  });

  test("ACCEPT: Guvna's Blade attacks Ronin after Ronin's attack, in one plan, spending her reaction, her Overwatch and Punishment's 1/round", () => {
    const state = scene(overlay);
    const promptId = ronAttacks(state, overlay, { dice: [10, 3] }).needsDecision!.promptId;
    // Ronin hits Fire Horse (d20 10, d6 3), then Guvna's Blade hits Ronin (d20 10, d6 4).
    const plan = ronAttacks(state, overlay, { dice: [10, 3, 10, 4], choices: { [promptId]: BLADE.id } });
    expect(toHits(plan)).toEqual([[R, F], [G, R]]);
    const after = settled(plan);
    expect(after.combatants[F]!.current.hp).toBe(20 - 3);
    expect(after.combatants[R]!.current.hp).toBe(20 - 4);
    expect(after.activation.reactionSlot[G]).toBe(0);
    expect(after.activation.reactionUses[G]).toMatchObject({ [ENTITY_ID]: 1, overwatch: 1 });
  });

  test("a MISS triggers it too: RAW's trigger is the attack, hit or miss", () => {
    const plan = ronAttacks(scene(overlay), overlay, { dice: [1] });
    expect(plan.needsDecision?.who).toBe(G);
    expect(plan.needsDecision?.promptId.startsWith(PUNISH)).toBe(true);
  });

  test("DECLINE: no counter-attack and nothing spent", () => {
    const state = scene(overlay);
    const promptId = ronAttacks(state, overlay, { dice: [10, 3] }).needsDecision!.promptId;
    const plan = ronAttacks(state, overlay, { dice: [10, 3], choices: { [promptId]: "decline" } });
    expect(toHits(plan)).toEqual([[R, F]]);
    const after = settled(plan);
    expect(after.activation.reactionSlot[G] ?? 1).toBe(1);
    expect(after.activation.reactionUses[G]?.[ENTITY_ID]).toBeUndefined();
    expect(after.activation.reactionUses[G]?.["overwatch"]).toBeUndefined();
  });

  describe("wrong carrier: no offer", () => {
    test("Ronin attacks Guvna herself ('other than you')", () => {
      expectNoPunishment(ronAttacks(scene(overlay), overlay, { target: G, dice: [10, 3], choices: { [`brace:${G}`]: "decline" } }), G);
    });

    test("the target is 4 from Guvna (Range 3)", () => {
      expectNoPunishment(ronAttacks(scene(overlay, { fireHorseX: 4 }), overlay, { dice: [10, 3] }));
    });

    test("the mark was placed by a different Exemplar", () => {
      expectNoPunishment(ronAttacks(scene(overlay, { markedBy: X }), overlay, { dice: [10, 3] }));
    });

    test("Guvna without rank 2", () => {
      expectNoPunishment(ronAttacks(scene(overlay, { talents: [RANK_1] }), overlay, { dice: [10, 3] }));
    });

    test("a second trigger in the same round (Punishment's 1/round spent)", () => {
      expectNoPunishment(ronAttacks(scene(overlay, { reactionUses: { [ENTITY_ID]: 1 } }), overlay, { dice: [10, 3] }));
    });

    test("Guvna's Overwatch is already spent this round", () => {
      expectNoPunishment(ronAttacks(scene(overlay, { reactionUses: { overwatch: 1 } }), overlay, { dice: [10, 3] }));
    });

    test("no weapon of Guvna's can Overwatch Ronin (Rifle threat 1, Superheavy barred)", () => {
      expectNoPunishment(ronAttacks(scene(overlay, { weapons: [RIFLE, SUPERHEAVY] }), overlay, { dice: [10, 3] }));
    });
  });

  test("after an accepted Punishment, the same round's next marked attack gets no offer, even with Guvna's reaction slot refreshed", () => {
    const state = scene(overlay);
    const promptId = ronAttacks(state, overlay, { dice: [10, 3] }).needsDecision!.promptId;
    const after = settled(ronAttacks(state, overlay, { dice: [10, 3, 10, 4], choices: { [promptId]: BLADE.id } }));
    // Refresh only the global slot, so the named caps the accept recorded are what refuses the offer.
    const again = { ...after, activation: { ...after.activation, reactionSlot: { ...after.activation.reactionSlot, [G]: 1 } } };
    expectNoPunishment(ronAttacks(again, overlay, { dice: [10, 3] }));
  });
});
