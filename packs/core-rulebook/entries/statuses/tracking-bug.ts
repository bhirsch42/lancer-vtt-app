import { status, type OverlayEntry } from "@lancer-vtt/rules";

const TRACKING_BUG = status("Tracking Bug");

/**
 * Tracking Bug: the status `ms_tracking_bug` plants, sourced by the attacker, for the scene. "They
 * can't Hide and you ignore their Invisible status. To remove the tracking drone, they must succeed
 * on an Engineering check as a quick action."
 *
 * The Hide refusal is `hide.ts`'s `checkHideCover`; the Invisible skip is Invisible's own condition
 * (`seedEntries.ts`). The removal is the carrier's quick action, an ENGINEERING check.
 */
export default {
  id: TRACKING_BUG.name,
  effects: [
    {
      kind: "action",
      activation: "quick",
      name: "Remove tracking bug",
      effect: [{ op: "skill_check", skill: "engineering", on_pass: [TRACKING_BUG.remove("self")] }],
    },
  ],
} satisfies OverlayEntry;
