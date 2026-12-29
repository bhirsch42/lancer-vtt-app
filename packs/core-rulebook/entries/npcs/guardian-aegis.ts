import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Guardian (Aegis, optional Trait), Core p.287: "Adjacent allied characters can use the Aegis for
 * hard cover." The v3 fixture's `effect` string drops "Adjacent"; the book governs meaning
 * (`decisions/0122`) and every other printed GUARDIAN says "Adjacent allied characters", so the
 * adjacency reading is authored.
 *
 * Two `confer: "adjacent_allies_only"` modifiers (RAW never gives the Aegis its own cover), which
 * `gatherConferredModifiers` (`effects/loader.ts`) hands to each footprint-adjacent ally's target
 * fold. Cover is ranged-only, and RAW cover doesn't stack (p.66), so they key on the target's
 * settled cover degree (`match.cover`, populated because `foldAttackCover` runs first) and top the
 * ally up to exactly hard cover (-2):
 *   - no cover: -2;
 *   - soft cover (already -1): -1 more;
 *   - hard cover: no clause, nothing added.
 * A thrown melee weapon is subject to cover in RAW but reads `ranged: false`, so Guardian misses
 * it (a two-weapon corner).
 *
 * Not checked, and named in each clause's `spatialRiderDeferred` (which, unlike a target-side
 * `mod.advisory`, the fold surfaces into warnings): line of fire through the Aegis, RAW's
 * same-SIZE-or-smaller limit, and SEEKING. A SEEKING weapon ignores cover, but `foldAttackCover`
 * short-circuits it to `cover: "none"`, so the no-cover clause fires and the ally gets -2 where RAW
 * gives 0. The entry test pins that over-inclusion in open ground and behind soft and hard terrain.
 *
 * Open vocabulary demands:
 * - `combatant_as_cover_source`: a side-scoped real cover source (`objectContributions` grants
 *   cover to both sides and no atom can attach an `objectProfile`). It would close the spatial
 *   half, and SEEKING with it.
 * - `modifier_size_predicate`: `StatPredicate` has no `size` read.
 * - `attack_match_weapon_tag`: `AttackMatch` has no weapon-tag facet, so SEEKING can't be excluded.
 * - `surface_target_side_advisories`: `attackModifiers.ts` surfaces only the attacker's
 *   `mod.advisory`, which is why the GM text rides `spatialRiderDeferred`.
 */
/** A ranged attack on an adjacent ally in `cover`: add `targetAccuracy` to reach hard cover. */
function toHardCover(cover: "none" | "soft", targetAccuracy: number, spatialRiderDeferred: string) {
  return { ...modifier({ targetAccuracy, spatialRiderDeferred }, { match: { ranged: true, cover } }), confer: "adjacent_allies_only" as const };
}

export default {
  id: "npcf_guardian_aegis",
  effects: [
    toHardCover(
      "none",
      -2,
      "Guardian (Aegis, Core p.287) — the adjacent ally is being treated as having HARD cover from the Aegis (-2). DEFERRED SPATIAL HALF, GM please check THREE things, and waive this modifier by hand whenever any of them does not hold: (1) the engine does NOT verify the Aegis actually stands between the shooter and the ally (any footprint-adjacent same-side ally gets this, from every direction); (2) it does NOT apply RAW's same-SIZE-or-smaller hard-cover limit (Core p.66) — the Aegis is SIZE 1, so a larger ally should not benefit; (3) OVER-INCLUSIVE AGAINST SEEKING — a SEEKING weapon ignores cover entirely (Core p.65: \"Powerful SEEKING weapons completely ignore cover and line of sight\"; tag text Core p.105), and the engine's own cover fold DOES exempt Seeking, but this conferred -2 is not gated on the firing weapon's tags and still lands. A SEEKING attack into the Aegis's huddle should get NOTHING from Guardian; today it eats -2, in open ground and behind terrain cover alike.",
    ),
    toHardCover(
      "soft",
      -1,
      "Guardian (Aegis, Core p.287) — the adjacent ally already stands in SOFT cover (-1), so Guardian UPGRADES that to hard (-2 total) instead of stacking on top of it, per RAW Core p.66: \"Characters can only benefit from one type of cover at a time – their benefits don't stack.\" Same deferred spatial half as the no-cover clause: no line-of-fire check against the Aegis, no same-SIZE-or-smaller limit. A SEEKING attacker never reaches THIS clause — the cover fold exempts Seeking, so the attack's settled cover degree reads \"none\" and the -2 clause fires instead; see that clause's rider for the SEEKING over-inclusion, which is where it is disclosed.",
    ),
  ],
} satisfies OverlayEntry;
