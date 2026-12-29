import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Personalizations (`ms_personalizations`): "You gain +2 HP and, in consultation with the GM, you
 * may establish a minor modification you have made to your mech. … If the GM agrees that this mod
 * would help with either a pilot or mech skill check, you gain +1 Accuracy for that check."
 *
 * No clauses. The +2 HP is the system's compendium bonus (`{ id: "hp", val: 2 }`), folded into the
 * mech's HP by `collectMechBonuses` (`packages/rules/src/compute.ts`); a modifier here would
 * double-apply it. The +1 Accuracy stays GM-adjudicated: whether the mod helps a check is a call
 * about fiction the rules don't specify.
 */
export default {
  id: "ms_personalizations",
  effects: [],
} satisfies OverlayEntry;
