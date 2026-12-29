import { status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Reactive Weave (`ms_reactive_weave`, Metalmark LL1): "When you Brace, you become Invisible until
 * the end of your next turn and may immediately move spaces equal to your Speed."
 *
 * Bracing fires the bracer's `action`-family clauses matching `actionId: "brace"`
 * (`reactionRegistry.ts`'s `braceRiders`): Invisible on the bracer until the end of its next turn,
 * then `move_spaces` at its Speed, a board pick where staying is an option. RAW's plain "move"
 * stops at engagement, so this one does (`engagement: "stops"`). It provokes no reactions: an
 * Overwatch can't interrupt a move made inside the attack's damage window.
 */
export default {
  id: "ms_reactive_weave",
  effects: [
    {
      kind: "triggered",
      on: "action",
      match: { family: "action", actionId: "brace" },
      effect: [status("Invisible").add("self", turnEnd("target")), { op: "move_spaces", dist: { stat: "speed" }, engagement: "stops" }],
    },
  ],
} satisfies OverlayEntry;
