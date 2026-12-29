import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Inaccurate: "Attacks made with this weapon receive +{VAL} Difficulty." Every published carrier
 * has no value, so it is +1 Difficulty (Core p.105).
 */
export default {
  id: "tg_inaccurate",
  effects: [modifier({ attackerAccuracy: -1 })],
} satisfies OverlayEntry;
