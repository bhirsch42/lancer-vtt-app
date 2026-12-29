import { status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * `Sea Legs` — the marker `t_spaceborn:2` leaves when the mech stands up from Prone, until the turn
 * ends. Its free action is RAW's "you may move 2 spaces in any direction as a free action. This
 * movement ignores engagement and doesn't provoke reactions": a `move_spaces` 2 board pick, after
 * which the marker goes.
 */
export default {
  id: "Sea Legs",
  effects: [{ kind: "action", activation: "free", name: "Sea Legs", effect: [{ op: "move_spaces", dist: 2 }, status("Sea Legs").remove("self")] }],
} satisfies OverlayEntry;
