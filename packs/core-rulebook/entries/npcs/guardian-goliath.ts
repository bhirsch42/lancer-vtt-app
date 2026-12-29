import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Guardian (Goliath, Trait), Core p.300: "[rules text omitted]
 * ."
 *
 * One carrier-self modifier, `coverToAllies: "hard"`. `alliedCoverCells` (`seed.ts`) returns the
 * footprint of every placed, non-Destroyed character on the target's own side (other than the
 * target and the attacker) whose fold carries this facet, and `terrainVisibility` treats those
 * cells as hard cover. Both halves of RAW are engine-enforced: "allied" is the target's own side
 * (the Goliath grants itself no cover, and never covers an enemy), and "adjacent" is the ordinary
 * cover geometry, so an ally right behind the Goliath reads hard cover and one two spaces back
 * reads soft. The cover fold (`foldAttackCover`) and the AI's `coverBetween` both read it.
 *
 * The compendium feature is `type: "Trait"`, so it rides `base.npcFeatureEffectIds`.
 *
 * Gaps: the browser's cover read-out and range wash call `terrainVisibility` without the allied
 * cells, so the browser doesn't show Guardian's cover even though the resolver applies it. Watchful
 * Guardian (optional: allies using the cover gain Resistance) isn't authored; it needs a "this
 * cover came from that character" fact the cover fold doesn't expose.
 */
export default {
  id: "npcf_guardian_goliath",
  effects: [{ kind: "modifier", mod: { coverToAllies: "hard" } }],
} satisfies OverlayEntry;
