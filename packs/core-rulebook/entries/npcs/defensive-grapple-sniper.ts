import { REACTION_GRAPPLE_STATUS, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Defensive Grapple (Sniper, optional System, Recharge 4+). Quick action: "[rules text omitted]
 * ." Relocation (Reaction,
 * 1/round): "An enemy character in line of sight moves: you use Defensive Grapple."
 *
 *   - The Quick action is Strafe's flight (`strafe-ace.ts`): `move_self_toward_target` 5 spaces
 *     toward a chosen point, `upTo`, `as: "flying"`, and it provokes reactions, since RAW gives it no
 *     exemption. Using it discharges the system's Recharge record.
 *   - Relocation is an observed-move clause (`observedMove.ts`): offered after a hostile's movement
 *     when the mover was in the Sniper's line of sight at some cell of its route, and only while the
 *     system is charged. Accepting discharges the same Recharge record and plants the
 *     `Reaction Grapple` marker; the triggering move commits, then the GM picks any free space
 *     within 5 and the grapple runs as the Sniper's own move (`refereeMove`'s reaction move), so a
 *     hostile's Overwatch is offered against it.
 *
 * Gap: the reaction's landing is any free space within 5 ("as though you are flying"), where the
 * Quick action flies a straight line toward the picked point; both reach the same spaces on open
 * ground.
 */
export default {
  id: "npcf_defensive_grapple_sniper",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [{ op: "move_self_toward_target", dist: 5, toward: "chosen", upTo: true, as: "flying", provokesReactions: true }],
    },
    {
      kind: "triggered",
      name: "Relocation",
      on: "move",
      optional: true,
      bystander: true,
      condition: {
        op: "and",
        preds: [
          { op: "hostile_to", who: "self", relativeTo: "target" },
          { op: "line_of_sight", who: "self", relativeTo: "target" },
        ],
      },
      effect: [status(REACTION_GRAPPLE_STATUS).add("self", { kind: "this_turn" })],
    },
  ],
} satisfies OverlayEntry;
