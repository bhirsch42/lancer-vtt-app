import { status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Forge Clamps (`ms_forge_clamps`, Long Rim LL1), Quick action: "You sink the jaws of your clamp
 * into an adjacent object or piece of terrain of Size 1 or larger. You become Immobilized but gain
 * Immunity to Knockback and Prone. This effect ends if the thing you're clamped onto is destroyed
 * or if you release the clamp as a protocol."
 *
 * The action plants `Forge Clamped` and an Immobilized the clamper sources itself; the marker's
 * own entry (`entries/statuses/forge-clamped.ts`) carries the immunities and the release protocol.
 * Whether an adjacent Size 1+ object or terrain is there, and ending it when that thing is
 * destroyed, are the table's: a terrain tile is not a combatant the engine could watch.
 */
export default {
  id: "ms_forge_clamps",
  effects: [{ kind: "action", activation: "quick", effect: [status("Forge Clamped").add("self", UNTIL_REMOVED), status("Immobilized").add("self", UNTIL_REMOVED)] }],
} satisfies OverlayEntry;
