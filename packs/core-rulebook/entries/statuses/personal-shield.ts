import { modifier, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Personal Shield: the status `t_black_thumb:1` (Flesh to Metal, Long Rim) plants on the pilot when
 * they dismount, `until: scene`. Long Rim is in neither `decisions/0122` source, so
 * `@massif/long-rim-data` (`lib/talents.json`) is the sole authority: "When you DISMOUNT, your
 * pilot gains a personal shield. The next time your pilot would take damage, reduce that damage to
 * 0, then the shield disperses. Otherwise, it disperses at the end of the scene. You can only have
 * one personal shield at once, and any shields created replace the last one."
 *
 * Two clauses. Damage immunity (the narrow `damage` arm; RAW names no status or movement
 * protection, `decisions/0126`) nullifies the hit: the damage step is flagged immune, no HP moves.
 * An automatic damage clause removes the status: the dispersal.
 *
 * Not `consumeOnHit`: under `interactive: true` it asks the ATTACKER, with Lock On's prompt,
 * whether the defender's shield disperses, and makes a mandatory effect optional.
 *
 * The immunity is read on attack damage (`resolve/damageApply.ts`) and at every non-attack damage
 * site (`nonAttackImmune`: burn, dangerous terrain, mines, bulldoze, the meltdown blast, Jockey Menu,
 * GM damage, the `damage`/`extra_damage` atoms). Each non-attack site deals 0 and still reports the
 * hit, so the dispersal fires there as well. A GM heat adjudication is not damage and does neither.
 *
 * Disclosed approximations:
 * - A hit Armor would have reduced to 0 still disperses it: the attack-path clause fires before
 *   mitigation, so no predicate can read the final figure.
 * - Attack damage taken while no turn is in progress is nullified without dispersing it
 *   (`gatherReaction`'s phase gate).
 * - A miss never disperses it; RAW agrees ("would take damage").
 *
 * One at a time: `add_status` is a no-op on a name already present, and the instances would be
 * identical, so replace-vs-keep is unobservable.
 */
const shield = status("Personal Shield");

export default {
  id: shield.name,
  effects: [
    modifier({ immunity: [{ kind: "damage" }] }),
    { kind: "triggered", on: "damage", effect: [shield.remove()] },
  ],
} satisfies OverlayEntry;
