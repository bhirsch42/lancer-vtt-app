import { modifier, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Stay of Execution: the status `ms_stay_of_execution` (HORUS Lich, Long Rim) plants: "Your target
 * gains Immunity to all damage and effects from external sources until the end of their next turn,
 * at which point they become STUNNED until the end of their following turn. Nothing can prevent or
 * clear this condition..."
 *
 * `damage_and_effects`, not `all` (`decisions/0126`): RAW never says the target can't be moved or
 * targeted, and the core book treats immunity and untargetability as separate axes (the Biological
 * tag, p.71). So the scope is honored at the status, damage and tech read-sites but not by
 * `hasBlanketImmunity`: the target stays force-movable and targetable.
 *
 * The Stun rides the status's own loss. The immunity is already gone when that handler runs, so
 * the Stun is not blocked by it.
 */
export default {
  id: "Stay of Execution",
  effects: [
    modifier({ immunity: [{ kind: "damage_and_effects" }] }),
    {
      kind: "triggered",
      on: "status",
      match: { family: "status", change: "lost", reason: "expired" },
      effect: [status("Stunned").add("self", { kind: "turn", edge: "end", who: "target" })],
    },
  ],
} satisfies OverlayEntry;
