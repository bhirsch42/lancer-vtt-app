import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Mount Retrofitting (`cb_mount_retrofitting`): "Replace one mount with a Main/Aux mount."
 *
 * No clauses: a mount-type swap is a mech-construction fact, not overlay vocabulary. It is wired
 * through the `retrofit_mount` roster command (`packages/domain/src/reducer.ts`), gated on holding
 * this bonus and limited to one native mount. `composedMounts.ts`'s `applyRetrofitInPlace`
 * presents that mount as Main/Aux only while the bonus is held (`decisions/0107` D3).
 */
export default {
  id: "cb_mount_retrofitting",
  effects: [],
} satisfies OverlayEntry;
