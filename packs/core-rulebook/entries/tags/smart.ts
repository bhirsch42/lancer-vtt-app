import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Smart (Core p.105): "all attacks with this weapon – including melee and ranged attacks – use the
 * target's E-Defense instead of Evasion. Targets with no E-Defense count as having 8 E-Defense." A
 * recorded tag rider: the engine applies it off the frozen profile.
 */
export default {
  id: "tg_smart",
  effects: [modifier({ tag: { name: "smart" } })],
} satisfies OverlayEntry;
