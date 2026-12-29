import type { OverlayEntry } from "@lancer-vtt/rules";
import guardianGoliath from "./guardian-goliath";

/**
 * Guardian (Sentinel, Trait): "Allied characters can use the Sentinel for hard cover." The same
 * text as the Goliath's Guardian, so the same clause (`npcf_guardian_goliath`'s doc): one
 * carrier-self `coverToAllies: "hard"`. Rides `base.npcFeatureEffectIds`.
 */
export default {
  id: "npcf_guardian_sentinel",
  effects: guardianGoliath.effects,
} satisfies OverlayEntry;
