import { onHit, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Gravity Rifle (Spacer template, Main Rifle): "[rules text omitted]
 *
 * ."
 *
 * A Hull save against the Spacer's Save Target; on a fail, a 10-space pull toward the attacker
 * (`forced_move` with `toward: "attacker"`, a straight walk that stops where the next space is
 * blocked). A pull that stopped against an obstruction before reaching the attacker records a
 * collision on the resolution ledger, which `collided(target, obstruction)` reads for the Prone;
 * ending adjacent to the attacker is the pull completing, not a collision. Prone has no printed
 * duration, so it lasts until the target stands. The carrier is the frozen weapon (`base.weapons`).
 */
export default {
  id: "npcf_gravity_rifle_spacer",
  effects: [
    onHit([
      {
        op: "force_save",
        actor: "target",
        stat: "hull",
        on_fail: [
          { op: "forced_move", dist: 10, target: "target", toward: "attacker" },
          { op: "if", cond: { op: "collided", who: "target", with: "obstruction" }, then: [status("Prone").add("target", UNTIL_REMOVED)] },
        ],
      },
    ]),
  ],
} satisfies OverlayEntry;
