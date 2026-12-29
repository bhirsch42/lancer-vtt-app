import { onStartTurn, onEndTurn, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Blur (Witch, Trait), Core p.320: "During the Witch's turn, they are INVISIBLE."
 *
 * The turn-start-grant / turn-end-clear idiom (`t_infiltrator:1`, `t_skirmisher:1`): one clause
 * plants `Invisible` at the start of the Witch's own turn, a second removes it at the end. The
 * seed `Invisible` status carries the real 50% miss chance and the hide-without-cover rule, so
 * nothing here is advisory. `driveEndTurn` fires the turn-end trigger last, so she stays invisible
 * through burn, terrain and the other turn-end ticks.
 *
 * Don't swap the pair for `until: { kind: "turn", edge: "end", who: "source" }`: that expiry means
 * the end of the source's NEXT turn. A status planted at the Witch's own turn start is stamped
 * with that turn's ordinal and `expiresAt` skips its matching turn end, so she would stay
 * invisible through every PC's turn. That's Pain Transference's wording, not Blur's. The entry
 * test drives the real turn cycle to guard this.
 *
 * Both clauses fire on her own turn only: a turn family's one carrier is the unit whose turn it is.
 */
const invisible = status("Invisible");

export default {
  id: "npcf_blur_witch",
  effects: [
    onStartTurn([invisible.add("self", UNTIL_REMOVED)]),
    onEndTurn([invisible.remove()]),
  ],
} satisfies OverlayEntry;
