import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Gunslinger rank 1 (Opening Argument): "Gain +1 Accuracy on the first attack roll you make with an
 * Auxiliary ranged weapon on your turn."
 *
 * One attacker-side modifier matched on `mount: "Auxiliary"` + `ranged`, gated on `on_turn(self)`
 * (an attack on someone else's turn, Overwatch above all, is out) and capped once per own turn
 * (`per: "own_turn"`), so "first" counts only Auxiliary ranged attacks, as Duelist 1's does. The
 * `ranged` fact is required: an Auxiliary mount can carry a melee weapon.
 *
 * Gunslinger rank 2 (From the Hip): "[rules text omitted]
 * . [rules text omitted]
 *
 *
 * :** the damage window (`damageApply.ts`, where Brace is offered), which opens on a hit
 *   before mitigation, so a hit Armor fully absorbs still counts. `ranged` is the `DamageEvent` fact
 *   (`resolve/attackFacts.ts`), false for melee and tech attacks. `hit: true` is RAW's "hits you": a
 *   Reliable weapon's floor on a miss opens the damage window too (for Rebound), and this clause
 *   must stay off it.
 * - **Offer:** `optional: true` makes `compileAuthoredOffers` raise a reaction offer to the carrier,
 *   gated on `reactionAvailable` and keyed by the entry id, so it spends the reaction and caps it
 *   1/round. `name` titles the prompt "Return Fire" (without it the card reads only "Use … reaction"). Reaction windows open only in sequenced combat.
 * - **Effect:** a weapon-picked `forced_attack` against the attacker. The offer's options are the
 *   carrier's Auxiliary ranged weapons that reach the attacker with line of sight and can fire
 *   (`forcedAttackPick.ts`), plus Decline; with none, there is no offer. The picked weapon's attack
 *   resolves in the same resolution, after the triggering hit (`referee/forcedAttacks.ts`).
 */
const rank1 = {
  id: "t_gunslinger:1",
  effects: [
    modifier(
      { attackerAccuracy: 1, consumeResourceOnApply: { key: "t_gunslinger:1", max: 1, per: "own_turn" } },
      { when: { op: "on_turn", who: "self" }, match: { mount: "Auxiliary", ranged: true } },
    ),
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_gunslinger:2",
  effects: [
    {
      kind: "triggered",
      on: "damage",
      match: { family: "damage", ranged: true, hit: true },
      name: "Return Fire",
      optional: true,
      effect: [{ op: "forced_attack", weapon: { pick: { mount: "Auxiliary", ranged: true, reach: "range" } }, target: "attacker" }],
    },
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
