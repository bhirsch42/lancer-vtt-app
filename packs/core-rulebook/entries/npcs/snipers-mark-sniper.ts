import { status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Sniper's Mark (Sniper, System, Full Action), Core p.309: "[rules text omitted]
 *
 *
 *
 *
 *
 * ."
 *
 * This entry is only the mark's grant. What the mark does (the structure substitution, the
 * cover/Prone exemptions, the free Drop Prone) lives on the `Sniper's Mark` status entry, because
 * the substitution is a target-side modifier and must be gathered off the marked combatant.
 *
 * The full action clears this Sniper's existing mark wherever it is (`remove_status_from_source`
 * scans every combatant for an instance this Sniper sourced), then marks the target. The order is
 * load-bearing: `add_status` is step-aware (`decisions/0125`), so re-marking the same target
 * refreshes the mark rather than destroying it. There is deliberately no target-scoped
 * `remove_status`: it would strip a rival Sniper's mark, and RAW lets two Snipers' marks coexist.
 * The fixture action's `add_special` is display data no engine code reads; this clause is what
 * makes the granted row work.
 *
 * Range 25 and line of sight are engine-gated: `spawnNpc` freezes `actionRanges` for NPC feature
 * actions (Range 25 from this action's printed range), and `checkActivateUnitReach` in the
 * pre-dice gate ladder refuses an out-of-reach or out-of-sight unit target.
 */
const mark = status("Sniper's Mark");

export default {
  id: "npcf_snipers_mark_sniper",
  effects: [
    {
      kind: "action",
      activation: "full",
      effect: [{ op: "remove_status_from_source", status: mark.name }, mark.add("target", UNTIL_REMOVED)],
    },
  ],
} satisfies OverlayEntry;
