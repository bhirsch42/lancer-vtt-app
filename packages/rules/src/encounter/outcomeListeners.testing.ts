/**
 * **Test support: an attack outcome's listeners, consulted outside a resolution.** The to-hit
 * window's gathers retired in `event-engine-to-hit` Phase 3: their offers are now the outcome's
 * replacements and the reactions to it (`toHitReactionRegistry.ts`). The registry's unit tests still
 * pin each offer's gates and outcome against a hand-built context, so this runs both halves the way
 * `resolveSingleTarget` does, minus the attack between them: the replacements on an outcome of the
 * context's verdict, then the reactions on the verdict they leave.
 */
import type { ResolvedStep } from "@lancer-vtt/domain";
import type { ForcedAttackRequest } from "./effects";
import type { KernelEvent } from "./events/loop";
import type { AttackOutcomeEvent } from "./events/rollEvents";
import { outcomeReactions, outcomeReplacements, type ToHitReactionContext } from "./toHitReactionRegistry";

/** What the listeners did: the composed steps, spends and queued attacks, and what the replacements made of the outcome. */
export type ConsultedOutcome = {
  steps: ResolvedStep[];
  spendReactionBy?: { combatantId: string; name: string }[];
  forcedAttacks?: ForcedAttackRequest[];
  /** Valiant Aid redrew the attack. */
  reroll?: true;
  /** Hunker Down granted Resistance to the attack's damage. */
  resistant?: true;
  /** Barrel Roll turned the hit into a miss. */
  causesMiss?: true;
};

/** Which listeners to consult: the replacements, the reactions, or both (the default). */
export type ConsultScope = "replacements" | "reactions" | "both";

/** Consult `ctx`'s outcome listeners. Throws the first unanswered interactive prompt, as a resolution does. */
export function consultOutcome(ctx: ToHitReactionContext, scope: ConsultScope = "both"): ConsultedOutcome {
  const steps: ResolvedStep[] = [];
  const spendReactionBy: { combatantId: string; name: string }[] = [];
  const forcedAttacks: ForcedAttackRequest[] = [];
  let reroll: true | undefined;
  let event: AttackOutcomeEvent = { kind: "attack_outcome", attacker: ctx.attacker.id, target: ctx.target.id, verdict: !ctx.isHit ? "miss" : ctx.isCrit ? "crit" : "hit", d20: 0, natural20: false, total: 0 };
  if (scope !== "reactions") {
    const replacements = outcomeReplacements(ctx, {
      reroll: (e) => ((reroll = true), e),
      accepted: (out) => {
        if (out.spendReactionBy) spendReactionBy.push(...out.spendReactionBy);
        if (out.forcedAttacks) forcedAttacks.push(...out.forcedAttacks);
      },
      land: (landed) => steps.push(...landed),
    });
    for (const r of replacements) {
      const out = r.replace(event) as KernelEvent | { event: KernelEvent; then?: readonly { stage: { happen?: (e: KernelEvent) => void } ; event: KernelEvent }[] };
      const next = "kind" in out ? out : out.event;
      if (next.kind === "attack_outcome") event = next;
      if (!("kind" in out)) for (const f of out.then ?? []) f.stage.happen?.(f.event);
    }
  }
  if (scope !== "replacements") {
    for (const out of outcomeReactions({ ...ctx, isHit: event.verdict !== "miss", isCrit: event.verdict === "crit" })) {
      steps.push(...out.steps);
      if (out.spendReactionBy) spendReactionBy.push(...out.spendReactionBy);
      if (out.forcedAttacks) forcedAttacks.push(...out.forcedAttacks);
    }
  }
  return {
    steps,
    ...(spendReactionBy.length > 0 ? { spendReactionBy } : {}),
    ...(forcedAttacks.length > 0 ? { forcedAttacks } : {}),
    ...(reroll ? { reroll } : {}),
    ...(event.resistant ? { resistant: true as const } : {}),
    ...(event.missedBy !== undefined ? { causesMiss: true as const } : {}),
  };
}

/** The reactions alone (Turret Attack, Ace's Acrobatics, the bystanders), on `ctx`'s verdict. */
export function consultReactions(ctx: ToHitReactionContext): ConsultedOutcome {
  return consultOutcome(ctx, "reactions");
}
