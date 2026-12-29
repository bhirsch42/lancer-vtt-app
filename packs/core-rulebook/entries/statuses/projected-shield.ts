import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Projected Shield: the status `ms_type_3_projected_shield` (GMS) plants on the nominee, with the
 * Protocol user as its `partner`: "Nominate a character within line of sight: all ranged or melee
 * attacks that they make against you or that you make against them gain +2 Difficulty until the
 * start of your next turn" (Core p.121). One modifier per direction, keyed on the partner
 * (`target_is` / `attacker_is`). Both are matched to `tech: false`: RAW names ranged and melee
 * attacks only, so a tech attack (Invade, a Quick/Full Tech attack) between the pair is unaffected.
 */
export default {
  id: "Projected Shield",
  effects: [
    modifier({ attackerAccuracy: -2 }, { match: { tech: false }, when: { op: "target_is", who: "partner" } }),
    modifier({ targetAccuracy: -2 }, { match: { tech: false }, when: { op: "attacker_is", who: "partner" } }),
  ],
} satisfies OverlayEntry;
