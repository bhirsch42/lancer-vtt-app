import { and, modifier, onAttack, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Weakness Analyzer Primed: not a RAW status. `npcf_weakness_analyzer_specter` (the Specter's
 * Weakness Analyzer, Core p.318) plants it at turn start while the Specter is [rules text omitted]
 * ."
 *
 * Both clauses re-check Hidden (attacker-side on the modifier, self-side on the crit rider). That
 * also makes "next attack" self-limiting: the room's post-attack reveal clears Hidden, so a second
 * attack reads false. No `consumeOnHit`: it would double the limit and be wrong on a miss.
 *
 * The Accuracy is the tier-1 literal, so a tier-2 or tier-3 Specter under-grants.
 * `TierScaledAmount` can't reach it: `attackerAccuracy` is `NumberOrTemplate` in `schema.ts`, and
 * `foldModifiers` never calls `resolveMagnitude`. Open demand: `modifier_facet_tier_binding`.
 */
const hidden = status("Hidden");

export default {
  id: "Weakness Analyzer Primed",
  effects: [
    modifier({ attackerAccuracy: 1 }, { when: hidden.isOn("attacker") }),
    onAttack(
      { crit: true },
      [{ op: "extra_damage", target: "target", dice: { count: 1, sides: 6 }, dtype: "kinetic" }],
      { when: and({ op: "attacker_is", who: "self" }, hidden.isOn("self")) },
    ),
  ],
} satisfies OverlayEntry;
