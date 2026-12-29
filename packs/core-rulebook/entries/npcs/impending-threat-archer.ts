import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Impending Threat (Archer, optional Reaction, 1/round). Trigger: "[rules text omitted]
 *
 *
 * ."
 *
 * An interrupt clause (`moveInterrupts.ts`): a `bystander` move clause matched on
 * `phase: "declared"`, offered before a hostile's move applies when, at its start, it is in the
 * Archer's line of sight and within Range 10. Accepted, the mover chooses: give up the move (the
 * Archer's reaction is spent), or continue, and the Archer takes one reaction attack with any
 * weapon, Range-gated (`REACTION_SHOT_GRANTS`' Impending Threat row), before the move goes on.
 *
 * Gap: the "or takes action" half is not offered (it needs the declared-activation window).
 */
export default {
  id: "npcf_impending_threat_archer",
  effects: [
    {
      kind: "triggered",
      name: "Impending Threat",
      on: "move",
      match: { family: "move", phase: "declared" },
      optional: true,
      bystander: true,
      condition: {
        op: "and",
        preds: [
          { op: "hostile_to", who: "self", relativeTo: "target" },
          { op: "line_of_sight", who: "self", relativeTo: "target" },
          { op: "range_to", who: "self", relativeTo: "target", max: 10 },
        ],
      },
      effect: [],
    },
  ],
} satisfies OverlayEntry;
