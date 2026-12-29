/**
 * **Forced attacks** (`npc-features-fielded-roster` Phase 13.2) — the referee half of the
 * `forced_attack` atom. A resolution's `Resolved.forcedAttacks` (Aggression's Chain Axe swing
 * after the Berserker takes damage; Avalanche Charge's after its move) are resolved here, each as
 * a real nested `resolve()` against the POST-resolution state, and their steps, warnings, reaction
 * spends and cap consumes are folded into the SAME resolution. One apply, one undo, one feed card.
 *
 * **Why here and not inside `resolve()`.** The nested attack must read the state the triggering
 * resolution produced: the carrier may have been destroyed by the hit, its latch status must be
 * visible, and a structure cascade on the nested target must see real HP. Reading post-apply state
 * is the referee's job (`refereeBoundary.pin.test.ts`); `resolve()` stays a primitive.
 *
 * **What a forced attack is, rules-wise.** An ordinary weapon attack by the carrier: to-hit, damage,
 * crit riders and the target's reaction windows all run as normal. It spends no action and opens
 * no attack lock (the economy fold keys on the ORIGINAL intent, which never sees it), and it does
 * not count toward attack-per-turn limits (its `ordinalIncrement` is dropped).
 *
 * **Halts.** A nested attack can halt (the target's Brace). The whole intent then returns
 * `needs_decision` and is re-run from the top on the answer: the shared recording dice replay the
 * primary resolution, the random pick and the nested attack identically. Nested prompts read the
 * outer intent's `choices` un-namespaced; a collision would need two attacks raising the same
 * prompt id in one resolution, which the self-excluding pick and the reaction slot rule out for
 * the fielded content.
 *
 * **The repeat form** (Phase 11.1, Rebound's reflection). A request carrying `repeat` re-resolves
 * the triggering attack's intent against its target ({@link repeatIntent}), always single-target,
 * with the request's `reactions: false` / `consume: false` switches passed to `resolve()` as
 * `EffectsConfig.forced`. A repeat never queues another repeat.
 *
 * **Chains.** A nested attack can queue its own forced attacks (a Berserker forced to hit another
 * Berserker). They run breadth-first against the running scratch state, capped at
 * {@link MAX_FORCED_ATTACKS} per resolution with a warning past the cap.
 *
 * **Callers.** `refereeIntent` (every attack and activation, Overwatch shots included: an
 * Overwatch is the watcher's own `request_attack { reaction: true }`, resolved before the move
 * re-submits) and `fireDamageTakenInto` (the non-attack damage sites, `decisions/0175`). A caller
 * that runs `resolve()` without either drops the queue; none does today.
 */
import { hasStatus, type Combatant, type EncounterCommand, type EncounterState, type LinkStep, weaponInstanceKey } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import type { ForcedAttackRequest } from "../effects";
import { aurasHolding, fireAuraGroups } from "../aura";
import { resolve, resolveAuraTrigger, ResolveError, type EffectsConfig, type InputSource, type NeedsDecision, type Resolved } from "../resolve";
import { isNeedsDecision } from "../resolve/types";
import { isRangedWeaponAttack } from "../resolve/weaponMode";
import { createScratchExecutor, type ScratchExecutor } from "./scratchExecutor";
import { createEventLoop, type EventLoop } from "../events/loop";
import { reactionSpendCommands } from "../events/gameEvents";

/** The most forced attacks one resolution resolves (a runaway chain guard, not a rule). */
export const MAX_FORCED_ATTACKS = 8;

export type ResolveForcedAttacksArgs = {
  state: EncounterState;
  /** The triggering resolution, still carrying its queued `forcedAttacks`. */
  result: Resolved;
  input: InputSource;
  actorId: string;
  effects: EffectsConfig;
  /** The outer intent's recorded answers — the nested attacks' prompts record here too. */
  choices: Record<string, string> | undefined;
  /**
   * Reactions the outer intent itself spends, which its economy fold only records after this runs
   * (an Overwatch shot's). Applied to the scratch state alone, so a nested attack on the reactor
   * does not offer it a second reaction (Brace) the same round. Folded into nothing.
   */
  preSpent?: { combatantId: string; name: string }[];
  /** The intent's event loop, whose action queue runs these (`decisions/0212` item 3). Absent, a loop over `input.dice`. */
  loop?: EventLoop;
};

