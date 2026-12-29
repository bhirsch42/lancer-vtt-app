import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * High-Stress Mag Clamps (`ms_high_stress_mag_clamps`): "You treat all solid surfaces as flat ground
 * for the purposes of movement; you can move across them normally instead of climbing, although you
 * begin to fall if you are knocked Prone."
 *
 * No clauses, by ruling (`ruledNarrative`): the board has no vertical axis, so there is no climbing
 * to waive and no height to fall from.
 */
export default {
  id: "ms_high_stress_mag_clamps",
  ruledNarrative: {
    reason: "RAW's two clauses both need a vertical axis the engine does not have (`Cell` is 2D): walking surfaces instead of climbing them waives a climb penalty that never applies, and falling when knocked Prone off a wall has no height to fall from. The same reading as the Cable Winch's climb.",
    ruling: "Driver pick 2026-10-04, open to the developer: `projects/ll1-features.md` 12.4 and Accepted advisories (high_stress_mag_clamps).",
  },
  effects: [],
} satisfies OverlayEntry;
