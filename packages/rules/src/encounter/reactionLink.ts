/**
 * **A reaction's own link** (`chained-resolution-sequence` 4.3, `decisions/0210`). A reaction or
 * automatic clause that fires in the middle of an attack (Brace, Rebound's resist, a target's
 * on-damage clause) splices its steps into the attack's own list. Bracketing them with a
 * `reaction` link and a `resume` link lets the narrator, the COMMS card and the map name the
 * reactor and its feature, and hand the rest of the attack back to its attacker.
 */
import type { CombatantId, LinkStep, ResolvedStep } from "@lancer-vtt/domain";

/**
 * `steps` bracketed as a reaction by `actor` (with `feature`, the clause or reaction that fired),
 * handing back to `resume`, the interrupted attack's attacker. No steps, no brackets.
 */
export function asReactionLink(steps: readonly ResolvedStep[], at: { actor: CombatantId; feature?: string; resume: CombatantId }): ResolvedStep[] {
  if (steps.length === 0) return [];
  const open: LinkStep = { op: "link", cause: "reaction", actor: at.actor, ...(at.feature !== undefined ? { feature: { name: at.feature, carrier: at.actor } } : {}) };
  const close: LinkStep = { op: "link", cause: "resume", actor: at.resume };
  return [open, ...steps, close];
}

/**
 * A reaction window's outcome as linked steps: the reactor is the first combatant whose reaction it
 * spent (`brace`, `npcf_rebound_ronin`), named by that reaction, else `fallback` (the target, or an
 * automatic split's protector), named by the first automatic clause that emitted steps.
 */
export function reactionLinked(
  outcome: { steps: readonly ResolvedStep[]; spendReactionBy?: readonly { combatantId: CombatantId; name: string }[]; named?: readonly string[] },
  resume: CombatantId,
  fallback?: CombatantId,
): ResolvedStep[] {
  const spent = outcome.spendReactionBy?.[0];
  const actor = spent?.combatantId ?? fallback;
  if (actor === undefined) return [...outcome.steps];
  const feature = spent?.name ?? outcome.named?.[0];
  return asReactionLink(outcome.steps, { actor, ...(feature !== undefined ? { feature } : {}), resume });
}
