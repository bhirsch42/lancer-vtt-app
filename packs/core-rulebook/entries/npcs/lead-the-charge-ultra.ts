import { REACTION_BOOST_STATUS, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Lead The Charge (Ultra template, optional Reaction, Unlimited). Trigger: "A hostile character in
 * line of sight moves." Effect: "[rules text omitted]."
 *
 * Rapid Response's clause (`rapid-response.ts`) with `frequency: "unlimited"`: an observed-move
 * offer (`observedMove.ts`) when a hostile moves in the Ultra's line of sight at some cell of its
 * route; accepting plants the `Reaction Boost` marker, and the Boost runs as a real move. Unlimited
 * lifts only the named 1/round cap: each use still takes the round's reaction slot, which an
 * Ultra's extra activations refresh.
 */
export default {
  id: "npcf_lead_the_charge_ultra",
  effects: [
    {
      kind: "triggered",
      name: "Lead The Charge",
      on: "move",
      optional: true,
      bystander: true,
      frequency: "unlimited",
      condition: {
        op: "and",
        preds: [
          { op: "hostile_to", who: "self", relativeTo: "target" },
          { op: "line_of_sight", who: "self", relativeTo: "target" },
        ],
      },
      effect: [status(REACTION_BOOST_STATUS).add("self", { kind: "this_turn" })],
    },
  ],
} satisfies OverlayEntry;
