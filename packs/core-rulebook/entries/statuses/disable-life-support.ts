import { modifier, status, type OverlayEntry } from "@lancer-vtt/rules";

const DISABLE_LIFE_SUPPORT = status("Disable Life Support");

/**
 * Disable Life Support: the status SAFE_CRACKER's Disable Life Support invade option plants
 * (`t_hacker:2`). "Your target receives +1 Difficulty on all saves until the life-support system is
 * rebooted with a successful SYSTEMS check as a quick action."
 *
 * `saveScope: { roll: "save" }` keeps the Difficulty off skill checks, the reboot's own included:
 * every roll site names itself a save or a check (`SaveCheckRoll`). The reboot is the carrier's
 * quick action, a "Reboot life support" row on its bar: a SYSTEMS check, d20 + Systems vs 10. Shut
 * Down also ends it, as a tech-caused status.
 */
export default {
  id: DISABLE_LIFE_SUPPORT.name,
  effects: [
    modifier({ saveCheckBonus: -1, saveScope: { roll: "save" } }),
    {
      kind: "action",
      activation: "quick",
      name: "Reboot life support",
      effect: [{ op: "skill_check", skill: "systems", on_pass: [DISABLE_LIFE_SUPPORT.remove("self")] }],
    },
  ],
} satisfies OverlayEntry;
