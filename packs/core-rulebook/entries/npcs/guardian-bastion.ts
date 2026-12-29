import type { OverlayEntry } from "@lancer-vtt/rules";
import guardianGoliath from "./guardian-goliath";

/**
 * Guardian (Bastion, Trait): "Allied characters can use the Bastion for hard cover." The same text
 * as the Goliath's Guardian, so the same clause (`npcf_guardian_goliath`'s doc): one carrier-self
 * `coverToAllies: "hard"`. Rides `base.npcFeatureEffectIds`.
 */
export default {
  id: "npcf_guardian_bastion",
  effects: guardianGoliath.effects,
} satisfies OverlayEntry;
