/**
 * Action activation — the `action` kind of the effects engine's three-kind taxonomy. The
 * actor activates an overlay action it owns; the atoms are interpreted directly, never
 * through the attack spine (no to-hit, no damage of its own).
 */

import type { ApplyResolvedCommand, Cell, EncounterState, ResolvedStep, WeaponRange } from "@lancer-vtt/domain";
import { applyEncounter, cellGridMismatch, encounterGridMode } from "@lancer-vtt/domain";
import type { ResolutionLedger } from "../effects/resolutionLedger";
import { unwrap } from "@lancer-vtt/shared";
import { activationDeclaredReactions } from "../declaredReactions";
import { createEventLoop } from "../events/loop";
import { actionFx } from "../attackFx";
import type { RequestActivate } from "@lancer-vtt/shared";
import { QUICK_TECH_ACTIVATE_IDS, resolveAffordance } from "../economy";
import type { EffectAtom, EffectContext, ForcedAttackRequest } from "../effects";
import {
  NeedsDecisionSignal,
  SEED_OVERLAY,
  bareGrantedId,
  evaluatePredicate,
  gatherActions,
  interpretEffect,
  predicateContextFrom,
  promptingChoices,
  recordedChoices,
} from "../effects";
import { unmetRequirement } from "../effects/predicatePhrase";
import { pairRedirectCell } from "../effects/spatialAnswerer";
import type { InterceptSink } from "../nonAttackIntercept";
import { requireCombatant } from "./targeting";
import { spendStepsNow } from "../events/gameEvents";
import { interactiveFire, ResolveError, type EffectsConfig, type InputSource, type ResolveResult } from "./types";
import { reactionLedger, settledReactions, useReaction } from "../events/gameEvents";

/**
 * Resolve a {@link RequestActivate} into a recorded resolution (effects-engine E2 —
 * the `action` kind of the three-kind taxonomy, D3). The actor activates an overlay
 * `action` effect it owns (named by `intent.action`); the authority gathers the
 * matching `action` off the overlay, interprets its `effect` atom list against the
 * resolution context (the same `force_save`/`add_status`/`resource`/`if`/`choose` path
 * the trigger bus uses — *not* the attack spine: no to-hit, no damage of its own), and
 * records the emitted grounded steps into an `apply_resolved` command.
 *
 * `self` binds to the activating actor; `target` to `intent.target` (a self-action
 * omits it — `target` then falls back to `self`). The action's `condition` gates
 * activation (an unmet gate emits nothing). The activation **cost** is not this module's
 * concern: `economy/cost.ts` prices it and the room's budget gate enforces it before resolve.
 * Save DCs default to the actor's own `saveTarget` (the actor is the one forcing any
 * save the action contains). `choose` atoms read the intent's recorded `choices` (D4).
 *
 * Returns a `Resolved` even when the action emits no steps (an empty resolution still
 * carries the advisory warnings); the caller decides whether to apply an empty command.
 *
 * @throws {ResolveError} if the actor id is unknown, or the actor owns no such action.
 */
export type ResolveActivateArgs = {
  state: EncounterState;
  intent: RequestActivate;
  input: InputSource;
  actorId?: string;
  effects?: EffectsConfig;
};

export function resolveActivate(args: ResolveActivateArgs): ResolveResult {
  const { state, intent, input, actorId = "authority", effects } = args;
  // The activation's ledger for its reaction uses (D8): the declaration's reactors and any
  // Intercede its damage atoms take, settled in raise order into `reactionSpentBy`.
  const ledger = reactionLedger(effects?.loop ?? input.loop);
  // The reactions to the activation's declaration (`declaredReactions.ts`): a `hostileActions`
  // reaction to its unit target (Battlefield Awareness) resolves first, and the action resolves
  // against the state it leaves. The reactors' uses go on the ledger, so the action's own reaction
  // gates read them spent; their steps lead the record.
  const overlay = effects?.overlay;
  const reacted =
    overlay === undefined
      ? undefined
      : activationDeclaredReactions({ state, intent, overlay, dice: input.dice, interactive: effects?.interactive === true, loop: effects?.loop ?? input.loop ?? createEventLoop({ dice: input.dice }) });
  if (reacted?.kind === "needs_decision") return reacted;
  if (reacted === undefined || (reacted.steps.length === 0 && reacted.reactionSpentBy.length === 0 && reacted.warnings.length === 0)) return activate(args, ledger);
  useReaction(ledger, reacted.reactionSpentBy);
  const reactedState = reacted.steps.length > 0 ? unwrap(applyEncounter(state, { type: "apply_resolved", actorId, steps: reacted.steps, kind: "attack" })).state : state;
  const result = activate({ ...args, state: reactedState }, ledger);
  if (result.kind !== "resolved") return result;
  return {
    ...result,
    steps: [...reacted.steps, ...result.steps],
    warnings: [...reacted.warnings, ...result.warnings],
    command: { ...result.command, steps: [...reacted.steps, ...result.command.steps] },
  };
}

