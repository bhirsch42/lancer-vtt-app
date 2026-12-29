import { onHit, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Tracking Bug (`ms_tracking_bug`), Quick Tech: "Make a tech attack against a character within
 * Sensors. On a hit, you know their exact location, HP, Structure, and Speed for the duration. They
 * can't Hide and you ignore their Invisible status. To remove the tracking drone, they must succeed
 * on an Engineering check as a quick action; otherwise it deactivates at the end of the scene."
 *
 * Fired as `request_attack{tech:true, weapon:"ms_tracking_bug:0"}`. On a hit: `reveal level:"full"`
 * (ruling 6; it discloses more than the four stats, which Scan gives anyway), the scene-long
 * `Tracking Bug` status sourced by the attacker, and Hidden stripped. The status
 * (`statuses/tracking-bug.ts`) carries the Engineering removal; `hide.ts` refuses Hide while it
 * rides; Invisible's seed entry skips the coin for the attacker that planted it.
 */
export default {
  id: "ms_tracking_bug",
  effects: [
    onHit(
      [{ op: "reveal", level: "full", target: "target" }, status("Tracking Bug").add("target", { kind: "scene" }), status("Hidden").remove("target")],
      { match: { actionId: "ms_tracking_bug:0" } },
    ),
  ],
} satisfies OverlayEntry;
