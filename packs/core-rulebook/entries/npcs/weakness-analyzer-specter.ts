import { onStartTurn, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Weakness Analyzer (Specter, optional System), Core p.318: "[rules text omitted]
 *
 * ."
 *
 * This entry is only the turn-start gate: if the Specter starts its turn Hidden, it gains "Weakness
 * Analyzer Primed" until the end of that turn. The bonus and the crit rider live on that status's
 * own entry (`entries/statuses/weakness-analyzer-primed.ts`).
 *
 * The marker is load-bearing: RAW gates on STARTING the turn Hidden, so a Specter that goes Hidden
 * mid-turn (via Prowl) must not get the bonus that turn. Gating the bonus directly on Hidden would
 * grant it.
 */
export default {
  id: "npcf_weakness_analyzer_specter",
  effects: [
    onStartTurn([status("Weakness Analyzer Primed").add("self", { kind: "turn", edge: "end", who: "source" })], {
      when: status("Hidden").isOn(),
    }),
  ],
} satisfies OverlayEntry;
