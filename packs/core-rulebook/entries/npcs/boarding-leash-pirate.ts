import { not, onHit, or, status, UNTIL_REMOVED, type OverlayEntry, type Predicate } from "@lancer-vtt/rules";

/**
 * Boarding Leash (Pirate template, Heavy Melee, Thrown 5): "[rules text omitted]
 * ."
 *
 * A Hull save against the Pirate's Save Target; on a fail, a pull toward the attacker far enough to
 * cover a Thrown 5 shot (`forced_move` with `toward: "attacker"`, which stops adjacent), then the
 * same mutual bind GRAPPLE's hit lands (`act_grapple` in `seedEntries.ts`): Grappled on each,
 * partner-stamped to the other, and Engaged on both. The bind is gated on the pull ending adjacent,
 * so a pull stopped short grapples nothing. Atom conditions read the pre-resolution board, so
 * `adjacent_to` can't see where the pull left the target; the gate reads the pull's own outcome
 * instead: a pull toward a combatant that stops short records a collision (an obstruction, or a
 * character it couldn't end on), and one that reaches the attacker records none. The carrier is
 * the frozen weapon (`base.weapons`). Retrieving the thrown leash stays the Thrown tag's advisory.
 */
const stoppedShort: Predicate = or({ op: "collided", who: "target", with: "obstruction" }, { op: "collided", who: "target", with: "character" });
export default {
  id: "npcf_boarding_leash_pirate",
  effects: [
    onHit([
      {
        op: "force_save",
        actor: "target",
        stat: "hull",
        on_fail: [
          { op: "forced_move", dist: 5, target: "target", toward: "attacker" },
          {
            op: "if",
            cond: not(stoppedShort),
            then: [
              { op: "add_status", status: "Grappled", until: UNTIL_REMOVED, target: "target", partner: "attacker" },
              { op: "add_status", status: "Grappled", until: UNTIL_REMOVED, target: "attacker", partner: "target" },
              status("Engaged").add("target", UNTIL_REMOVED),
              status("Engaged").add("attacker", UNTIL_REMOVED),
            ],
          },
        ],
      },
    ]),
  ],
} satisfies OverlayEntry;
