import { onAttack, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Chain Axe (`mw_chain_axe`), Main Melee, On Critical Hit: "Your target becomes Shredded until the
 * end of the current turn."
 *
 * A crit adds Shredded with the `this_turn` expiry: it comes off when the turn in progress ends
 * (`durationBus.ts`), so a second attack the same turn sees it and the target's own turn does not.
 * The clause rides the weapon's own entry, so only a Chain Axe crit fires it.
 */
export default {
  id: "mw_chain_axe",
  effects: [onAttack({ crit: true }, [status("Shredded").add("target", { kind: "this_turn" })])],
} satisfies OverlayEntry;
