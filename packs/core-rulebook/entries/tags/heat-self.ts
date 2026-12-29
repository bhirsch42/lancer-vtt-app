import { modifier, VAL, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Heat (Self): "Immediately after using this weapon or system, the user takes {VAL} Heat," on a hit
 * or a miss (Core pp.104-106). A recorded tag rider: the engine applies it off the frozen profile.
 */
export default {
  id: "tg_heat_self",
  effects: [modifier({ tag: { name: "selfHeat", val: VAL } })],
} satisfies OverlayEntry;
