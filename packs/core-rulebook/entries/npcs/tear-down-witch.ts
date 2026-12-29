import { onHit, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Tear Down (Witch, base System, Quick Tech, +2/+4/+6, +1 Accuracy), Core p.320: "[rules text omitted]
 *
 * ."
 *
 * The fixture's `attack: "tech"` is top-level (Blind's is nested), so `actionRegistry.ts` routes the
 * granted row `"attack"` and `spawnNpc` freezes `techAttackActions["npcf_tear_down_witch:0"]` with the
 * feature's own +2/+4/+6 and +1 Accuracy, which `techAttackProfile` rolls in place of the Witch's
 * Systems. The row fires `request_attack{tech:true, weapon:"npcf_tear_down_witch:0"}`, and this
 * entry is Markerlight's triggered shape: one `onHit` clause gated by `match.actionId` to that
 * attack alone, reached through the NPC feature carrier (`npcFeatureEffectIds`). On a hit:
 *   - `add_heat` of `{ tier: [1, 2, 3] }` on the target, the Witch's own tier. `add_heat` (not
 *     heat-typed damage) because Heat goes on the heat track.
 *   - a "Tear Down" marker on the target that expires at the start of the Witch's next turn
 *     (`who: "source"`; `who: "target"` would be the wrong turn, `edge: "end"` a turn late). It
 *     carries no modifier; it is the visible cue for the delayed Heat.
 *   - an advisory naming the delayed Heat the GM resolves by hand.
 * There is no `action`-kind clause, so the one Quick Tech costs one Quick action through the attack
 * row and cannot be paid a second time through `request_activate`.
 *
 * GM-driven: the delayed 4 Heat (7 with DARK CLOUD in the Danger Zone, which is why Dark Cloud has no
 * entry of its own), and SENSORS range (the tech-attack range wall is the generic one). No
 * recharge: the fixture has no `tg_recharge`, so Tear Down fires every turn.
 *
 * Open vocabulary demand:
 *   - `delayed_effect_at_source_turn_edge`: the further 4 Heat at the Witch's next turn start. The
 *     marker already expires at that instant, but `refereeCommand.ts` fires status-lost handlers
 *     only in `driveEndTurn`, never off the duration bus's turn-start removals; driving them from
 *     there would let a "Tear Down" status entry apply the Heat with no new atom.
 */
export default {
  id: "npcf_tear_down_witch",
  effects: [
    onHit(
      [
        { op: "add_heat", target: "target", amount: { tier: [1, 2, 3] } },
        { op: "add_status", status: "Tear Down", target: "target", until: { kind: "turn", edge: "start", who: "source" } },
        {
          op: "advisory",
          message: "TEAR DOWN — the delayed 4 Heat is NOT automated: at the start of the Witch's NEXT turn the target takes a further 4 Heat (7 instead, if this Witch took the DARK CLOUD trait and the target is in the Danger Zone). The 'Tear Down' marker just planted on the target expires at exactly that instant — treat its removal as the cue and add the Heat by hand (demand delayed_effect_at_source_turn_edge).",
        },
      ],
      { match: { actionId: "npcf_tear_down_witch:0" } },
    ),
  ],
} satisfies OverlayEntry;
