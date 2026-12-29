/**
 * **Reactions to a declaration** (`ll1-granted-reactions` S2; `event-engine-to-hit` Phase 4,
 * `decisions/0212` items 2 and 8): reactions that trigger when a character "is targeted by" or "is
 * attacked" by an attack, before anything is rolled. Stasis Bolt's Interdiction Point is the first
 * carrier. They are listeners on the action's `action_declared`, after the declarer's own declared
 * clauses (the F2a subject is the declarer).
 *
 * `resolve()` runs {@link attackDeclaredReactions} right after the attacker's declared fire, and
 * `resolveActivate()` runs {@link activationDeclaredReactions} before an activation that names a
 * unit target. Every bystander clause (`bystander: true`, `optional: true`) whose `match` is
 * `phase: "declared"` is offered, once per target the action names (an area attack's targets are its
 * catch, `attackTargetIds`); per target, the reactors are asked by initiative. The target itself is
 * scanned too, because "you or an allied character" is a declared trigger; the clause's `condition`
 * says who may react. The declarer never is.
 *
 * An accepted offer's steps fold into the state the next offer reads, and its reactor joins the
 * spent set, so the next offer sees both. What the reactions did to the attack lands as events
 * under the declaration (R11): a `cause_miss` raises `attack_forced_miss` (the target's attempt is a
 * miss with no d20), and a `resist_pending_damage` raises `attack_resisted` (the target takes the
 * attack's damage with Resistance). The caller leads the action's record with the reactions' steps,
 * so the reactions and the action are one resolution and one undo.
 *
 * Pure over `(state, intent.choices)`: dice come from the caller's recording source, so a halt
 * anywhere later in the action replays the same contest.
 */
