import { and, onAttack, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Exemplar rank 1 ([rules text omitted] a hostile
 * character within Range 3, hit or miss, you may give them the Exemplar's Mark as a free action.
 * Characters can only have one Exemplar's Mark at a time – new marks from any character replace
 * existing marks. The character has the Exemplar's Mark until the start of your next turn, and
 * while they have it, you gain the Valiant Aid Reaction: 1/round, when an ally makes an attack
 * against a character with your Exemplar's Mark and misses, they may reroll the attack, and must
 * use the new result even if it's worse."
 *
 * **The mark.** A declared-phase trigger (before the roll, so "hit or miss" holds), gated on it
 * being the Exemplar's own turn (`on_turn`; an Overwatch on someone else's turn never marks) and on
 * the target being hostile and within Range 3 (`range_to`, read off the live map; an unplaced
 * combatant reads false). "The first time" is a once-per-own-turn cap (`per: "own_turn"`) on that
 * same gate, so an attack at a target out of range or friendly spends nothing and the next
 * qualifying attack still marks. The cap is spent by a separate effect-less clause with the same
 * gate and key, because the mark clause's own cap is checked after its opt-in and a decline would
 * spend nothing: with the spender, declining the first qualifying attack forfeits the mark for the
 * turn, as RAW's "the first time … you may" does. Both clauses read the cap before either spend
 * lands, so the first qualifying attack still marks. It removes any mark already
 * on the target, whoever placed it, then adds this Exemplar's mark until the start of its next
 * turn; `add_status` stamps `source` = the Exemplar. The replace is per target (`decisions/0125`):
 * two Exemplars may mark two enemies, and a second mark on the same target replaces the first.
 * One Exemplar never holds two live marks, so there is no cross-target cleanup. The remove-then-add
 * pair refreshes a same-target mark because `add_status` sees the queued removal.
 *
 * "You may" is an opt-in (`requiresOptIn`, `decisions/0127`): the intent must carry
 * `optIn:exemplar_mark = "true"`, anything else declines. `optInDefault: true`, because declining
 * on the first attack forfeits the mark for the whole turn.
 *
 * **Valiant Aid** lives on the `Exemplar's Mark` status entry (`entries/statuses/exemplars-mark.ts`):
 * an optional miss clause that `compileValiantAidOffers` (`toHitReactionRegistry.ts`) offers to the
 * mark's `source`, gated on that Exemplar's live reaction budget. No standing reaction grant is
 * needed; each offer is compiled from live state.
 *
 * Exemplar rank 2 (Punishment): "1/round, when the character with your Mark attacks a character
 * within Range 3 of you, other than you, they trigger your Overwatch."
 *
 * A bystander reaction (`bystander: true`): the Exemplar is neither the attacker nor the target,
 * so `compileBystanderOffers` (`toHitReactionRegistry.ts`) offers it on the attack outcome against
 * the marked character, hit or miss. The condition binds `self` to the Exemplar: the attacker carries the
 * mark this Exemplar placed, and the attack's target is within Range 3 of it. "Other than you"
 * needs no predicate: the scan never treats the attack's target as a bystander.
 *
 * The effect is the Overwatch: a weapon-picked `forced_attack` on the marked attacker, offered
 * once per weapon whose Threat reaches it with line of sight and that may Overwatch (not
 * Ordnance, not Superheavy), plus Decline. With no such weapon there is no offer. It resolves
 * after the triggering attack. Accepting spends the talent's 1/round and the Exemplar's
 * `overwatch` (`alsoSpends`); either already spent this round, and there is no offer.
 */
const mark = status("Exemplar's Mark");
/** Rank 1's mark-grant gate: on the Exemplar's own turn, a hostile target within Range 3. */
const markable = and(
  { op: "on_turn", who: "self" },
  { op: "hostile_to", who: "target", relativeTo: "attacker" },
  { op: "range_to", who: "target", relativeTo: "self", max: 3 },
);
/** "The first time on your turn": one markable attack per own turn. */
const firstMarkable = { key: "t_exemplar:1", max: 1, per: "own_turn" } as const;

const rank1 = {
  id: "t_exemplar:1",
  effects: [
    onAttack({ phase: "declared" }, [], { when: markable, consumeResourceOnApply: firstMarkable }),
    onAttack(
      { phase: "declared" },
      [mark.remove("target"), mark.add("target", { kind: "turn", edge: "start", who: "source" })],
      {
        when: markable,
        name: "exemplar_mark",
        requiresOptIn: true,
        optInDefault: true,
        consumeResourceOnApply: firstMarkable,
      },
    ),
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_exemplar:2",
  effects: [
    onAttack({}, [{ op: "forced_attack", weapon: { pick: { reach: "threat" } }, target: "attacker" }], {
      when: and(mark.isOn("attacker", { actor: "self" }), { op: "range_to", who: "target", relativeTo: "self", max: 3 }),
      name: "Punishment",
      optional: true,
      bystander: true,
      alsoSpends: ["overwatch"],
    }),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
