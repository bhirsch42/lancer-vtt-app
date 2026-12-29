import { onHit, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Markerlight (`ms_markerlight`), Full Tech action: "Make a tech attack against a character within
 * Sensors and line of sight. On a success, they take 2 heat, Lock On, and cannot benefit from soft
 * cover until the Lock On is cleared; additionally, once before the start of your next turn, when
 * an allied character hits your target, you may declare as a reaction that they have hit a weak
 * spot. If it wasn't already, the attack becomes a critical hit."
 *
 * A partial: the on-hit 2 heat, Lock On and the soft-cover denial are mechanized. The denial is the
 * `Markerlit` mark (`entries/statuses/markerlit.ts`), whose `deniesSoftCover` holds while the
 * target keeps a Lock On. The mark is tied to the Lock On (`{ kind: "while_status" }`): however the
 * Lock On clears, the referee's status-tie sweep clears the mark with it. The tech attack is fired as
 * `request_attack{tech:true, weapon:"ms_markerlight:0"}`, the composite id minted at spawn. The
 * clause is gathered only through the system vector (`gatherSystemHandlers`); the weapon vector's
 * exact lookup misses a composite id, so it can't fire twice. The system vector sees every attack
 * the carrier makes, so `match.actionId: "ms_markerlight:0"` keeps the clause to this attack
 * alone. It is authored as a `triggered` clause, like `act_invade`, because the tech attack is a
 * roll. The Full Tech cost is the economy layer's.
 *
 * Open vocabulary demands:
 * - `third_party_reaction_on_ally_hit` (step, shared with `ms_turret_drones`): detecting an ally's
 *   hit on your target. The attack outcome's reactions (`toHitReactionRegistry.ts`) serve Turret
 *   Drones; it has no Markerlight carrier.
 * - `retroactive_attack_crit_upgrade` (step): turning another combatant's already-resolved hit into
 *   a crit. The "once before the start of your next turn" cap rides whatever closes this.
 */
export const MARKERLIT = "Markerlit";
/** Lasts while the target holds the Lock On this hit lands. */
const WHILE_LOCKED_ON = { kind: "while_status", status: "Lock On" } as const;

export default {
  id: "ms_markerlight",
  effects: [
    onHit([{ op: "add_heat", target: "target", amount: 2 }, status("Lock On").add("target", UNTIL_REMOVED), status(MARKERLIT).add("target", WHILE_LOCKED_ON)], {
      match: { actionId: "ms_markerlight:0" },
    }),
  ],
} satisfies OverlayEntry;