import { applyResolved, type Combatant, type CombatantId, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import type { DiceSource } from "../dice";
import { NeedsDecisionSignal, interpretEffect, type AttackEvent, type EffectContext, type LoadedOverlay } from "./effects";
import type { EventLoop } from "./events/loop";
import { bystanderCandidates, TO_HIT_ACCEPT_OPTION, TO_HIT_DECLINE_OPTION } from "./toHitReactionRegistry";
import { reactionPromptId } from "./reactionRegistry";
import { deriveAttackFacts } from "./resolve/attackFacts";
import { toHitBonus } from "./resolve/toHit";
import type { NeedsDecision } from "./resolve/types";

/** What the reactions to a declaration did. */
export type DeclaredReactions = {
  kind: "settled";
  /** Every accepted reaction's steps, in order, to lead the action's own record. */
  steps: ResolvedStep[];
  reactionSpentBy: { combatantId: string; name: string }[];
  warnings: string[];
};

/** What every declared pass reads. */
type DeclaredContext = {
  /** The state the reactions read: the declarer's own declared clauses already folded in. */
  state: EncounterState;
  overlay: LoadedOverlay;
  /** The authority's recording dice — the same source the action then draws from. */
  dice: DiceSource;
  /** An unanswered offer halts for its reactor; otherwise it declines. */
  interactive: boolean;
  /** The intent's loop: the reactions' facts land in it, under the declaration. */
  loop: EventLoop;
};

const NOTHING: DeclaredReactions = { kind: "settled", steps: [], reactionSpentBy: [], warnings: [] };

/** The reactions to an attack's declaration — see this module's doc. `targetIds` is the attack's catch. */
export function attackDeclaredReactions(args: DeclaredContext & { intent: RequestAttack; targetIds: CombatantId[] }): DeclaredReactions | NeedsDecision {
  const { state, intent, overlay } = args;
  // Reactions open only in sequenced combat, like every other window.
  if (state.activation.turn.phase !== "acting") return NOTHING;
  const attacker = state.combatants[intent.attacker];
  if (!attacker) return NOTHING;
  const facts = deriveAttackFacts({ state, attacker, intent, effects: { overlay } });
  const event = {
    family: "attack" as const,
    phase: "declared" as const,
    ranged: facts.rangedAttack,
    tech: facts.techAttack,
    weaponType: facts.weaponType,
    mount: facts.mount,
    firstAttackThisTurn: facts.firstAttackThisTurn,
    actionId: facts.actionId,
    verb: facts.attackVerb,
  };
  return declaredReactions({
    ...args,
    attacker,
    event,
    inFlightAttack: { attacker: attacker.id, bonus: toHitBonus(attacker, facts.weapon) },
    choices: intent.choices,
    what: "attack",
    activation: false,
  });
}

/**
 * The reactions to a **hostile activation** that names a unit target (Battlefield Awareness: "a
 * hostile action is taken against your target"). Only clauses whose `match` carries
 * `hostileActions: true` are offered, so an attack-only declared reaction (Interdiction Point,
 * Blinkfield) never fires on an action that is not an attack. The event carries no attack facts,
 * and `contested_roll` reads the actor's frozen attack bonus. Whether the action is hostile is the
 * clause's own `condition` (`hostile_to(attacker, target)`, with `attacker` bound to the actor).
 *
 * An area activation thrown at a site (a grenade) opens no window: its template lives inside the
 * effect tree, so the catch is only known once the interpreter runs.
 */
export function activationDeclaredReactions(args: DeclaredContext & { intent: RequestActivate }): DeclaredReactions | NeedsDecision {
  const { state, intent } = args;
  if (state.activation.turn.phase !== "acting") return NOTHING;
  const attacker = state.combatants[intent.actor];
  if (!attacker || intent.target === undefined || !state.combatants[intent.target]) return NOTHING;
  return declaredReactions({
    ...args,
    attacker,
    targetIds: [intent.target],
    event: { family: "attack" as const, phase: "declared" as const },
    choices: intent.choices,
    what: "action",
    activation: true,
  });
}

type PassArgs = DeclaredContext & {
  attacker: Combatant;
  targetIds: CombatantId[];
  event: AttackEvent;
  inFlightAttack?: EffectContext["inFlightAttack"];
  choices: Record<string, string> | undefined;
  /** How the prompt names the triggering intent. */
  what: "attack" | "action";
  /** An activation offers only `hostileActions` clauses. */
  activation: boolean;
};

function declaredReactions(args: PassArgs): DeclaredReactions | NeedsDecision {
  const { overlay, dice, interactive, loop, attacker, targetIds, event, inFlightAttack, choices, what, activation } = args;
  let cur = args.state;
  const steps: ResolvedStep[] = [];
  const warnings: string[] = [];
  const reactionSpentBy: { combatantId: string; name: string }[] = [];
  const spent = new Set<CombatantId>();
  const initiative = (id: string): number => {
    const i = cur.order.indexOf(id);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  for (const targetId of targetIds) {
    // The F2a order past the declarer (who never reacts to its own declaration): by initiative.
    const candidates = bystanderCandidates({ state: cur, attacker: attacker.id, target: targetId, event, overlay, includeTarget: true, spentReactions: spent })
      .map((c, i) => ({ c, i }))
      .sort((a, b) => initiative(a.c.id) - initiative(b.c.id) || a.i - b.i)
      .map(({ c }) => c);
    for (const { id, bystander, handler, idx, reactionName, alsoSpends, actors } of candidates) {
      const e = handler.effect;
      if (e.match?.family !== "attack" || e.match.phase !== "declared") continue;
      if (activation && e.match.hostileActions !== true) continue;
      // A reaction taken earlier in this pass spent this reactor's slot.
      if (spent.has(id)) continue;
      const title = e.name ?? reactionName;
      const promptId = reactionPromptId(`${handler.source}#${targetId}#${idx}`, id);
      const answer = choices?.[promptId];
      if (answer !== TO_HIT_ACCEPT_OPTION) {
        if (answer === undefined && interactive) {
          const target = cur.combatants[targetId];
          return {
            kind: "needs_decision",
            who: id,
            promptId,
            prompt: `${bystander.name} may react to ${attacker.name}'s ${what} on ${target?.name ?? targetId} — use ${title}?`,
            options: [
              { id: TO_HIT_ACCEPT_OPTION, label: "Use" },
              { id: TO_HIT_DECLINE_OPTION, label: "Decline" },
            ],
            title,
          };
        }
        continue;
      }
      const ctx: EffectContext = { state: cur, actors, dice, overlay, loop, ...(inFlightAttack !== undefined ? { inFlightAttack } : {}), pendingDamageWindow: true };
      let r: ReturnType<typeof interpretEffect>;
      try {
        r = interpretEffect(e.effect, ctx);
      } catch (sig) {
        if (!(sig instanceof NeedsDecisionSignal)) throw sig;
        return { kind: "needs_decision", who: sig.who ?? id, promptId: sig.promptId, prompt: sig.prompt, options: sig.options, ...(sig.answerKind !== undefined ? { answerKind: sig.answerKind } : {}) };
      }
      if (r.pendingDamage?.resist) loop.raise({ kind: "attack_resisted", target: targetId }, { trigger: () => undefined });
      steps.push(...r.steps);
      warnings.push(...r.warnings);
      reactionSpentBy.push(...[reactionName, ...alsoSpends].map((name) => ({ combatantId: id, name })));
      spent.add(id);
      cur = applyResolved(cur, r.steps);
    }
  }
  return { kind: "settled", steps, reactionSpentBy, warnings };
}
