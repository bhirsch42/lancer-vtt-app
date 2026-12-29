import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Hardened Target (Veteran template, optional Trait), Core p.324: "[rules text omitted]."
 *
 * The v3 fixture carries the Accuracy half as `{ id: "systems", accuracy: 1 }`, which spawn's stat
 * fold skips (it moves a roll, not a number). Two modifiers carry both halves at roll time: a
 * `saveCheckBonus` scoped to Systems saves (not checks), and Difficulty on a tech attack against the
 * carrier as a target-side `targetAccuracy`, the shape Black ICE Module uses.
 */
export default {
  id: "npcf_hardened_target_veteran",
  effects: [
    { kind: "modifier", mod: { saveCheckBonus: 1, saveScope: { stat: "systems", roll: "save" } } },
    { kind: "modifier", match: { family: "attack", tech: true }, mod: { targetAccuracy: -1 } },
  ],
} satisfies OverlayEntry;
