import { status, type OverlayEntry } from "@lancer-vtt/rules";

const HACK_SLASH = status("Hack/Slash");

/**
 * Hack/Slash: the status SAFE_CRACKER's Hack/Slash invade option plants (`t_hacker:2`). "Your target
 * cannot benefit from or take QUICK or FULL TECH actions until the mech is either SHUT DOWN or its
 * core computer is rebooted with a successful SYSTEMS check as a quick action."
 *
 * The two tech walls live in `statusLegality.ts` (`HACK_SLASH_STATUS`), beside Jammed's. Shut Down
 * clears it because Invade stamps it `cause: "tech"`. The reboot is the carrier's own quick action,
 * a "Reboot core computer" row on its bar: a SYSTEMS check, d20 + Systems vs 10. A failed reboot
 * still spends the quick action.
 */
export default {
  id: HACK_SLASH.name,
  effects: [
    {
      kind: "action",
      activation: "quick",
      name: "Reboot core computer",
      effect: [{ op: "skill_check", skill: "systems", on_pass: [HACK_SLASH.remove("self")] }],
    },
  ],
} satisfies OverlayEntry;