/** Apply a resolution's own command plus its reaction spends to the scratch state. */
function applyToScratch(exec: ScratchExecutor, r: Resolved, actorId: string): void {
  const spends = reactionSpendCommands(actorId, r.reactionSpentBy);
  const command: EncounterCommand = spends.length > 0 ? { type: "batch", commands: [r.command, ...spends] } : r.command;
  const applied = exec.apply(command, actorId);
  if (!applied.ok) throw new Error(`forced attack: scratch apply rejected — ${applied.error.message}`);
}

/**
 * Resolve `result.forcedAttacks` and fold them into `result`. Returns the folded resolution (with
 * `forcedAttacks` stripped), or the first nested halt.
 */
export function resolveForcedAttacks(args: ResolveForcedAttacksArgs): Resolved | NeedsDecision {
  const { state, input, actorId, effects, choices } = args;
  const loop = args.loop ?? input.loop ?? createEventLoop({ dice: input.dice });
  for (const request of args.result.forcedAttacks ?? []) loop.queueAction({ kind: "forced_attack", request });
  const { forcedAttacks: _consumed, ...base } = args.result;
  void _consumed;
  let out: Resolved = base;
  const exec = createScratchExecutor(state);
  for (const spend of reactionSpendCommands(actorId, args.preSpent)) {
    const applied = exec.apply(spend, actorId);
    if (!applied.ok) throw new Error(`forced attack: scratch apply rejected — ${applied.error.message}`);
  }
  applyToScratch(exec, base, actorId);
  let resolved = 0;
  for (let action = loop.nextAction(); action !== undefined; action = loop.nextAction()) {
    const fa = action.request;
    if (resolved >= MAX_FORCED_ATTACKS) {
      out = { ...out, warnings: [...out.warnings, `forced attack: more than ${MAX_FORCED_ATTACKS} in one resolution — the rest are not resolved`] };
      // Drop the rest, so nothing left on a shared loop's queue resolves later.
      while (loop.nextAction() !== undefined);
      break;
    }
    const post = exec.state;
    const attacker = post.combatants[fa.attacker];
    const target = post.combatants[fa.target];
    const skip = (why: string) => {
      out = { ...out, warnings: [...out.warnings, `forced attack by ${attacker?.name ?? fa.attacker}: ${why} — no attack`] };
    };
    if (attacker === undefined || target === undefined) {
      skip("the attacker or target is gone");
      continue;
    }
    if (hasStatus(attacker.statuses, "Destroyed")) {
      skip("it is Destroyed");
      continue;
    }
    if (hasStatus(target.statuses, "Destroyed")) {
      skip(`${target.name} is Destroyed`);
      continue;
    }
    const weapon = attacker.base.weapons?.find((w) => w.id === fa.weapon || weaponInstanceKey(w) === fa.weapon);
    let intent: RequestAttack;
    if (fa.repeat !== undefined) {
      intent = repeatIntent(fa.repeat, { attacker: attacker.id, target: target.id }, choices);
    } else if (weapon !== undefined) {
      intent = {
        type: "request_attack",
        attacker: attacker.id,
        target: { kind: "unit", id: target.id },
        weapon: weaponInstanceKey(weapon),
        accuracy: 0,
        ...(choices ? { choices } : {}),
      };
    } else {
      skip(`it has no ${fa.weapon} on its loadout`);
      continue;
    }
    const forced = {
      ...(fa.reactions === false ? { reactions: false as const } : {}),
      ...(fa.consume === false ? { consume: false as const } : {}),
      ...(fa.repeat !== undefined ? { single: true as const } : {}),
      ...(fa.autoHit === true ? { autoHit: true as const } : {}),
      ...(fa.secondary === true ? { secondary: true as const } : {}),
    };
    // A drone field holding the forced attacker acts first (Sentinel, `decisions/0201` D5), folded
    // in like the attack; if it destroys the attacker, the attack is not made.
    fireAuraGroups(aurasHolding(post, attacker), (droneId) => {
      const fired = resolveAuraTrigger({ state: exec.state, droneId, targetId: attacker.id, moment: "before_attack", input, actorId, ...(effects.overlay !== undefined ? { overlay: effects.overlay } : {}), ...(choices ? { choices } : {}) });
      if (fired === null) return false;
      applyToScratch(exec, fired, actorId);
      out = foldResolved(out, fired, { op: "link", cause: "drone_field", actor: droneId, target: attacker.id });
      return true;
    });
    const ready = exec.state;
    const standing = ready.combatants[attacker.id];
    if (standing === undefined || hasStatus(standing.statuses, "Destroyed")) {
      skip("a drone field destroyed it before the attack");
      continue;
    }
    let nested;
    try {
      // The forced attack is its own action: it opens with a declaration caused by the event that
      // queued it, and everything it does descends from that declaration.
      const declaration = { kind: "action_declared" as const, actor: attacker.id, action: "forced_attack", isReaction: false, targets: [target.id] };
      nested = loop.raise(declaration, { trigger: () => resolve({ state: ready, intent, input, actorId, effects: { ...effects, forced } }) }, fa.cause !== undefined ? { event: fa.cause } : undefined)!;
    } catch (err) {
      if (err instanceof ResolveError) {
        skip(err.message);
        continue;
      }
      throw err;
    }
    if (isNeedsDecision(nested)) return nested;
    resolved += 1;
    applyToScratch(exec, nested, actorId);
    // No recursion: a repeat never queues another repeat (Rebound's reflection cannot be
    // reflected, even by an automatic clause the `reactions: false` switch leaves open).
    for (const request of nested.forcedAttacks ?? []) if (fa.repeat === undefined || request.repeat === undefined) loop.queueAction({ kind: "forced_attack", request });
    out = foldResolved(out, nested, forcedAttackLink(fa, { state: ready, attacker: standing, intent }));
  }
  return out;
}

