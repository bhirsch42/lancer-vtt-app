import { status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Mesmer Charges (`ms_mesmer_charges`, Limited 2, Grenade), two rows in `actions[]`-then-
 * `deployables[]` order (`decisions/0123` D3):
 *
 * - **Mesmer Beacon** (`:0`): "Throw a Mesmer Beacon within Range 5. Your target must succeed on a
 *   Systems save, or the only voluntary movements they can make are toward you until the end of
 *   their next turn." A targeted Systems save whose fail plants `Mesmerized` (`MESMERIZED_STATUS`),
 *   sourced to the thrower, until the end of the target's next turn: `move_token` refuses a move
 *   that doesn't end closer to the thrower or whose path steps away. Range 5 is the GM's to judge
 *   when the target is picked.
 * - **Mesmer Mine** (`:1`): "Characters within the affected Burst 2 area must succeed on a Systems
 *   save or become Immobilized until the end of their next turn." A proximity `deploy_mine` with no
 *   damage whose `on_fail` clause Immobilizes each caught character that fails. Immobilized grounds
 *   a flyer through the ordinary can't-move fall.
 */
export default {
  id: "ms_mesmer_charges",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [{ op: "force_save", actor: "target", stat: "systems", on_fail: [status("Mesmerized").add("target", turnEnd("target"))] }],
    },
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_mine",
          name: "Mesmer Mine",
          groupId: "mesmer_mine",
          burstRadius: 2,
          saveAxis: "systems",
          on_fail: [status("Immobilized").add("target", turnEnd("target"))],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
