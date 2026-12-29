import { status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Webjaw Snare (`ms_webjaw_snare`, Limited 2): "Expend a charge to deploy a Webjaw snare to a free,
 * adjacent space, where it arms at the end of your turn." The snare "does not obstruct movement,
 * and can't be attacked until it is triggered. The snare is triggered when any character moves over
 * it. They must succeed on a Hull save or take 1d6 AP kinetic damage and become Immobilized. This
 * effect lasts until the snare is destroyed."
 *
 * A `deploy_mine` with `reach: "over"`: a character whose move walks into its space (along the
 * path) sets it off and is the only one caught. It `leaves` a non-obstructing Webjaw Snare object
 * (HP 10, Evasion 5) on its space, which can then be attacked, and binds it as `self` in the
 * clauses. A failed Hull save takes 1d6 AP kinetic (`extra_damage`, `ap: true`) and
 * Immobilized sourced to the snare with a source-turn expiry: the snare never takes a turn, so the
 * status lasts until the snare is destroyed or removed (`source_gone`). A pass
 * takes nothing.
 *
 * Approximation: a character that crosses the snare and keeps going ends its move where it ends,
 * not on the snare, and is Immobilized there.
 */
export default {
  id: "ms_webjaw_snare",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_mine",
          name: "Webjaw Snare",
          groupId: "webjaw_snare",
          reach: "over",
          burstRadius: 1,
          saveAxis: "hull",
          leaves: { name: "Webjaw Snare", hp: 10, evasion: 5 },
          on_fail: [
            { op: "extra_damage", target: "target", dice: { count: 1, sides: 6 }, dtype: "kinetic", ap: true },
            status("Immobilized").add("target", { kind: "turn", edge: "start", who: "source" }),
          ],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
