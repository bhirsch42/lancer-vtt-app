/**
 * **`refereeSelfAction`** — the referee for the room's **seven self-gating,
 * no-interactive-dice bespoke intents**: Hide
 * (`request_hide`; a GM forces it through `gm_force`), Disengage (`request_disengage`), Shut Down
 * (`request_shutdown`), Boot Up (`request_boot_up`), Engage COMP/CON
 * (`request_engage_compcon`), Self-Destruct (`request_self_destruct`), End Attack
 * (`end_attack`), and Stop Barrage as Skirmish (`stop_barrage_as_skirmish`, which mints a bare
 * `convert_barrage_to_skirmish` exactly as End Attack mints a bare `close_attack`).
 *
 * **Why these seven are their own entry point, not a `refereeIntent` branch.** Every one of
 * them is routed off `backend/src/encounterRoom.ts`'s `resolveIntentAfterReveal` BEFORE the
 * shared budget/once-per-turn-ledger/granted-activate/actor-status/mid-attack-lock gate ladder
 * even starts (unlike `refereeIntent`'s generic `resolve()`/`resolveActivate()` flow, which
 * runs strictly AFTER that ladder) — so each composes its OWN complete legality gate (its own
 * `checkBudget` call plus, for five of the seven, one bespoke precondition) and never depends
 * on anything room-side having run first. None draws dice and **none can round-trip a
 * `needsDecision`** — every call either rejects, no-ops (an idempotent verb re-applied — e.g.
 * Hide on an already-Hidden actor), or resolves in exactly one shot.
 *
 * **What each mints.** Six of the seven (every one but End Attack) build a single grounded
 * step list via their own pure step-builder (`hideSteps`/`disengageSteps`/`shutDownSteps`/
 * `bootUpSteps`/`engageCompConSteps`/`selfDestructSteps`), fold it into one `apply_resolved`
 * (+ a `spend_action` sibling in the SAME atomic batch, gated on the actor's turn phase being
 * `"acting"` — mirrors every other resolution's fold), and stamp the room's
 * {@link ResolutionBroadcastRider} on that single entry (`revealedIds: []` always — none of
 * these seven runs its own post-resolve auto-reveal sweep; the room's PRE-DICE reveal, already
 * run ahead of this call by `resolveIntent`'s `revealConcealed`, is the only reveal any of them
 * ever sees) so `EncounterRoom.applyRefereePlanEntries` broadcasts it as a resolution — exactly
 * the mechanism `refereeIntent`'s generic path uses. End Attack mints a bare `close_attack`
 * with **no** rider — `applyRefereePlanEntries` then falls through to a plain `broadcastChange`.
 *
 * **What stays room-side, in front of this call** (same list `refereeIntent`'s own header
 * documents, restated for this entry point): the ownership gate, `resolutionAttribution`, the
 * pre-dice auto-reveal guard, the held-action lockout, every OTHER bespoke intent's dispatch,
 * and — for these seven specifically — the room never runs the shared budget/ledger/status/
 * mid-attack-lock ladder at all before calling here (unlike the generic path), since each of
 * these composes an equivalent, narrower gate itself.
 */
