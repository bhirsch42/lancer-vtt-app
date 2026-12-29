/**
 * **`refereeSharedGateAction`** — the referee for the room's **three POST-LADDER pilot↔mech
 * identity intents**: Dismount (`request_dismount`), Eject (`request_eject`), and Reload
 * (`request_reload`).
 *
 * **Why these three are NOT self-gating like every other bespoke referee entry point
 * (`refereeSelfAction`/`refereeContestAction`/`refereeDeployAction`/`refereeIdentityAction`).**
 * Every OTHER bespoke intent is routed off `backend/src/encounterRoom.ts`'s
 * `resolveIntentAfterReveal` BEFORE the shared budget/once-per-turn-ledger/granted-activate/
 * actor-status/mid-attack-lock gate ladder even starts, so each composes its own complete,
 * independent legality gate. These three are the deliberate exception: the room dispatches them
 * AFTER that shared ladder has ALREADY run — once, for every intent that reaches it, generic or
 * bespoke alike — SPECIFICALLY so `checkActorStatusLegality`'s `STUNNED_ACTION_EXCEPTIONS` (which
 * pins the bare action ids `act_dismount`/`act_eject`) lets a Stunned or Shut-Down mech still
 * dispatch Dismount/Eject (RAW Core p.78 — climbing out doesn't require the mech to still be
 * capable of acting). Reload reaches this same post-ladder seam too (bare id `"reload"`, no
 * `STUNNED_ACTION_EXCEPTIONS` carve-out needed — it's dispatched by the on-foot pilot, never a
 * Stunned mech actor), because that is genuinely where the room dispatches it.
 *
 * **The load-bearing constraint: the shared ladder STAYS room-side, and this function must NEVER
 * re-run it.** `refereeSharedGateAction` takes state where budget/once-per-turn-ledger/
 * granted-activate/actor-status/mid-attack-lock have ALREADY passed — it composes ONLY each
 * verb's own bridge-specific legality (`checkDismountLegality`/`checkEjectLegality`/
 * `checkReloadLegality` — adjacency/occupancy/footprint-fit/loaded-weapon checks the shared
 * ladder knows nothing about), never a `checkBudget` or status/ledger call of its own. That is
 * why it lives in its own file rather than folded into `refereeIdentityAction`: a reader must be
 * able to tell, from the file alone, that these three answer to a DIFFERENT precondition than
 * the other six identity verbs (which are fully self-gating). Naming the file/function after the
 * SEAM (shared gate already ran) rather than the domain (pilot↔mech identity, which
 * `refereeIdentityAction` already claims) keeps that distinction visible at every call site.
 *
 * **What each mints.** Dismount/Eject each mint `batch[add_combatant, apply_resolved,
 * stamp_activated (, spend_action, end_turn on acting)]` — the freshly-spawned pilot is stamped
 * `activated` for the double-activation guard, and the mech's own turn ends. Reload mints a bare
 * `apply_resolved` (+ `spend_action` on `acting`, no `end_turn` — Reload never crosses the
 * pilot/mech activation boundary). All three stamp `ResolutionBroadcastRider{revealedIds: []}` —
 * none runs a post-resolve reveal sweep.
 *
 * **Dismount ALSO fires `on_action_taken`**, after its batch commits, targeted at the
 * just-spawned pilot rather than the carrier — see the dismount arm's own comment and
 * {@link fireActionTakenInto}. Eject and Reload deliberately do not: nothing is authored against
 * them, and adding an unexercised fire site would widen the `carrierVectorReach` surface for no
 * content. Because that fire runs arbitrary authored clauses, this file DOES chain
 * `chainDestroyAndMoveFollowups` (a fired clause can damage or move something) — the three
 * verbs' own resolutions never kill anything themselves.
 *
 * **What stays room-side, in front of this call**: EVERYTHING `refereeIdentityAction`'s own
 * header lists, PLUS — uniquely for these three — the shared budget/once-per-turn-ledger/
 * granted-activate/actor-status/mid-attack-lock gate ladder itself, run once by
 * `resolveIntentAfterReveal` before dispatching here.
 */
import type { Cell, CombatantId, EncounterCommand, EncounterState } from "@lancer-vtt/domain";
import type { DiceSource } from "../../dice";
import type { RequestDismount, RequestEject, RequestReload } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { checkDismountLegality, checkEjectLegality, dismountedPilotIdFor, dismountSteps, ejectSteps, spawnDismountedPilot } from "../pilotBridge";
import { checkReloadLegality, reloadSteps } from "../reload";
import { intentCost } from "../economy";
import { diceInputSource, resolveActionTakenTrigger } from "../resolve";
import type { LoadedOverlay } from "../effects";
import { createScratchExecutor, type ScratchExecutor } from "./scratchExecutor";
import { chainDestroyAndMoveFollowups, headlessAbout, rejected, warningRider, type ResolutionBroadcastRider } from "./refereeIntent";
import type { RefereePlan } from "./types";
import { observeTrackChanges } from "./trackObserver";
import { createEventLoop, type EventLoop } from "../events/loop";
import { economyNow, RULES_SPEND } from "../events/gameEvents";

