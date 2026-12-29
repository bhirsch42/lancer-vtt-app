import { modifier, onHit, status, UNTIL_REMOVED, type EffectAtom, type OverlayEntry, type Predicate } from "@lancer-vtt/rules";

/**
 * Duelist rank 1 (Partisan): "Gain +1 Accuracy on the first melee attack you make with a Main Melee
 * weapon on your turn."
 *
 * One attacker-side modifier matched on `mount: "Main"` + `weaponType: "Melee"`, folded pre-roll
 * through `attackPredicateContext`, gated on `on_turn(self)` (an attack on someone else's turn,
 * Overwatch above all, gets nothing) and capped once per own turn (`per: "own_turn"`). "First"
 * counts only the attacks this clause matches (a reading defaulted in the PC content sweep, pending
 * developer review): a shotgun blast earlier in the turn leaves the blade's +1 intact, and a second
 * blade swing finds the cap spent. The `firstAttackThisTurn` fact counts every attack, so it would
 * withhold the bonus after any earlier attack.
 */
const rank1 = {
  id: "t_duelist:1",
  effects: [
    modifier(
      { attackerAccuracy: 1, consumeResourceOnApply: { key: "t_duelist:1", max: 1, per: "own_turn" } },
      { when: { op: "on_turn", who: "self" }, match: { mount: "Main", weaponType: "Melee" } },
    ),
  ],
} satisfies OverlayEntry;

/** The Blademaster pool, an encounter-lived resource (combatants re-spawn per encounter, so it ends with the scene). */
const POOL = "blademaster_dice";

const hasDice = (n: number) => ({ op: "resource" as const, who: "self" as const, key: POOL, cmp: ">=" as const, value: n });
const spend = (n: number): EffectAtom => ({ op: "add_resource", key: POOL, delta: -n });

/** Feint and Trip choose an adjacent character and expend one die. */
const adjacentWithDie: Predicate = { op: "and", preds: [hasDice(1), { op: "adjacent_to", who: "target", relativeTo: "self" }] };

/** Deflect with `n` dice: spend them, then Resistance on any 5+. */
const deflect = (n: number) => ({
  id: `${n}`,
  label: n === 1 ? "1 die" : `${n} dice`,
  when: hasDice(n),
  effect: [spend(n), { op: "roll" as const, count: n, sides: 6, keep: "highest" as const, threshold: 5, on_hit: [{ op: "resist_pending_damage" as const }] }],
});

/**
 * Duelist rank 2 (Blademaster): "1/round, when you hit with a MAIN MELEE weapon, you gain 1
 * BLADEMASTER DIE – a d6 – up to a maximum of 3 BLADEMASTER DICE. They last until expended or the
 * current scene ends. You can expend BLADEMASTER DICE 1-for-1 for the following: PARRY: As a
 * reaction when you're hit by a melee attack, you gain RESISTANCE to all damage, heat, and burn
 * dealt by the attack. DEFLECT: As a reaction when you're hit by a ranged attack, you may roll any
 * number of BLADEMASTER DICE, expending them: if you roll a 5+ on any of these dice, you gain
 * RESISTANCE to all damage, heat, and burn dealt by the attack. FEINT … TRIP …"
 *
 * - **The pool** is the `blademaster_dice` resource. A Main Melee hit adds one, capped at 3
 *   (`add_resource.max`) and 1/round (`consumeResourceOnApply`).
 * - **Parry and Deflect** are damage-window offers (`compileAuthoredOffers`), gated on the pool, so
 *   an empty pool offers neither. They are reactions, so each needs and spends the global reaction
 *   slot, but neither has a 1/round cap of its own (`frequency: "unlimited"`); the dice are the
 *   limit. Their Resistance is the one Brace grants, applied to every damage instance of the
 *   attack, heat and burn included.
 * - **Parry** matches a melee hit, `ranged: false, tech: false`, and spends one die.
 * - **Deflect** matches a ranged hit. Its options are the dice counts the pool can pay; the picked
 *   count is spent and rolled, and any 5+ grants Resistance.
 * - **Feint and Trip** are named action clauses (`t_duelist:2#Feint`, `t_duelist:2#Trip`), so each
 *   is its own menu row at its own cost. Each targets an adjacent character and needs and spends one
 *   die.
 * - **Feint** puts `Feinting` on the duelist, partnered to the target, until the start of its next
 *   turn. Its movement then ignores engagement, all of it, since RAW names none in particular
 *   (`movementContext`), and the partner's reactions to it are suppressed: neither move checkpoint
 *   offers them, and a manual Overwatch or Covering Fire shot at the duelist is refused
 *   (`feintedBy`). Everyone else's reactions still fire.
 * - **Trip** forces an Agility save, Prone on a fail, and either way puts `Tripping` on the duelist,
 *   partnered to the target, until the end of the current turn (`this_turn`). `classifyOccupant`
 *   lets the duelist path through that one character's space but not end a move there. RAW forbids
 *   only ending the turn there; a move can't end on an occupied space anyway.
 */
const rank2 = {
  id: "t_duelist:2",
  effects: [
    onHit([{ op: "add_resource", key: POOL, delta: 1, max: 3 }], {
      match: { mount: "Main", weaponType: "Melee" },
      consumeResourceOnApply: { key: "t_duelist:2", max: 1 },
    }),
    {
      kind: "triggered",
      on: "damage",
      name: "Parry",
      match: { family: "damage", hit: true, ranged: false, tech: false },
      condition: hasDice(1),
      optional: true,
      frequency: "unlimited",
      effect: [spend(1), { op: "resist_pending_damage" }],
    },
    {
      kind: "triggered",
      on: "damage",
      name: "Deflect",
      match: { family: "damage", hit: true, ranged: true },
      condition: hasDice(1),
      optional: true,
      frequency: "unlimited",
      effect: [{ op: "choose", prompt: "deflect_dice", options: [1, 2, 3].map(deflect) }],
    },
    {
      kind: "action",
      activation: "free",
      name: "Feint",
      condition: adjacentWithDie,
      effect: [spend(1), { op: "add_status", status: "Feinting", target: "self", partner: "target", until: { kind: "turn", edge: "start", who: "target" } }],
    },
    {
      kind: "action",
      activation: "quick",
      name: "Trip",
      condition: adjacentWithDie,
      effect: [
        spend(1),
        { op: "force_save", actor: "target", stat: "agility", cause: "prone", on_fail: [status("Prone").add("target", UNTIL_REMOVED)] },
        { op: "add_status", status: "Tripping", target: "self", partner: "target", until: { kind: "this_turn" } },
      ],
    },
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
