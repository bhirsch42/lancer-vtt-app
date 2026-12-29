import { REACTION_BOOST_STATUS, status, type OverlayEntry, type TriggeredEffect } from "@lancer-vtt/rules";

/**
 * Rapid Response (Ace, Archer and Sentinel, optional Reaction, 1/round). [rules text omitted]
 * : "You may Boost." (the Sentinel's reads "After the
 * movement you may Boost.", the same rule, since the offer comes once the movement ends).
 *
 * An observed-move clause (`bystander` on the `move` family, `observedMove.ts`): after a
 * character's movement, the watcher carrying it is offered the reaction when the mover is hostile
 * and in its line of sight at some cell of the route. The reaction's 1/round cap and the round's
 * reaction slot are spent on accept.
 *
 * Accepting plants the engine's `Reaction Boost` marker for the rest of the turn. The triggering
 * move commits, and the Boost then runs as a real move (`refereeMove`'s reaction Boost): a board
 * pick of where a Speed move ends, then the movement checkpoint, so a hostile's Overwatch is
 * offered against it, then mines and hazards on the way. Staying spends it.
 */
const rapidResponse: TriggeredEffect = {
  kind: "triggered",
  name: "Rapid Response",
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
  effect: [status(REACTION_BOOST_STATUS).add("self", { kind: "this_turn" })],
};

export default [
  { id: "npcf_rapid_response_ace", effects: [rapidResponse] },
  { id: "npcf_rapid_response_archer", effects: [rapidResponse] },
  { id: "npcf_rapid_response_sentinel", effects: [rapidResponse] },
] satisfies OverlayEntry[];
