import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Grenade (Core p.105): "as a quick action, this explosive can be thrown to a space within line of
 * sight and Range." A classifier: each grenade's own action clause carries the throw.
 */
export default {
  id: "tg_grenade",
  effects: [],
} satisfies OverlayEntry;
