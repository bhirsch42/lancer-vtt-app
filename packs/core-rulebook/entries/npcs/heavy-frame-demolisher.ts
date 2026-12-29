import type { OverlayEntry } from "@lancer-vtt/rules";
import heavyFrameGoliath from "./heavy-frame-goliath";

/**
 * Heavy Frame (Demolisher, Trait): "[rules text omitted]
 *  by smaller characters." The same text as the Goliath's Heavy Frame, so the same
 * clause (`npcf_heavy_frame_goliath`'s doc): Immunity to forced moves and Prone from smaller
 * characters. The Demolisher is Size 2, so a Size 1 character is smaller and a Size 2 one is not.
 * Rides `base.npcFeatureEffectIds`.
 */
export default {
  id: "npcf_heavy_frame_demolisher",
  effects: heavyFrameGoliath.effects,
} satisfies OverlayEntry;
