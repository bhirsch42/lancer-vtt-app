import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Moving Target (Sniper, optional Reaction, 1/round). Trigger: "[rules text omitted]
 * ." Effect: "[rules text omitted]
 *
 * ."
 *
 * An interrupt clause (`moveInterrupts.ts`), like Impending Threat's: offered before the move
 * applies, when at its start the mover is in the Sniper's line of sight and within range 20.
 * Accepted, the mover gives up the move or continues; on continue the Sniper takes one reaction
 * attack with the Anti-materiel Rifle (`REACTION_SHOT_GRANTS`' Moving Target row), or, with the
 * rifle unloaded, reloads it instead.
 *
 * Offered only against a hostile mover: RAW's "a character" would let the Sniper interrupt its own
 * side, which no table wants asked on every allied move.
 */
export default {
  id: "npcf_moving_target_sniper",
  effects: [
    {
      kind: "triggered",
      name: "Moving Target",
      on: "move",
      match: { family: "move", phase: "declared" },
      optional: true,
      bystander: true,
      condition: {
        op: "and",
        preds: [
          { op: "hostile_to", who: "self", relativeTo: "target" },
          { op: "line_of_sight", who: "self", relativeTo: "target" },
          { op: "range_to", who: "self", relativeTo: "target", max: 20 },
        ],
      },
      effect: [],
    },
  ],
} satisfies OverlayEntry;
