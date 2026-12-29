import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Accurate: "Attacks made with this weapon get +{VAL} Accuracy." Every published carrier has no
 * value, so it is +1 Accuracy (Core p.104). The mirror of `tg_inaccurate`.
 */
export default {
  id: "tg_accurate",
  effects: [modifier({ attackerAccuracy: 1 })],
} satisfies OverlayEntry;
