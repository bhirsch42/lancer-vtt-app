import { onHit, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Pain Transference (Witch, optional Tech, Quick Tech, Recharge 5+, +2/+4/+6), Core p.320: "[rules text omitted]
 *
 *
 * ."
 *
 * A real tech attack (`npc-gaps` 2.14, the nested `attack: "tech"` that `isTechAttackAction`
 * reads), Recharge 5+ on the frozen affordance. On a hit one `onHit` clause plants a
 * `Pain Transference` marker until the end of the Witch's next turn (`who: "source"`) and an
 * advisory.
 *
 * Not automated: copying the heat. No heat-family trigger carries the amount gained. Open demand:
 * `heat_gained_amount_fact`.
 */
export default {
  id: "npcf_pain_transference_witch",
  effects: [
    onHit(
      [
        { op: "add_status", status: "Pain Transference", target: "target", until: { kind: "turn", edge: "end", who: "source" } },
        {
          op: "advisory",
          message: "PAIN TRANSFERENCE: until the end of the Witch's next turn, whenever the target gains heat, each of its allies within range 5 gains the same heat. Add it by hand (demand: heat_gained_amount_fact).",
        },
      ],
      { match: { actionId: "npcf_pain_transference_witch:0" } },
    ),
  ],
} satisfies OverlayEntry;
