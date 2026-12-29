import { onHit, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Hunker Down (Assault, Reaction, 1/round), Core p.290. Trigger: "[rules text omitted]
 *  attack."
 *
 * One optional clause on the attack outcome, which is RAW's own timing ("damage
 * hasn't been rolled yet"). `effect: []` is complete, not a stub: `compileHitOffers`
 * (`packages/rules/src/encounter/toHitReactionRegistry.ts`) never interprets a clause's effect
 * there; accepting the offer sets the outcome's `resistant` bit directly. The 1/round cap is the
 * carrier's reaction budget keyed on this entry's id (`reactionAvailable`/`spendReactionBy`).
 */
export default {
  id: "npcf_hunker_down_assault",
  effects: [onHit([], { optional: true })],
} satisfies OverlayEntry;
