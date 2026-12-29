import { modifier, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Veil Rifle (`mw_veil_rifle`, Line 10): "This weapon does not attack allied characters caught in
 * its area of effect; instead, it shrouds them in a field of coruscating energy that throws off
 * targeting systems, giving them soft cover until the end of their next turn."
 *
 * One weapon-own facet, `sparesAllies`: the area fan-out drops every caught character on the
 * wielder's side from the attack (no attack roll, no damage) and gives each Soft Cover until the end
 * of that ally's own next turn ("their"). Hostile characters in the Line are attacked as usual.
 */
export default {
  id: "mw_veil_rifle",
  effects: [modifier({ sparesAllies: { effect: [status("Soft Cover").add("target", turnEnd("target"))] } })],
} satisfies OverlayEntry;