/** {@link resolveActivate} past the reactions to its declaration; `ledger` holds the activation's reaction uses. */
function activate(args: ResolveActivateArgs, ledger: ResolutionLedger): ResolveResult {
  const { state, intent, input, actorId = "authority", effects } = args;
  const actor = requireCombatant(state, intent.actor);
  if (intent.target !== undefined) requireCombatant(state, intent.target);

  const overlay = effects?.overlay ?? SEED_OVERLAY;
  // **The door runs ONCE, here, and its record feeds both halves of this resolution** — the clause
  // gather (immediately below) and the Recharge discharge (bottom of the function). `resolveAffordance`
  // is the one place a wire id becomes structure (`decisions/0176` ruling 3); resolving it twice would
  // re-open exactly the "two lookups that must agree" shape this project exists to close.
  const resolvedAffordance = resolveAffordance({ state, actorId: actor.id, wireId: intent.action, overlay });
  // An `ambiguous` verdict (a bare id naming several of this carrier's granted affordances) is rejected
  // pre-dice by `checkGrantedActionLegality` and never reaches here. It has no ONE record to gather or
  // discharge against, so both halves degrade to the id as named rather than guessing an affordance:
  // the gather falls back to its string path (which returns every clause for a bare id — the same
  // resolution this call had before the record existed), and the discharge to an exact-key scan of
  // `base.affordances` for the id as named (below), which finds nothing for an ambiguous bare id.
  const affordance = resolvedAffordance.kind === "affordance" ? resolvedAffordance.affordance : undefined;
  // `affordance.source` selects the entry AND the clause structurally — `granted` → the one clause at
  // `source.index`, `effect` → every clause on the entry (Power Up's both-clause fire). See
  // `gatherActions`' "Two ways in".
  const actions = gatherActions({
    ownerId: actor.id,
    entityId: intent.action,
    overlay,
    ...(affordance ? { source: affordance.source } : {}),
  });
  if (actions.length === 0) {
    throw new ResolveError(`resolveActivate: ${actor.id} has no overlay action "${intent.action}"`);
  }

  const steps: ResolvedStep[] = [];
  const warnings: string[] = [];
  const forcedAttacks: ForcedAttackRequest[] = [];
  const intercede: InterceptSink = { answers: intent.choices, interactive: effects?.interactive, ledger };
  const declines: string[] = [];
  let gatedClauses = 0;
  let unmetCondition: string | undefined;
  let declinedClauses = 0;

  // Area template origin (area-effects v1, Q3): the activate intent may carry a recorded
  // `site` (the template center a `for_each` with `origin: "site"` enumerates from) and a
  // `toward` (line/cone direction, phase-2). They are tagged `Cell`s (the `WireCell` wire
  // twin); validate each against the encounter's grid — a MISMATCH is warn-and-allow (GM
  // fiat for geometry), never an `err`. Range and LoS are not gated here: the room's pre-dice
  // ladder gates them first (`checkActivateSiteRange`, `checkActivateUnitReach`), and a
  // `force_*` path skips them on purpose. The recorded cell is the draw-and-record
  // input — never re-derived; replay re-walks with the same site.
  // Accelerate's marks redirect a thrown or deployed object that lands on one toward the other
  // mark, before it activates (`pairRedirectCell`). Only an action that throws or deploys
  // something at its site is redirected; Accelerate's own picks are not.
  const loose = actions.some((a) => throwsOrDeploys(a.effect.effect));
  const redirect = (cell: Cell): Cell => {
    const to = loose ? pairRedirectCell(state, cell) : undefined;
    if (to === undefined) return cell;
    warnings.push(`activate "${intent.action}": the throw lands on an Accelerate mark and is pushed from ${cellLabel(cell)} to ${cellLabel(to)}.`);
    return to;
  };
  const site = intent.site !== undefined ? redirect(intent.site as Cell) : undefined;
  const toward = intent.toward as Cell | undefined;
  if (site !== undefined) {
    const mismatch = cellGridMismatch(encounterGridMode(state), site);
    if (mismatch) warnings.push(`activate "${intent.action}": site ${mismatch} (allowed — GM fiat)`);
  }
  if (toward !== undefined) {
    const mismatch = cellGridMismatch(encounterGridMode(state), toward);
    if (mismatch) warnings.push(`activate "${intent.action}": toward ${mismatch} (allowed — GM fiat)`);
  }
  // Directed multi-pick placement (`jericho-directed-placement` D2): the player-picked
  // section cells, threaded the same warn-and-allow way `site`/`toward` are above. Nothing
  // consumes `ctx.sites` yet (that's `interpretDeployObject`'s directed-placement rewrite) —
  // this is purely additive transport.
  const sites = (intent.sites as Cell[] | undefined)?.map(redirect);
  if (sites !== undefined) {
    for (const s of sites) {
      const mismatch = cellGridMismatch(encounterGridMode(state), s);
      if (mismatch) warnings.push(`activate "${intent.action}": sites ${mismatch} (allowed — GM fiat)`);
    }
  }

  const ctx: EffectContext = {
    state,
    actors: { self: actor.id, attacker: actor.id, target: intent.target ?? actor.id },
    dice: input.dice,
    ...((effects?.loop ?? input.loop) !== undefined ? { loop: (effects?.loop ?? input.loop)! } : {}),
    ...(site !== undefined ? { site } : {}),
    ...(toward !== undefined ? { toward } : {}),
    ...(sites !== undefined ? { sites } : {}),
    // Interactive mode (step 4) prompts for an unanswered `choose`; the deterministic
    // default takes the first option. Recorded answers in `intent.choices` are honored
    // by both — interactivity only governs the *unanswered* case.
    choices: effects?.interactive ? promptingChoices(intent.choices) : recordedChoices(intent.choices),
    // The activating actor is the one forcing any save the action contains.
    defaultSaveDc: actor.base.saveTarget ?? 10,
    // shutdown-bootup-selfdestruct decision 5: a tech-activate (Scan/Lock On/Bolster — the
    // Quick Tech built-ins that route through `request_activate`, `quickTech.ts`) stamps
    // `cause: "tech"` on any status it lands, so Shut Down can later end it by provenance. Any
    // OTHER overlay action (Grapple, Brace, a granted system action, …) leaves this undefined.
    ...(QUICK_TECH_ACTIVATE_IDS.has(intent.action) ? { statusCause: "tech" as const } : {}),
    // status-catalog-completion P1.2: thread the overlay so an activated action's
    // `force_save` (if any) folds the actor's own Impaired/Bolster.
    overlay,
    // `npc-features-fielded-roster` Phase 6.1 — REAL BUG FOUND: this fire site never threaded
    // `interactive`/`directionAnswerable` onto `ctx`, unlike every attack-spine fire site
    // (`toHit.ts`/`attack.ts`/`damageApply.ts`/`attackTriggerFires.ts`), which all spread
    // `interactiveFire(effects)` — the exact drift `EffectsConfig`'s own doc comment warns
    // about ("hand-copying the individual flags is how the sites drift apart the next time
    // one is added"). `choose`'s halt rode `ctx.choices.requireAnswer` (independently derived
    // from `effects?.interactive` just above, line ~128) so a `kind:"action"` entry using
    // `choose` was never affected — but `move_self_toward_target`'s `toward:"chosen"`/`upTo`
    // halt checks `ctx.interactive` DIRECTLY, so EVERY `kind:"action"` entry authoring that
    // atom (Charge, here) silently took the non-interactive "could not place" no-op through
    // `resolveActivate` instead of ever raising its direction prompt — invisible until Charge
    // needed a REAL interactive round-trip through this exact path. Fixed by spreading the
    // same helper every other fire site already uses.
    ...interactiveFire(effects),
    // `npc-features-fielded-roster` Phase 13.2 — an action's `forced_attack` (Avalanche Charge's
    // Chain Axe swing) queues here; the referee resolves it after this action's own steps land.
    forcedAttacks,
    // A `damage` atom's Intercede (`nonAttackIntercept.ts`) asks with this intent's answers.
    intercede,
    declines,
    // The activated item's frozen name, so a rider this action deals is sourced
    // (`narration-ledger-retirement` 2.3). The effect class freezes no name and stays source-less.
    ...(affordance?.name !== undefined ? { activating: { name: affordance.name } } : {}),
    activatingEntry: affordance
      ? affordance.source.kind === "granted"
        ? affordance.source.itemId
        : affordance.source.entityId
      : (bareGrantedId(intent.action) ?? intent.action),
  };

  try {
    for (const a of actions) {
      if (a.effect.condition) {
        // Same `{state, actors, spatial}` the action `ctx` already carries (Phase 7.2).
        const pctx = predicateContextFrom(ctx);
        if (!evaluatePredicate(a.effect.condition, pctx)) {
          warnings.push(`activate "${intent.action}": condition unmet — no effect`);
          gatedClauses++;
          unmetCondition ??= unmetRequirement(a.effect.condition, pctx);
          continue;
        }
      }
      const declinesBefore = declines.length;
      const r = interpretEffect(a.effect.effect, ctx);
      if (declines.length > declinesBefore) declinedClauses++;
      steps.push(...r.steps);
      warnings.push(...r.warnings);
    }
  } catch (sig) {
    // An unanswered `choose` in interactive mode (step 4): turn the control-flow signal
    // into a `needs_decision` the authority round-trips to the player. Iterate-pure —
    // the re-submitted intent (with the answer recorded) re-runs this whole resolution.
    if (sig instanceof NeedsDecisionSignal) {
      return {
        // `who` defaults to the acting actor (every existing activate-path `choose`); a
        // cross-actor reaction signal would carry its own `who` (reactive-defenses).
        kind: "needs_decision",
        who: sig.who ?? actor.id,
        promptId: sig.promptId,
        prompt: sig.prompt,
        options: sig.options,
        answerKind: sig.answerKind,
        ...(sig.section ? { section: sig.section } : {}),
      };
    }
    throw sig;
  }

  stampSaveFx({ steps, actor: actor.id, range: actor.base.actionRanges?.[affordance?.key ?? intent.action] ?? actor.base.actionRanges?.[intent.action], site });

  // Read BEFORE the Recharge discharge below, which is bookkeeping rather than authored effect.
  const disposition = activationDisposition({ bodySteps: steps.length, clauses: actions.length, gatedClauses, declinedClauses });

  // Recharge discharge (`npc-features-fielded-roster` Phase 3.1, RAW Core p.281): a granted
  // action whose feature carries `tg_recharge {N}` becomes discharged the moment it activates
  // — unconditional on whatever its authored body did or didn't emit, mirroring
  // `foldWeaponFireBookkeeping`'s "fired regardless of outcome" posture for a weapon's own
  // Recharge discharge (`resolve/weaponConsume.ts`). A no-op when the action carries no Recharge
  // tag (the common case), or when it's ALREADY discharged (idempotent — the pre-dice
  // `checkGrantedActionLegality` wall should have rejected before this ever runs, but replay/undo
  // safety doesn't depend on that).
  //
  // **The Recharge target and the ledger key both come off the frozen record, never
  // `intent.action` raw** ({@link resolveAffordance}, `economy/carriedActions.ts`; `decisions/0176`
  // ruling 3): `request_activate` legitimately accepts a BARE entry id as well as a composite
  // `<itemId>:<index>` one, and for the GRANTED class (mech systems, pilot gear, NPC features) the
  // frozen record is minted per affordance — so a bare fire read raw found no recharge target,
  // pushed no `discharge_set`, and left the action unlimited
  // (`projects/superseded/bare-id-activation-never-discharges.md`, measured against a real spawned
  // Bastion). The effect class resolves to its own bare-keyed record, untouched. This is the SAME
  // door `checkGrantedActionLegality` gates through — one record, both sides.
  // The record resolved at the top of this function (the door runs once — see there).
  const discharge = affordance ?? {
    key: intent.action,
    recharge: actor.base.affordances?.find((a) => a.key === intent.action)?.recharge,
  };
  // An action that ends the system's effect rather than using it opts out (`spendsRecharge: false`,
  // Defense Net's Deactivate); the flag is on the clause, so it holds only when every fired clause says so.
  const spendsRecharge = actions.some((a) => a.effect.spendsRecharge !== false);
  // A weapon cost settled where it stands. Its grounding skips an item already discharged, reading
  // the SAME ledger `applyResolved`'s `discharge_set` guard does (`affordance-table` Phase 3.1): a
  // guard on another substrate would push a step the reducer no-ops, whose INVERSE then clears a
  // discharge that was already standing.
  if (discharge.recharge !== undefined && spendsRecharge) {
    steps.push(...spendStepsNow([{ kind: "weapon", carrier: actor.id, key: discharge.key, spend: "discharge" }], state, effects?.loop ?? input.loop));
  }

  const command: ApplyResolvedCommand = { type: "apply_resolved", actorId, steps, kind: "action" };
  return {
    kind: "resolved",
    command,
    steps,
    warnings,
    disposition,
    ...(disposition === "gated" && unmetCondition !== undefined ? { unmetCondition } : {}),
    ...(forcedAttacks.length > 0 ? { forcedAttacks } : {}),
    ...settledReactions(ledger),
    // The action's own move, for the referee's Trample sweep (`Resolved.movePath`).
    ...(ctx.movePath !== undefined && ctx.movePath.mover === actor.id ? { movePath: ctx.movePath } : {}),
  };
}