import { activeAttack, hasStatus, PROWLING_STATUS, type CombatantId, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import type {
  EndAttack,
  StopBarrageAsSkirmish,
  RequestBootUp,
  RequestDisengage,
  RequestEngageCompCon,
  RequestTakeBackCompCon,
  RequestHide,
  RequestSelfDestruct,
  RequestShutDown,
} from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { canStillUseAction, checkBootUpLegality, checkBudget, checkEngageCompConLegality, checkTakeBackCompConLegality, checkSelfDestructLegality, checkStopBarrageAsSkirmish, intentCost } from "../economy";
import { checkHideCover, hideSteps } from "../hide";
import { auraFacetSource } from "../aura";
import { disengageSteps } from "../disengage";
import { bootUpSteps, shutDownSteps } from "../shutdown";
import { engageCompConSteps, takeBackCompConSteps } from "../engageCompCon";
import { selfDestructSteps } from "../meltdown";
import { createScratchExecutor } from "./scratchExecutor";
import { headlessAbout, rejected, type ResolutionBroadcastRider, type SpendPolicy } from "./refereeIntent";
import { checkActorStatusLegality } from "../statusLegality";
import type { RefereePlan } from "./types";
import { createEventLoop, type EventLoop } from "../events/loop";
import { raiseHeatCleared } from "../events/trackEvents";
import { economyNow } from "../events/gameEvents";

/** `refereeSelfAction`'s bounded call context — just the command-log attribution; none of the seven need dice/overlay/checkpoint consumers. */
export type RefereeSelfActionCtx = {
  actorId: string;
};

/** The intent shapes `refereeSelfAction` handles — the self-gating, no-dice carve-out of the bespoke resolvers. */
export type SelfActionIntent =
  | RequestHide
  | RequestDisengage
  | RequestShutDown
  | RequestBootUp
  | RequestEngageCompCon
  | RequestTakeBackCompCon
  | RequestSelfDestruct
  | EndAttack
  | StopBarrageAsSkirmish;

/** The self actions a GM override can force (`decisions/0209`): every one but the two lock-bookkeeping verbs. */
export type ForceableSelfIntent = Exclude<SelfActionIntent, EndAttack | StopBarrageAsSkirmish>;

/**
 * Apply one resolution `command` to a fresh scratch pass, stamping the primary (and only)
 * entry with a {@link ResolutionBroadcastRider} carrying `resolution` — the shared tail every
 * one of the six resolution-shaped verbs below ends on.
 */
function applySelfResolution(args: {
  /** The acting combatant, recorded as `about.actor` (`narration-ledger-retirement` 2.1). */
  actor: CombatantId;
  state: EncounterState;
  actorId: string;
  command: EncounterCommand;
  resolution: ResolutionBroadcastRider["resolution"];
}): RefereePlan {
  const { actor, state, actorId, command, resolution } = args;
  const exec = createScratchExecutor(state);
  const rider: ResolutionBroadcastRider = { kind: "resolution", resolution: { ...resolution, about: resolution.about ?? headlessAbout(actor, resolution.kind) }, revealedIds: [] };
  unwrap(exec.apply(command, actorId, rider));
  return exec.finish();
}

/**
 * The referee for the seven self-gating bespoke intents — see this file's header. Every gate
 * reject returns `{entries: [], rejection}`; an idempotent no-op (steps gate to zero) returns
 * `{entries: [], finalState: state}` with neither, mirroring `refereeIntent`'s own zero-step
 * no-op shape. The gameplay door: {@link selfActionLegality}, then {@link resolveSelfAction}.
 */
export function refereeSelfAction(state: EncounterState, intent: SelfActionIntent, ctx: RefereeSelfActionCtx): RefereePlan {
  const { actorId } = ctx;

  // ── End Attack — close the mid-attack lock, no resolution, no rider. No status-wall call: ──
  // ── this is bookkeeping that CLOSES a lock already opened by an earlier legal action, not a ──
  // ── new action of its own — walling it would strand a mid-attack Stunned actor (e.g. a ──
  // ── reaction's structure damage → System Trauma) inside a lock it could never close. ──
  if (intent.type === "end_attack") {
    const activation = state.activation;
    const lock = activeAttack(activation);
    if (lock === null || activation.turn.phase !== "acting" || activation.turn.actor !== intent.attacker) {
      return rejected(state, `end attack: ${intent.attacker} is not mid-attack`, "illegal");
    }
    const command: EncounterCommand = { type: "close_attack", actorId, combatantId: intent.attacker };
    const exec = createScratchExecutor(state);
    unwrap(exec.apply(command, actorId, undefined));
    return exec.finish();
  }

  // ── Stop Barrage as Skirmish — re-price a one-mount Barrage and close its lock. Bookkeeping ──
  // ── like End Attack (no status wall, no dice, no rider); `checkStopBarrageAsSkirmish` is the ──
  // ── whole legality (`decisions/0049`, 2026-09-24 amendment). ──
  if (intent.type === "stop_barrage_as_skirmish") {
    const skirmishUsable = canStillUseAction({ state, actor: intent.attacker, id: "skirmish" });
    const legality = checkStopBarrageAsSkirmish({ state, attackerId: intent.attacker, skirmishUsable });
    if (!legality.ok) return rejected(state, legality.error, "illegal");
    const command: EncounterCommand = { type: "convert_barrage_to_skirmish", actorId, combatantId: intent.attacker };
    const exec = createScratchExecutor(state);
    unwrap(exec.apply(command, actorId, undefined));
    return exec.finish();
  }

  // The self actions draw no dice; the loop carries the events they raise (Shut Down's heat_cleared).
  const loop = createEventLoop({ dice: { roll: () => { throw new Error("a self action draws no dice"); } } });
  return selfActionLegality(state, intent) ?? resolveSelfAction({ state, intent, ctx, policy: { kind: "rules" }, loop });
}

/**
 * **The legality half** of the six self actions, in the room's gate order: the Stunned/Shut-Down/
 * Down-and-Out wall first (Boot Up's own exception), then the budget, then each verb's own
 * precondition. `undefined` when the action is legal. A GM override never runs it.
 */
function selfActionLegality(state: EncounterState, intent: ForceableSelfIntent): RefereePlan | undefined {
  const actor = intent.actor;
  // Boot Up passes `act_boot_up`: the ONE literal that converts the pinned
  // `STUNNED_ACTION_EXCEPTIONS` entry (`statusLegality.ts`) from inert to load-bearing — a
  // Shut-Down (hence Stunned, via `isStunned`'s composite) mech must still be able to Boot Up.
  // Shut Down's wall also closes the "repeatable request_shutdown" loophole: a Shut Down mech IS
  // Stunned, so it can't retake the Quick action (RAW p.76).
  const statusLegality = checkActorStatusLegality({ state, actor, actionId: intent.type === "request_boot_up" ? "act_boot_up" : null });
  if (!statusLegality.ok) return rejected(state, statusLegality.error, "illegal");
  if (intent.type === "request_take_back_compcon") {
    const legality = checkTakeBackCompConLegality(state, intent);
    return legality.ok ? undefined : rejected(state, legality.error, "illegal");
  }
  const budget = checkBudget(state, intentCost(intent));
  if (!budget.ok) return rejected(state, budget.error, "economy");
  if (intent.type === "request_hide") {
    // Prowling (Infiltrator's "you can Hide even in plain sight of enemies"): the cover
    // precondition is waived for a Prowling actor. Gated at the Hide-ACTION
    // leg (not inside `checkHideCover` itself) so the reveal leg — which also calls
    // `checkHideCover` — stays governed by the separate Prowling reveal exemption in
    // `revealExposedHiddenSteps`; the two stay independent. Budget still applies (RAW: Hide is a
    // Quick action); only the cover requirement drops.
    const acty = state.combatants[actor];
    // A hostile inside a Lotus Projector's field "cannot Hide in the area" (`deny_hide`): checked
    // ahead of the Prowling waiver and `checkHideCover`'s Invisible bypass, which it overrides. The
    // reveal legs never read it: RAW strips Hidden only when a hostile ends its turn in the field.
    const deniedBy = acty ? auraFacetSource(state, acty, "deny_hide") : undefined;
    if (acty && deniedBy) return rejected(state, `hide: ${acty.name} is inside ${deniedBy.name}'s field and can't Hide there`, "illegal");
    if (!acty || !hasStatus(acty.statuses, PROWLING_STATUS)) {
      const cover = checkHideCover(state, actor);
      if (!cover.ok) return rejected(state, cover.error, "illegal");
    }
    return undefined;
  }
  const legality =
    intent.type === "request_boot_up"
      ? checkBootUpLegality(state, intent)
      : intent.type === "request_engage_compcon"
        ? checkEngageCompConLegality(state, intent)
        : intent.type === "request_self_destruct"
          ? checkSelfDestructLegality(state, intent)
          : { ok: true as const };
  return legality.ok ? undefined : rejected(state, legality.error, "illegal");
}

/**
 * **The resolution half**: the verb's steps, folded with its action spend under `policy`. The
 * gameplay door spends while a turn is acting; a GM override (`decisions/0209`,
 * `./refereeForce.ts`) only on the actor's own turn. It re-checks no legality.
 */
export function resolveSelfAction(args: { state: EncounterState; intent: ForceableSelfIntent; ctx: RefereeSelfActionCtx; policy: SpendPolicy; loop: EventLoop }): RefereePlan {
  const { state, intent, ctx, policy, loop } = args;
  const { actorId } = ctx;
  const actor = intent.actor;
  const kind = SELF_ACTION_KIND[intent.type];
  const steps =
    intent.type === "request_hide"
      ? hideSteps(state, actor)
      : intent.type === "request_disengage"
        ? disengageSteps(state, actor)
        : intent.type === "request_shutdown"
          ? shutDownSteps(state, actor)
          : intent.type === "request_boot_up"
            ? bootUpSteps(state, actor)
            : intent.type === "request_engage_compcon"
              ? engageCompConSteps(state, actor)
              : intent.type === "request_take_back_compcon"
                ? takeBackCompConSteps(state, actor)
                : selfDestructSteps(state, actor, intent.countdown);
  // Every verb but Take Back is an idempotent no-op on zero steps (already Hidden, already
  // Disengaged, already Shut Down or booted, already Engaged, an unknown actor).
  if (steps.length === 0 && intent.type !== "request_take_back_compcon") return { entries: [], finalState: state };
  if (intent.type === "request_shutdown") raiseHeatCleared(loop, { combatant: actor, before: state.combatants[actor]?.current.heat ?? 0, after: 0 });
  const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps, kind };
  // Take Back is a protocol that spends nothing; the rest spend what `intentCost` prices them at.
  const spend = intent.type === "request_take_back_compcon" ? [] : economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: intentCost(intent).points }], { state, policy });
  const command: EncounterCommand = spend.length > 0 ? { type: "batch", commands: [resolved, ...spend] } : resolved;
  return applySelfResolution({ actor, state, actorId, command, resolution: { steps, kind, actorId } });
}

/** Each forceable self action's `apply_resolved` kind. */
const SELF_ACTION_KIND: Record<ForceableSelfIntent["type"], string> = {
  request_hide: "hide",
  request_disengage: "disengage",
  request_shutdown: "shutdown",
  request_boot_up: "boot_up",
  request_engage_compcon: "engage_compcon",
  request_take_back_compcon: "take_back_compcon",
  request_self_destruct: "self_destruct",
};
