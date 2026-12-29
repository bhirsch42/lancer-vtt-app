import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Improved Armament (`cb_improved_armament`): "If your mech has fewer than three mounts (excluding
 * integrated mounts), it gains an additional Flex mount."
 *
 * No clauses: this is a mech-construction fact, not overlay vocabulary. It is wired one layer
 * down: `packages/domain/src/composedMounts.ts` appends the Flex mount, read off the bonus's
 * compendium `bonuses` row (`{ id: "add_mount", val: "flex", max: 3 }`; `max` is the "fewer than
 * three" cap), and stores it in `LoadoutData.improvedArmamentMount` so toggling the bonus off and
 * on keeps the equipped weapon (`decisions/0107` D1).
 */
export default {
  id: "cb_improved_armament",
  effects: [],
} satisfies OverlayEntry;
