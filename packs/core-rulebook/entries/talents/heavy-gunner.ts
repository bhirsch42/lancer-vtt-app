import { COVERING_FIRE_REACTION, onHit, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Heavy Gunner rank 1 (Covering Fire):** a quick action against a character within line of sight
 * and Range of one of your Heavy ranged weapons, within 10 spaces: it is Impaired until the start
 * of your next turn; if it moves more than 1 space it clears Impaired, but you may attack it as a
 * reaction with a Heavy ranged weapon for half damage, Heat and Burn, ending the effect. It affects
 * one character at a time and ends if the target damages you.
 *
 * The action adds Impaired and `Covering Fire Mark` to the target and `Covering Fire Watcher` to
 * the caster, all until the start of the caster's next turn. The two status entries carry the
 * rest (`entries/statuses/covering-fire-mark.ts`, `covering-fire-watcher.ts`):
 * - the Mark clears Impaired on a move over 1 space and offers the caster the reaction attack
 *   (`compileAuthoredMoveReactionOffers`, routed to the Mark's `source`);
 * - the reaction shot is recognized by `reactionShotGrant`
 *   (`packages/rules/src/encounter/economy/coveringFire.ts`): a reaction attack with a Heavy ranged
 *   weapon at a target carrying the caster's Mark. It is gated on the weapon's Range and line of
 *   sight (not Overwatch's Threat, and Ordnance may fire it), spends the `covering_fire` reaction,
 *   and the room halves it. A non-Heavy weapon stays an ordinary Overwatch. It keys on the literal
 *   status name `"Covering Fire Mark"`: renaming the status silently turns the shot into Overwatch;
 * - the Watcher clears both statuses when the marked character damages the caster
 *   (`decisions/0108` §2).
 *
 * One mark at a time, by three removals before the adds. `remove_status` on the target clears a
 * rival caster's mark there; `remove_status_from_source` clears this caster's own earlier Mark and
 * Watcher wherever they are. Keep the bare `remove_status` first: on a same-target recast both
 * match one instance, and undo replays inverses in reverse, so the fully-faceted inverse must land
 * first to restore the original expiry and source.
 *
 * The cast's reach is engine-checked outside this entry (`checkCoveringFireCast` in `economy/coveringFire.ts`,
 * run by the room's activate gates): within 10, within the longest Range among the caster's
 * working Heavy ranged weapons, and in line of sight; no such weapon refuses the cast. It can't
 * live here: an activation has no weapon facts, so a `weapon_mount_class` gate would always fail.
 *
 * **Heavy Gunner rank 2 ([rules text omitted] the
 * attack reaction granted by that talent, your target is Immobilized until the end of their next
 * turn." A hit rider gated on `match.reaction: "covering_fire"`, the attack-family fact
 * `reactionAttackName` sets from `reactionShotGrant`: a Heavy ranged reaction attack at a target
 * carrying this attacker's Mark. Any other hit on the marked target, Overwatch included, does not
 * Immobilize.
 */
const mark = status("Covering Fire Mark");
const watcher = status("Covering Fire Watcher");
const untilMyNextTurnStart = { kind: "turn", edge: "start", who: "source" } as const;

const rank1 = {
  id: "t_heavy_gunner:1",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        mark.remove("target"),
        { op: "remove_status_from_source", status: mark.name },
        { op: "remove_status_from_source", status: watcher.name },
        status("Impaired").add("target", untilMyNextTurnStart),
        mark.add("target", untilMyNextTurnStart),
        watcher.add("self", untilMyNextTurnStart),
      ],
    },
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_heavy_gunner:2",
  effects: [onHit([status("Immobilized").add("target", { kind: "turn", edge: "end", who: "target" })], { match: { reaction: COVERING_FIRE_REACTION } })],
} satisfies OverlayEntry;

export default [rank1, rank2];
