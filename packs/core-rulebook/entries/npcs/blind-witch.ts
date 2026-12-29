import { onHit, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Blind (Witch, base Tech, Quick Tech, Recharge 4+, +1/+2/+3, +1 Accuracy), Core p.320: "[rules text omitted]
 *
 *  of their next turn."
 *
 * A real tech attack (`npc-gaps` 2.14): the fixture nests `attack: "tech"` in its `add_special`,
 * which `isTechAttackAction` reads, so `spawnNpc` freezes `techAttackActions["npcf_blind_witch:0"]`
 * with the feature's +1/+2/+3 and +1 Accuracy and the row routes `"attack"`. Recharge 4+ rides the
 * frozen affordance. One `onHit` clause, gated on that attack (Tear Down's shape), plants `Blinded`
 * (`BLINDED_STATUS`) until the end of the target's next turn, and the engine enforces it: every line
 * of sight the target draws reaches adjacent spaces only (`sightCut`). Nothing is left for the GM, so
 * there is no advisory. Blinded is not a Difficulty.
 */
export default {
  id: "npcf_blind_witch",
  effects: [
    onHit(
      [
        { op: "add_status", status: "Blinded", target: "target", until: { kind: "turn", edge: "end", who: "target" } },
      ],
      { match: { actionId: "npcf_blind_witch:0" } },
    ),
  ],
} satisfies OverlayEntry;
