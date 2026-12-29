import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Steady Aim: not a RAW status. `t_crack_shot:1`'s protocol ("As a protocol, become Immobilized
 * until the start of your next turn; IF YOU DO, gain +1 Accuracy on all attacks you make with
 * Rifles") plants it alongside Immobilized, with the same expiry, so the talent's Rifle bonus can
 * gate on the protocol having been used rather than on weapon type alone (`decisions/0083`).
 *
 * A pure marker: the +1 lives on `t_crack_shot:1`, gated on `has_status(self, "Steady Aim")`.
 */
export default {
  id: "Steady Aim",
  effects: [],
} satisfies OverlayEntry;