/**
 * Fold `nested`'s steps (behind the `link` step that opens them), warnings, reaction spends and cap
 * consumes into `out`.
 */
function foldResolved(out: Resolved, nested: Resolved, link: LinkStep): Resolved {
  const reactionSpentBy = [...(out.reactionSpentBy ?? []), ...(nested.reactionSpentBy ?? [])];
  const resourceCapConsumeSteps = [...(out.resourceCapConsumeSteps ?? []), ...(nested.resourceCapConsumeSteps ?? [])];
  return {
    ...out,
    command: { ...out.command, steps: [...out.command.steps, link, ...nested.command.steps] },
    steps: [...out.steps, link, ...nested.command.steps],
    warnings: [...out.warnings, ...nested.warnings],
    ...(reactionSpentBy.length > 0 ? { reactionSpentBy } : {}),
    ...(resourceCapConsumeSteps.length > 0 ? { resourceCapConsumeSteps } : {}),
  };
}

/**
 * The repeat form's intent (`forced_attack { weapon: "triggering" }`, Phase 11.1, Open fork F1): the
 * triggering attack re-aimed at `target`, keeping what the attacker chose (weapon instance,
 * profile, mode, tech flag, declared accuracy, damage scale) and dropping what belonged to the
 * original aim or its round trip (target, spatial answers, recorded dice, the reaction and
 * hold-release flags, a reservation). Situational facts (cover, Engaged, range) are recomputed
 * against the new target by the nested resolve.
 */
function repeatIntent(original: RequestAttack, at: { attacker: string; target: string }, choices: Record<string, string> | undefined): RequestAttack {
  const { attacker, target } = at;
  return {
    type: "request_attack",
    attacker,
    target: { kind: "unit", id: target },
    accuracy: original.accuracy,
    ...(original.weapon !== undefined ? { weapon: original.weapon } : {}),
    ...(original.profile !== undefined ? { profile: original.profile } : {}),
    ...(original.mode !== undefined ? { mode: original.mode } : {}),
    ...(original.tech === true ? { tech: true } : {}),
    ...(original.damageScale !== undefined ? { damageScale: original.damageScale } : {}),
    ...(choices ? { choices } : {}),
  };
}

/**
 * The `link` step that opens a forced attack's folded steps (`decisions/0210`): who swings, at whom,
 * with what, because of which clause, and the random pick that chose the target. The weapon is
 * named off the attacker's own frozen loadout, like `about.weapon`; the room's class-tier redaction
 * rewrites it and the feature per viewer.
 */
function forcedAttackLink(fa: ForcedAttackRequest, at: { state: EncounterState; attacker: Combatant; intent: RequestAttack }): LinkStep {
  const { state, attacker, intent } = at;
  const profile = attacker.base.weapons?.find((w) => weaponInstanceKey(w) === intent.weapon || w.id === intent.weapon);
  const melee = profile !== undefined && !isRangedWeaponAttack({ state, attacker, intent, weapon: profile });
  return {
    op: "link",
    cause: "forced_attack",
    actor: fa.attacker,
    target: fa.target,
    ...(fa.feature !== undefined ? { feature: fa.feature } : {}),
    ...(profile !== undefined ? { weapon: { name: profile.name, id: profile.id, ...(melee ? { melee: true as const } : {}) } } : {}),
    ...(fa.pick !== undefined ? { pick: fa.pick } : {}),
    ...(fa.repeat !== undefined ? { repeat: true as const } : {}),
  };
}