/**
 * `refereeSharedGateAction`'s call context — the command-log attribution plus the two the
 * Dismount arm's `on_action_taken` fire needs.
 *
 * **`dice`/`overlay` are here for the TRIGGER, not the verbs.** None of the three verbs itself
 * draws a die or reads the overlay; Dismount fires the `on_action_taken` trigger bus (see
 * {@link fireActionTakenInto}), and an arbitrary authored clause on that bus may draw dice and
 * must be gathered against the live overlay.
 */
export type RefereeSharedGateActionCtx = {
  actorId: string;
  dice: DiceSource;
  overlay: LoadedOverlay;
};

/** The ctx with the intent's event loop, which the action-taken fire and the track observer raise into. */
type LoopedCtx = RefereeSharedGateActionCtx & { loop: EventLoop };

/** The intent shapes `refereeSharedGateAction` handles — the POST-LADDER carve-out of the bespoke resolvers (see `refereeIdentityAction.ts` for the six PRE-LADDER siblings). */
export type SharedGateActionIntent = RequestDismount | RequestEject | RequestReload;

/**
 * Apply one resolution `command` to a fresh scratch pass, stamping the primary (and only) entry
 * with a {@link ResolutionBroadcastRider} carrying `resolution` — the shared tail all three verbs
 * below end on. Mirrors every other referee file's own tiny private builder (not imported across
 * files — each is a few lines, kept local to its own file per the established convention).
 */
function applySharedGateResolution(args: {
  /** The acting combatant, recorded as `about.actor` (`narration-ledger-retirement` 2.1). */
  actor: CombatantId;
  state: EncounterState;
  actorId: string;
  command: EncounterCommand;
  resolution: ResolutionBroadcastRider["resolution"];
  /**
   * Ran on the SAME scratch pass once `command` has committed, before `finish()` — the seam
   * Dismount's `on_action_taken` fire rides. Absent for Eject/Reload, which fire nothing.
   */
  after?: (exec: ScratchExecutor) => void;
}): RefereePlan {
  const { actor, state, actorId, command, resolution, after } = args;
  const exec = createScratchExecutor(state);
  const rider: ResolutionBroadcastRider = { kind: "resolution", resolution: { ...resolution, about: resolution.about ?? headlessAbout(actor, resolution.kind) }, revealedIds: [] };
  unwrap(exec.apply(command, actorId, rider));
  after?.(exec);
  return exec.finish();
}

/**
 * `on_action_taken` fire for `carrierId` having just taken `actionId` — the third mirror of
 * `refereeIntent.ts`'s own (module-local, unexported) `fireActionTaken`, reusing its two exported
 * primitives ({@link resolveActionTakenTrigger} + {@link chainDestroyAndMoveFollowups}) exactly
 * as `refereeCommand.ts`'s copy does, rather than re-deriving the chain.
 *
 * **The one thing this copy does that neither sibling does: it passes `primaryTarget`.** Dismount
 * is the only action whose fired clause must land on a combatant OTHER than its carrier — the
 * mech carries the talent, the just-spawned on-foot pilot receives the effect. See
 * {@link ResolveActionTakenTriggerArgs.primaryTarget}.
 */
function fireActionTakenInto(exec: ScratchExecutor, ctx: LoopedCtx, args: { carrierId: string; actionId: string; primaryTarget: string }): void {
  const { carrierId, actionId, primaryTarget } = args;
  const resolved = resolveActionTakenTrigger({
    state: exec.state,
    carrierId,
    actionId,
    input: diceInputSource(ctx.dice, ctx.loop),
    overlay: ctx.overlay,
    actorId: ctx.actorId,
    primaryTarget,
  });
  if (resolved === null) return;
  const command =
    resolved.resourceCapConsumeSteps !== undefined && resolved.resourceCapConsumeSteps.length > 0
      ? { ...resolved.command, steps: [...resolved.command.steps, ...resolved.resourceCapConsumeSteps] }
      : resolved.command;
  unwrap(exec.apply(command, ctx.actorId, warningRider({ kind: "action_taken_trigger", steps: resolved.command.steps, actorId: ctx.actorId, actor: carrierId, warnings: resolved.warnings })));
  chainDestroyAndMoveFollowups(exec, ctx.actorId, resolved.command.steps);
}

/**
 * The referee for the three POST-LADDER pilot↔mech identity intents — see this file's header.
 * Every gate reject returns `{entries: [], rejection}`. **None of the three can return a
 * `needsDecision`**, and none has a legitimate no-op shape (each verb's own bridge-specific
 * legality gate already guarantees a resolvable attempt before reaching here).
 */
/** {@link adjudicateSharedGateAction} with the track observer's `track_damage`/`heat` fires after it (`trackObserver.ts`). */
export function refereeSharedGateAction(state: EncounterState, intent: SharedGateActionIntent, ctx: RefereeSharedGateActionCtx): RefereePlan {
  const loop = createEventLoop({ dice: ctx.dice });
  return observeTrackChanges({ before: state, plan: adjudicateSharedGateAction(state, intent, { ...ctx, loop }), ctx: { ...ctx, loop } });
}

