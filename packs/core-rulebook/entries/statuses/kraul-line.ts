import { and, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";
import { KRAUL_IMPALED_STATUS, KRAUL_LINE_STATUS } from "@lancer-vtt/domain";

const IMPALED = status(KRAUL_IMPALED_STATUS);
const LINE = status(KRAUL_LINE_STATUS);

/**
 * Kraul Line: not a RAW status. `mw_kraul_rifle`'s hit plants it on the attacker, partnered to the
 * impaled target, until the end of the target's next turn. It carries the reel-in: "Any time after
 * your target takes any action or movement during their next turn, you can reel in the line and
 * boost as a reaction, moving toward that target by the most direct route possible. They must then
 * pass a HULL save or be knocked PRONE; succeed or fail, this effect ends."
 *
 * Reel In is the attacker's reaction (`Kraul Line#Reel In`, a 1/round named key), targeted at the
 * impaled character. It is usable only on that character's turn, after it has acted or moved
 * (`acted_this_turn`), and only on an impale this attacker landed before that turn
 * (`appliedBefore: "this_turn"`), which is "their next turn". The boost moves the attacker its Speed
 * toward the target and provokes reactions like any move; then the target saves Hull or falls
 * Prone, and both ends of the line come off.
 */
export default {
  id: KRAUL_LINE_STATUS,
  effects: [
    {
      kind: "action",
      activation: "reaction",
      name: "Reel In",
      condition: and(
        { op: "has_status", who: "target", status: KRAUL_IMPALED_STATUS, source: { actor: "self" }, appliedBefore: "this_turn" },
        { op: "acted_this_turn", who: "target" },
      ),
      effect: [
        { op: "move_self_toward_target", dist: { stat: "speed" }, toward: "target", provokesReactions: true },
        { op: "force_save", actor: "target", stat: "hull", on_fail: [status("Prone").add("target", UNTIL_REMOVED)] },
        IMPALED.remove("target"),
        LINE.remove("self"),
      ],
    },
  ],
} satisfies OverlayEntry;
