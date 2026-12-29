import { status, type OverlayEntry } from "@lancer-vtt/rules";

const JAM_COCKPIT = status("Jam Cockpit");

/**
 * Jam Cockpit: the status SAFE_CRACKER's Jam Cockpit invade option plants (`t_hacker:2`).
 * "Characters may not MOUNT or DISMOUNT your target until the cockpit is fixed with a successful
 * ENGINEERING check as a full action."
 *
 * The wall is `pilotBridge.ts`'s `jammedCockpitRefusal`, read by Mount, Dismount, the allied Ride
 * and Ride-dismount; Eject stays legal. The fix is the jammed mech's own full action, a "Fix
 * cockpit" row on its bar: an ENGINEERING check, d20 + Engineering vs 10. Only the carrier takes
 * it, so a jammed mech left Unpiloted has no one to fix it; the GM removes the status. Shut Down
 * also ends it, as a tech-caused status.
 */
export default {
  id: JAM_COCKPIT.name,
  effects: [
    {
      kind: "action",
      activation: "full",
      name: "Fix cockpit",
      effect: [{ op: "skill_check", skill: "engineering", on_pass: [JAM_COCKPIT.remove("self")] }],
    },
  ],
} satisfies OverlayEntry;