function adjudicateSharedGateAction(state: EncounterState, intent: SharedGateActionIntent, ctx: LoopedCtx): RefereePlan {
  const { actorId } = ctx;
  const acting = state.activation.turn.phase === "acting";

  // ── Dismount (`act_dismount`, RAW p.70) — the mech's Full action: the pilot climbs out into ──
  // ── `intent.at` (an adjacent free space), the mech gains `Unpiloted`, and the mech's turn ──
  // ── ENDS. Checks only its OWN bridge-specific legality (`checkDismountLegality`) — the ──
  // ── shared ladder already ran. ──
  if (intent.type === "request_dismount") {
    const at = intent.at as Cell;
    const legality = checkDismountLegality(state, intent.actor, at);
    if (!legality.ok) return rejected(state, legality.error, "illegal");
    const mech = state.combatants[intent.actor]!;
    const pilotId = dismountedPilotIdFor(intent.actor);
    const pilot = spawnDismountedPilot(mech, pilotId, at);
    const steps = dismountSteps(intent.actor, pilotId);
    const commands: EncounterCommand[] = [
      { type: "add_combatant", actorId, combatant: pilot },
      { type: "apply_resolved", actorId, steps, kind: "dismount" },
      // The freshly-spawned pilot is stamped into `activated` for the current round — it can't
      // ALSO take a fresh turn this same round (the double-activation guard).
      { type: "stamp_activated", actorId, combatantId: pilotId },
    ];
    // The priced cost, not a literal Full: a standing re-price (Black Thumb 1's Quick Dismount) is
    // what the budget gate charged.
    const points = intentCost(intent, ctx.overlay, state).points;
    if (acting) commands.push(...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: points, actionId: "act_dismount" }], { state, policy: RULES_SPEND }), { type: "end_turn", actorId, combatantId: intent.actor });
    const command: EncounterCommand = { type: "batch", commands };
    return applySharedGateResolution({ actor: intent.actor,
      state,
      actorId,
      command,
      resolution: { steps, kind: "dismount", actorId },
      // `on_action_taken` for `act_dismount`, fired AFTER the batch commits so `exec.state`
      // already carries the spawned pilot the clause targets.
      //
      // **NOT gated on the `acting`-only `spend_action` sibling above** — a one-character
      // mistake with a silent failure mode: an out-of-turn/setup Dismount spends no action
      // points, and RAW still grants Black Thumb's personal shield. The economy fold and the
      // trigger fire answer to different questions.
      after: (exec) => fireActionTakenInto(exec, ctx, { carrierId: intent.actor, actionId: "act_dismount", primaryTarget: pilotId }),
    });
  }

  // ── Eject (`act_eject`, RAW p.70) — the mech's Quick action: the pilot is flung to ──
  // ── `intent.at` (within fly 6), the mech gains `Unpiloted` + `Impaired` + the Eject lockout, ──
  // ── and the mech's turn ENDS. Mirrors Dismount exactly, differing only in placement range + ──
  // ── the extra mech-side steps `ejectSteps` records. ──
  if (intent.type === "request_eject") {
    const at = intent.at as Cell;
    const legality = checkEjectLegality(state, intent.actor, at);
    if (!legality.ok) return rejected(state, legality.error, "illegal");
    const mech = state.combatants[intent.actor]!;
    const pilotId = dismountedPilotIdFor(intent.actor);
    const pilot = spawnDismountedPilot(mech, pilotId, at);
    const steps = ejectSteps(state, intent.actor, pilotId);
    const commands: EncounterCommand[] = [
      { type: "add_combatant", actorId, combatant: pilot },
      { type: "apply_resolved", actorId, steps, kind: "eject" },
      { type: "stamp_activated", actorId, combatantId: pilotId },
    ];
    if (acting) commands.push(...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 1, actionId: "act_eject" }], { state, policy: RULES_SPEND }), { type: "end_turn", actorId, combatantId: intent.actor });
    const command: EncounterCommand = { type: "batch", commands };
    return applySharedGateResolution({ actor: intent.actor, state, actorId, command, resolution: { steps, kind: "eject", actorId } });
  }

  // ── Reload (RAW Core p.75) — the on-foot pilot's own ──
  // ── Quick action: clears one named (or, absent a name, the FIRST) Loading pilot weapon's ──
  // ── `loaded:<instanceKey>` resource. No `end_turn` fold — Reload doesn't cross the ──
  // ── pilot/mech activation boundary. ──
  const legality = checkReloadLegality(state, intent.actor, intent.weapon);
  if (!legality.ok) return rejected(state, legality.error, "illegal");
  const steps = reloadSteps(legality.value);
  const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps, kind: "reload" };
  const command: EncounterCommand = acting ? { type: "batch", commands: [resolved, ...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 1, actionId: "reload" }], { state, policy: RULES_SPEND })] } : resolved;
  return applySharedGateResolution({ actor: intent.actor, state, actorId, command, resolution: { steps, kind: "reload", actorId } });
}
