import { modifier, not, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Crush Targeting Target: the status the Goliath's CRUSH TARGETING (Core p.300) plants, until the
 * start of the Goliath's next turn (`npcf_crush_targeting_goliath` authors the grant and its
 * expiry). From the marked character's side: "[rules text omitted]
 * ." (The v3
 * compendium's structured text says "difficulty"; the PDF's icon is lost in extraction, and
 * `decisions/0122` sends the number to the data. The feature entry has the reasoning.)
 *
 * `attackerAccuracy: -3` is an attacker-side facet, gathered off the marked combatant's own
 * statuses during its own attack (negative is Difficulty). The gate is
 * `not(has_status { who: "attacker", source: { actor: "target" } })`: `attacker` is the marked
 * character, `source` is whoever it is attacking, so the predicate asks "is my target the Goliath
 * that marked me?" and the Difficulty applies to every other target, a different Goliath included
 * (each Goliath's mark is its own instance with its own `source`).
 */
export default {
  id: "Crush Targeting Target",
  effects: [
    modifier(
      { attackerAccuracy: -3 },
      {
        when: not({
          op: "has_status",
          who: "attacker",
          status: "Crush Targeting Target",
          source: { actor: "target" },
        }),
      },
    ),
  ],
} satisfies OverlayEntry;
