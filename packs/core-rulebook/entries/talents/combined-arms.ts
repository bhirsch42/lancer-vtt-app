import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Combined Arms rank 1 ([rules text omitted]
 * adjacent to you count as having soft cover."
 *
 * Two `softCover` clauses: the attack cover fold floors a ranged attack's cover to soft (+1
 * Difficulty, `foldAttackCover`), so it doesn't stack with other cover, Seeking ignores it, and
 * Markerlight's mark strips it.
 * - **You:** gated on `has_status(target, Engaged)`. `grantsSoftCover` binds the carrier as
 *   `target`.
 * - **Adjacent allies:** `confer: "adjacent_allies"` (the confer gather checks adjacency and side),
 *   gated on `who: "partner"`, which for a conferred clause is the granting carrier: RAW's
 *   "as long as *you're* Engaged", not the ally.
 *
 * The conferred clause also folds into the carrier's own gather (RAW's "you and"), but there
 * `partner` is its grapple partner, so it adds nothing unless the carrier is grappling.
 *
 * **Combined Arms rank 2 (CQB-Trained):** "You don't gain Difficulty from being Engaged." The seed
 * `Engaged` status gives the attacker −1 Accuracy on ranged attacks; this attacker-side +1 on the
 * same `ranged` match, gated on the carrier being Engaged (`self` is the attacker on both fold
 * sides), cancels it exactly. Melee and tech attacks are untouched on both sides.
 */
const rangedAttack = { match: { ranged: true } } as const;
const engaged = (who: "self" | "target" | "partner") => ({ op: "has_status", status: "Engaged", who }) as const;

const rank1 = {
  id: "t_combined_arms:1",
  effects: [
    modifier({ softCover: true }, { when: engaged("target") }),
    { ...modifier({ softCover: true }, { when: engaged("partner") }), confer: "adjacent_allies" },
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_combined_arms:2",
  effects: [
    modifier(
      {
        advisory:
          "CQB-Trained: cancels the carrier's own Engaged ranged-Difficulty exactly (Engaged's seed entry contributes -1 attackerAccuracy on the same ranged-attack gate; this +1 nets to 0, never a bonus when not Engaged).",
        attackerAccuracy: 1,
      },
      { ...rangedAttack, when: engaged("self") },
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
