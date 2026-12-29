import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Fortress (Ultra template, optional Trait), Core p.323: "[rules text omitted]."
 *
 * The v3 fixture carries the Accuracy half as `{ id: "systems", accuracy: 3 }`, which spawn's stat
 * fold skips (it moves a roll, not a number). Two modifiers carry both halves at roll time: a
 * `saveCheckBonus` scoped to Systems saves (not checks), and Difficulty on a tech attack against the
 * carrier as a target-side `targetAccuracy`, the shape Black ICE Module uses.
 */
export default {
  id: "npcf_fortress_ultra",
  effects: [
    { kind: "modifier", mod: { saveCheckBonus: 3, saveScope: { stat: "systems", roll: "save" } } },
    { kind: "modifier", match: { family: "attack", tech: true }, mod: { targetAccuracy: -3 } },
  ],
} satisfies OverlayEntry;
