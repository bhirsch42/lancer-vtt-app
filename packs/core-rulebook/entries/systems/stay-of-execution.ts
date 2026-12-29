import { saveUnlessAlly, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Stay of Execution (`ms_stay_of_execution`, Long Rim), Quick Tech: "Choose yourself or another
 * character within Sensors and line of sight. Your target gains Immunity to all damage and effects
 * from external sources until the end of their next turn, at which point they become STUNNED until
 * the end of their following turn. … An unwilling character can ignore this effect with a
 * successful Systems save."
 *
 * The delivery half: plants the "Stay of Execution" status until the end of the target's next
 * turn. A hostile target makes a Systems save and is affected only on a fail; the carrier or an
 * ally gets none. The status's own entry (`entries/statuses/stay-of-execution.ts`) carries the
 * immunity and the Stunned when it lapses. "Quick Tech" is the plain `quick` activation, since the
 * schema has no Tech bucket. It has no `partner`, because the status never reads one. It is
 * authored under the bare id, which the loader falls back to from `ms_stay_of_execution:0`.
 *
 * GM-driven: Sensors range and line of sight when the target is chosen.
 *
 * Open vocabulary demand: `enumerate_and_pause_all_active_statuses` (atom), "any active effects on
 * your target are frozen in time … and any relevant timers do not count down". `pause_status_expiry`
 * pauses one named status; nothing enumerates every status a combatant carries (`for_each` iterates
 * area selectors only), and a hand-written list of every catalogued status would miss any it
 * doesn't name.
 */
export default {
  id: "ms_stay_of_execution",
  effects: [
    { kind: "action", activation: "quick", effect: [saveUnlessAlly("systems", [status("Stay of Execution").add("target", turnEnd("target"))])] },
  ],
} satisfies OverlayEntry;