/**
 * Stamp the action's {@link import("@lancer-vtt/domain").SaveFx} on every save it forced on another
 * unit (`attack-animations` 1.1): a Frag Grenade's Agility saves carry a lobbed shell and its Blast
 * so the map can throw it. The palette is the first damage the action dealt. An action that
 * declares no reach forces its saves without a throw to draw, and a save the actor rolls itself is
 * no attack, so neither is stamped.
 */
function stampSaveFx(args: { steps: ResolvedStep[]; actor: string; range: readonly WeaponRange[] | undefined; site: Cell | undefined }): void {
  const { steps, actor, range, site } = args;
  const damage = steps.find((s) => s.op === "damage");
  const fx = actionFx(range, damage?.op === "damage" ? damage.dtype : undefined);
  if (fx === undefined) return;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    if (step.op === "save" && step.actor !== actor) steps[i] = { ...step, fx: { ...fx, source: actor, ...(site !== undefined ? { site } : {}) } };
  }
}

/**
 * `decisions/0162`'s three classes, from what the authored body did. A body that emitted anything
 * ran. One that emitted nothing is `gated` when every clause's condition was false, `declined` when
 * every clause that did run took an authored empty `choose` option, and `ran` otherwise (it ran and
 * produced nothing).
 */
function activationDisposition(args: { bodySteps: number; clauses: number; gatedClauses: number; declinedClauses: number }): "gated" | "declined" | "ran" {
  const { bodySteps, clauses, gatedClauses, declinedClauses } = args;
  if (bodySteps > 0) return "ran";
  if (gatedClauses === clauses) return "gated";
  return gatedClauses + declinedClauses === clauses ? "declined" : "ran";
}

/** Does an action body throw or deploy something at a picked space (a site-origin area, a deployable, a mine)? */
function throwsOrDeploys(atoms: readonly EffectAtom[]): boolean {
  return atoms.some((a) => {
    if (a.op === "deploy_object" || a.op === "deploy_mine") return true;
    if (a.op === "for_each" && "origin" in a.in && a.in.origin === "site") return true;
    if (a.op === "create_area" && a.origin === "site") return true;
    const nested = [
      ...("then" in a && Array.isArray(a.then) ? [a.then] : []),
      ...("else" in a && Array.isArray(a.else) ? [a.else] : []),
      ...("effect" in a && Array.isArray(a.effect) ? [a.effect] : []),
      ...("on_fail" in a && Array.isArray(a.on_fail) ? [a.on_fail] : []),
      ...("on_pass" in a && Array.isArray(a.on_pass) ? [a.on_pass] : []),
      ...(a.op === "choose" ? a.options.map((o) => o.effect) : []),
    ];
    return nested.some((n) => throwsOrDeploys(n as EffectAtom[]));
  });
}

/** A cell as `x,y` for an advisory. */
function cellLabel(cell: Cell): string {
  return "x" in cell ? `${cell.x},${cell.y}` : JSON.stringify(cell);
}
