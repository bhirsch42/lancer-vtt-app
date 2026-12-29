import { onAttack, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Power Knuckles (`mw_power_knuckles`), on a critical hit: "Your target must succeed on a Hull save
 * or be knocked Prone."
 *
 * An on-crit Hull save; on a fail the target is Prone until the end of its next turn (lancer-data's
 * `on_crit.add_status` duration, `next_turn_end_target`). The save carries `cause: "prone"`, which
 * is what lets `ms_stable_structure`'s `saveScope: { cause: "prone" }` boon apply to it.
 */
export default {
  id: "mw_power_knuckles",
  effects: [
    onAttack({ crit: true }, [
      { op: "force_save", actor: "target", cause: "prone", stat: "hull", on_fail: [status("Prone").add("target", turnEnd("target"))] },
    ]),
  ],
} satisfies OverlayEntry;
