import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Bondmate: the pairing status Bonded presumes (`t_bonded`). Deploying both mechs of a roster
 * Bondmate pair plants it on the Bonded one, partnered to the other (`bondmatePlantSteps`); the
 * CLI's `status add --partner` sets one by hand.
 *
 * Rank 2 (Sundance), Intercede: "You are adjacent to your Bondmate (pilot or mech) and they take
 * damage from a source within your line of sight. You may take the damage instead." Modeled as an
 * optional `protector` damage clause that redirects the pending damage. Rank 1's +1 Accuracy lives
 * on `t_bonded:1` itself (`entries/talents/bonded.ts`), which reads this status's `partner`.
 * The clause is gated on the protector (`self`, the status carrier) holding `t_bonded:2`
 * (`has_effect_id`), so a rank-1 Bondmate gets no offer. It is offered on an attack's damage and on
 * every non-attack damage with a positioned source; see `entries/talents/bonded.ts`.
 */
export default {
  id: "Bondmate",
  effects: [
    {
      kind: "triggered",
      name: "intercede",
      on: "damage",
      optional: true,
      protector: true,
      condition: { op: "has_effect_id", who: "self", id: "t_bonded:2" },
      effect: [{ op: "redirect_pending_damage" }],
    },
  ],
} satisfies OverlayEntry;
