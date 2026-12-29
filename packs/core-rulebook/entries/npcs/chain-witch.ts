import { onHit, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Chain (Witch, optional Tech, Quick Tech, +2/+4/+6), Core p.320: "[rules text omitted]
 *
 *
 *
 *
 * ."
 *
 * A real tech attack (`npc-gaps` 2.14, the nested `attack: "tech"` that `isTechAttackAction`
 * reads). On a hit one `onHit` clause plants a `Chained` marker for the scene and an advisory.
 *
 * Not automated: the chain point, the 3-space break with its Heat and Jammed, and the early end
 * when the Witch is destroyed or Stunned. Open demand: `anchored_leash_break`.
 */
export default {
  id: "npcf_chain_witch",
  effects: [
    onHit(
      [
        { op: "add_status", status: "Chained", target: "target", until: { kind: "scene" } },
        {
          op: "advisory",
          message: "CHAIN: pick the chain point (a space within 3 of the target) by hand. If the target ends up more than 3 spaces from it, it takes 2/3/4 Heat (the Witch's tier) and is Jammed until the end of its next turn, and the chain ends; remove CHAINED then, or when the Witch is destroyed or Stunned (demand: anchored_leash_break).",
        },
      ],
      { match: { actionId: "npcf_chain_witch:0" } },
    ),
  ],
} satisfies OverlayEntry;
