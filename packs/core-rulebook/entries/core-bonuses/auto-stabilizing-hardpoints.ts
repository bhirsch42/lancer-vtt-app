import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Auto-Stabilizing Hardpoints (`cb_auto_stabilizing_hardpoints`): "Choose one mount. Weapons
 * attached to this mount gain +1 Accuracy."
 *
 * One unconditional `attackerAccuracy: 1` modifier. The mount choice is not modeled, so the +1
 * applies to every weapon the carrier fires. No attack-kind gate exists for "weapons", so it also
 * reaches tech attacks and Ram/Grapple (an over-grant; unfielded).
 */
export default {
  id: "cb_auto_stabilizing_hardpoints",
  effects: [
    {
      kind: "modifier",
      mod: {
        attackerAccuracy: 1,
      },
    },
  ],
} satisfies OverlayEntry;
