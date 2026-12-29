import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Fortress (Priest, optional Trait), Core p.306: "[rules text omitted]."
 *
 * The v3 fixture carries the Accuracy half as `{ id: "systems", accuracy: 2 }`, which spawn's stat
 * fold skips (it moves a roll, not a number). Two modifiers carry both halves at roll time: a
 * `saveCheckBonus` scoped to Systems saves (not checks), and Difficulty on a tech attack against the
 * carrier as a target-side `targetAccuracy`, the shape Black ICE Module uses.
 *
 * Hardened Target is a base Priest feature and supplies the +1 (`npcf_hardened_target_priest`), so this entry adds the other +2 to each half, as the v3 fixture's own `{ id: "systems", accuracy: 2 }` does. A Priest always carries both.
 */
export default {
  id: "npcf_fortress_priest",
  effects: [
    { kind: "modifier", mod: { saveCheckBonus: 2, saveScope: { stat: "systems", roll: "save" } } },
    { kind: "modifier", match: { family: "attack", tech: true }, mod: { targetAccuracy: -2 } },
  ],
} satisfies OverlayEntry;
