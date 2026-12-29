/**
 * **`refereeIdentityAction`** — the referee for the room's **six PRE-LADDER pilot↔mech identity
 * intents**: Mount (`request_mount`), Jockey (`request_jockey`), Jockey menu
 * (`request_jockey_menu`), Shake Off (`request_shake_off`), Ride (`request_ride`), and
 * Ride-Dismount (`request_ride_dismount`).
 *
 * **Why these six are grouped separately from the other THREE identity verbs
 * (Dismount/Eject/Reload).** ALL nine pilot↔mech identity verbs are bespoke (never reach
 * `refereeIntent`'s generic path), but they split on WHERE they sit relative to the room's shared
 * budget/once-per-turn-ledger/granted-activate/actor-status/mid-attack-lock gate ladder:
 *
 *   - These SIX are routed off `backend/src/encounterRoom.ts`'s `resolveIntentAfterReveal`
 *     BEFORE that ladder even starts — the same seam every other self-gating referee entry point
 *     uses — so each composes its OWN complete legality gate (its own `checkBudget` plus a
 *     bespoke bridge-specific precondition) and never depends on anything room-side having run
 *     first, mirroring `refereeSelfAction`/`refereeContestAction`/`refereeDeployAction`.
 *   - The OTHER three (Dismount/Eject/Reload) are dispatched AFTER that ladder — the room runs
 *     the shared gates ONCE, in front of both the generic path and these three, SPECIFICALLY so
 *     `checkActorStatusLegality`'s `STUNNED_ACTION_EXCEPTIONS` (which pins `act_dismount`/
 *     `act_eject`) lets a Stunned/Shut-Down mech still dispatch them (RAW p.78). **The
 *     ownership/shared-gate seam stays room-side**: pulling that ladder into the referee, or
 *     having these three re-run it, breaks that. They get a SEPARATE sibling entry point,
 *     `refereeSharedGateAction` (`./refereeSharedGateAction.ts`), whose own header explains the
 *     contract difference in full — do not fold the nine into one file; the two groups answer to
 *     genuinely different preconditions and a reader must be able to tell which from the file
 *     alone.
 *
 * **Ctx shape.** One ctx across all six (`RefereeIdentityActionCtx = {actorId, dice}`), even
 * though only three actually draw dice: Jockey and Shake Off each draw a non-interactive
 * HULL/GRIT contest (`resolveContest({..., dice})`), and Jockey Menu's `shred`/`damage` choices
 * draw a heat/damage cascade (`resolveHeatCascade`/`resolveDamageCascade`) — Mount/Ride/
 * Ride-Dismount draw none at all (a willing ally or an own-mech climb-back needs no roll). Every
 * one of those draws goes through a {@link recordingDiceSource} this function builds over
 * `ctx.dice` at its own entry point, once, for the reason `decisions/0164` Decision 1 gives.
 *
 * **Roll-free apply.** Every draw happens once, during this function's OWN scratch pass, and the
 * resulting steps (a `ContestStep`, or a cascade's steps) are folded into the single
 * `apply_resolved` command each verb mints — the room's later REAL apply never re-rolls.
 *
 * **ONE of the six can round-trip a `needsDecision`: Jockey Menu — its Damage option always, and
 * its Shred option against a carrier with no heat track.** That was not true when this file was
 * written, and the change is a rules fix rather than a feature
 * (`projects/silent-equipment-autopick.md`). Damage runs 4 kinetic into the carrier through
 * `resolveDamageCascade`; a carrier that reaches 0 HP takes a structure point, and the Structure
 * Damage table's System Trauma row gives the "which mount or system is destroyed" pick to the
 * carrier's owner (Core p.80, *"of your choice"* — the only occurrence of that phrase in a
 * destruction context in the whole book). The cascade previously ran with no `interactive`, so
 * the engine silently auto-picked. It now halts, echoes the intent with `recordedDice`, and the
 * answered re-submit replays. The structure-loss interception window (Custom Paint Job) rides the
 * same seam and is offered first, by construction.
 *
 * **Shred halts on exactly one shape of carrier, and the bound is RAW, not an omission.** Shred
 * applies 2 heat through `resolveHeatCascade`. The Overheating/Stress table it normally lands on
 * has no *"of your choice"* row — a sweep of all 22,843 lines of `reference/lancer-core-book.txt`
 * finds the phrase in exactly one destruction context, `:4371`, which is the STRUCTURE Damage
 * table's System Trauma row — so heat itself owes no pick and a heat-track-ful carrier cannot halt
 * here. A carrier with **no heat track at all** (RAW p.281's Biological signature) instead takes
 * that heat as Energy damage (`heatAsEnergyDamage`) and re-enters the damage cascade, where a
 * structure point can land System Trauma. Phase 3 step 10 stopped `resolveHeatCascade` from
 * DROPPING `choices`/`interactive` across that hop; before it, this option was silently
 * auto-picking on the one carrier shape that could reach the row.
 *
 * The other five verbs still cannot halt, and neither can Jockey Menu's Distract option (it emits
 * a status, drawing nothing). None of the six reaches a legitimate zero-step no-op: each verb's
 * own legality gate already guarantees a resolvable attempt.
 *
 * **What each mints.** Mount folds `apply_resolved` + `stamp_activated` (+ `spend_action` +
 * `end_turn` on `acting`) + a trailing `remove_combatant` into ONE atomic batch.
 * Jockey/Ride/Ride-Dismount/Shake Off each fold one `apply_resolved` (+ `spend_action` gated on
 * `acting`). Jockey Menu is the one verb here that can chain a followup: if its cascade
 * (`shred`/`damage`) destroys the carrier, it chains `refereeIntent`'s exported
 * `spawnDestructionConsequences` against the SAME scratch pass. All six stamp
 * `ResolutionBroadcastRider{revealedIds: []}` — none runs its own post-resolve auto-reveal sweep
 * (the room's pre-dice reveal is the only reveal any of them ever sees).
 *
 * **What stays room-side, in front of this call**: the ownership gate, `resolutionAttribution`,
 * the pre-dice auto-reveal guard, the held-action lockout, every OTHER bespoke intent's dispatch
 * (including the three post-ladder verbs, dispatched separately), and — for these six
 * specifically — the shared budget/ledger/status/mid-attack-lock ladder, which the room never
 * runs before calling here since each composes an equivalent, narrower gate itself.
 */
import type { Cell, CombatantId, EncounterCommand, EncounterState, ResolvedStep } from "@lancer-vtt/domain";
import { applyResolved } from "@lancer-vtt/domain";
import type { RequestJockey, RequestJockeyMenu, RequestMount, RequestRide, RequestRideDismount, RequestShakeOff } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { recordingDiceSource, type DiceSource, type RecordingDiceSource } from "../../dice";
import { createEventLoop, type EventLoop } from "../events/loop";
import { checkBudget, intentCost } from "../economy";
import { checkMountLegality, mountSteps } from "../pilotBridge";
import {
  checkJockeyLegality,
  checkJockeyMenuLegality,
  checkRideDismountLegality,
  checkRideLegality,
  checkShakeOffLegality,
  distractSteps,
  jockeyAttachSteps,
  jockeyDetachSteps,
  jockeyedRiderOf,
  jockeyPartner,
  rideAttachSteps,
  rideDismountSteps,
} from "../jockey";
import { resolveContest } from "../contest";
import { resolveHeatCascade } from "../tables";
import { selfCheckContext } from "../selfCheck";
import type { DamageReport } from "../resolve";
import { dealDamagePacket } from "../resolve/damagePacket";
import { stepsLandDestroy } from "../resolutionSteps";
import { NeedsDecisionSignal, type LoadedOverlay } from "../effects";
import { interceptNonAttackDamage, type NonAttackReactionSpend } from "../nonAttackIntercept";
import { createScratchExecutor } from "./scratchExecutor";
import { fireDamageTakenInto, headlessAbout, isCrossActorAnsweredPrompt, rejected, spawnDestructionConsequences, type ResolutionBroadcastRider } from "./refereeIntent";
import { checkActorStatusLegality } from "../statusLegality";
import type { RefereePlan } from "./types";
import { observeTrackChanges } from "./trackObserver";
import { foreignHeatDestroy } from "../grunt";
import { economyNow, reactionSpendCommands, reactionUsesNow, RULES_SPEND } from "../events/gameEvents";

/**
 * `refereeIdentityAction`'s bounded call context — the command-log attribution plus the dice
 * source Jockey/Jockey-Menu/Shake-Off's own draws need; Mount/Ride/Ride-Dismount draw none but
 * share this ctx shape for the file's internal consistency. `overlay` is what Jockey Menu's
 * Damage option fires the carrier's `on:"damage"` clauses from (`fireDamageTakenInto`,
 * `decisions/0175`).
 *
 * **`dice` is the RAW authority source, not a recording wrapper.** The function builds its own
 * {@link recordingDiceSource} over it — see the note at the top of `refereeIdentityAction`'s body
 * for why the wrapper is built here and exactly once (`decisions/0164` Decision 1).
 */
export type RefereeIdentityActionCtx = {
  actorId: string;
  dice: DiceSource;
  overlay: LoadedOverlay;
};

/** The intent shapes `refereeIdentityAction` handles — the PRE-LADDER carve-out of the bespoke resolvers (see `refereeSharedGateAction.ts` for the three POST-ladder siblings). */
export type IdentityActionIntent = RequestMount | RequestJockey | RequestJockeyMenu | RequestShakeOff | RequestRide | RequestRideDismount;

/**
 * Apply one `command` to a fresh scratch pass, stamping the primary (and only non-followup)
 * entry with a {@link ResolutionBroadcastRider} carrying `resolution` — the shared tail every one
 * of the six verbs below ends on — then, when `damageFire` is given, fires `on:"damage"` for its
 * `damaged` ids ({@link fireDamageTakenInto}), then, when `chainDestructionOn` is given and its
 * steps land a kill, chains {@link spawnDestructionConsequences} against the SAME scratch pass
 * (Jockey Menu only, both; the other five omit them).
 */
function applyIdentityResolution(args: {
  /** The acting combatant, recorded as `about.actor` (`narration-ledger-retirement` 2.1). */
  actor: CombatantId;
  state: EncounterState;
  actorId: string;
  command: EncounterCommand;
  resolution: ResolutionBroadcastRider["resolution"];
  chainDestructionOn?: readonly ResolvedStep[];
  damageFire?: { dice: DiceSource; overlay: LoadedOverlay; loop: EventLoop; damaged: readonly DamageReport[] };
}): RefereePlan {
  const { actor, state, actorId, command, resolution, chainDestructionOn, damageFire } = args;
  const exec = createScratchExecutor(state);
  const rider: ResolutionBroadcastRider = { kind: "resolution", resolution: { ...resolution, about: resolution.about ?? headlessAbout(actor, resolution.kind) }, revealedIds: [] };
  unwrap(exec.apply(command, actorId, rider));
  if (damageFire !== undefined) fireDamageTakenInto(exec, { actorId, dice: damageFire.dice, overlay: damageFire.overlay, loop: damageFire.loop }, damageFire.damaged);
  if (chainDestructionOn !== undefined && stepsLandDestroy(chainDestructionOn)) {
    spawnDestructionConsequences(exec, actorId);
  }
  return exec.finish();
}

/**
 * The referee for the six PRE-LADDER pilot↔mech identity intents — see this file's header.
 * Every gate reject returns `{entries: [], rejection}`. **Jockey Menu's Damage option CAN return a
 * `needsDecision`** (the carrier's System Trauma pick, and the structure-loss interception window
 * ahead of it); the other five verbs, and Jockey Menu's other two options, cannot. None reaches a
 * legitimate zero-step no-op (each verb's own legality gate already guarantees a resolvable
 * attempt) — unlike the self-action/contest/deploy entry points, which do have idempotent no-op
 * shapes.
 */
/** {@link adjudicateIdentityAction} with the track observer's `track_damage`/`heat` fires after it (`trackObserver.ts`). */
export function refereeIdentityAction(state: EncounterState, intent: IdentityActionIntent, ctx: RefereeIdentityActionCtx): RefereePlan {
  // ── ONE recording source, built at the chain's entry point, for the whole walk ──
  // `decisions/0164` Decision 1: a halt-and-replay only reproduces if EVERY die drawn before the
  // halt point was recorded, so the wrapper's scope is the chain, not the halt site. Jockey Menu's
  // Damage cascade is the halt-capable leg today, and Shred's heat cascade is the next one
  // (Phase 3 step 10) — building the wrapper here rather than inside the branch means neither has
  // to construct one, which is what makes a second, nested wrapper structurally impossible on this
  // path (the R2 trap `refereeMove` had to be untangled from).
  //
  // Wrapping UNCONDITIONALLY, including for the five verbs that cannot halt, is free and
  // deliberate: `recordingDiceSource` over an empty `recorded` is a transparent pass-through
  // (`packages/rules/src/dice.ts` — the replay branch is false on every call), measured at 0
  // mismatches over 100,000 draws, so Jockey's and Shake Off's contests roll exactly what they
  // rolled before. Only `request_jockey_menu` carries a `recordedDice` prefix on the wire; every
  // other member of the union replays from `[]` because it has nothing to replay.
  //
  // The intent's loop runs over it, and every cascade and the track observer get that loop.
  const recordedDice = intent.type === "request_jockey_menu" ? (intent.recordedDice ?? []) : [];
  const dice = recordingDiceSource(recordedDice, ctx.dice);
  const loop = createEventLoop({ dice });
  return observeTrackChanges({ before: state, plan: adjudicateIdentityAction(state, intent, { ...ctx, dice, loop }), ctx: { ...ctx, loop } });
}

function adjudicateIdentityAction(state: EncounterState, intent: IdentityActionIntent, ctx: RefereeIdentityActionCtx & { dice: RecordingDiceSource; loop: EventLoop }): RefereePlan {
  const { actorId, dice, loop } = ctx;
  const acting = state.activation.turn.phase === "acting";

  // ── Mount (`act_mount`, RAW p.70) — the on-foot pilot's Full action: climb back into its own ──
  // ── adjacent Unpiloted mech. Budget + `checkMountLegality` (own mech, adjacent), then remove ──
  // ── `Unpiloted`, stamp the mech `activated` (the double-activation guard), and remove the ──
  // ── pilot combatant. ──
  if (intent.type === "request_mount") {
    // Stunned/Shut-Down/Down-and-Out wall — ring FIRST, keyed on `intent.actor`, the DISPATCHING
    // pilot (never `intent.mechId`, the mech being climbed into). RAW p.78 explicitly protects the
    // pilot of a Stunned mech ("Pilots can still MOUNT... and can take actions normally"), so
    // gating the dispatching actor lets a healthy pilot mount a Stunned mech by construction,
    // while a Down-and-Out pilot (RAW p.77: unconscious and Stunned) is correctly blocked.
    const statusLegality = checkActorStatusLegality({ state, actor: intent.actor, actionId: null });
    if (!statusLegality.ok) return rejected(state, statusLegality.error, "illegal");
    const cost = intentCost(intent);
    const budget = checkBudget(state, cost);
    if (!budget.ok) return rejected(state, budget.error, "economy");
    const legality = checkMountLegality(state, intent.actor, intent.mechId);
    if (!legality.ok) return rejected(state, legality.error, "illegal");
    const steps = mountSteps(state, intent.mechId);
    const commands: EncounterCommand[] = [
      { type: "apply_resolved", actorId, steps, kind: "mount" },
      { type: "stamp_activated", actorId, combatantId: intent.mechId },
    ];
    if (acting) commands.push(...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 2, actionId: "act_mount" }], { state, policy: RULES_SPEND }), { type: "end_turn", actorId, combatantId: intent.actor });
    commands.push({ type: "remove_combatant", actorId, combatantId: intent.actor });
    const command: EncounterCommand = { type: "batch", commands };
    return applyIdentityResolution({ actor: intent.actor, state, actorId, command, resolution: { steps, kind: "mount", actorId } });
  }

  // ── Jockey (RAW p.75) — the on-foot pilot's contested-GRIT attach attempt: budget + ──
  // ── `checkJockeyLegality`, then a GRIT-vs-HULL contest ──
  // ── (rider wins ties). A win/tie attaches the paired markers + moves the rider onto the ──
  // ── mech's cell; a loss still records the drawn contest. ──
  if (intent.type === "request_jockey") {
    const { actor, target } = intent;
    // Stunned/Shut-Down/Down-and-Out wall — ring FIRST,
    // keyed on `actor` (the dispatching on-foot rider), never `target` (the mech it's climbing onto).
    const statusLegality = checkActorStatusLegality({ state, actor, actionId: null });
    if (!statusLegality.ok) return rejected(state, statusLegality.error, "illegal");
    const cost = intentCost(intent);
    const budget = checkBudget(state, cost);
    if (!budget.ok) return rejected(state, budget.error, "economy");
    const legal = checkJockeyLegality(state, actor, target);
    if (!legal.ok) return rejected(state, legal.error, "illegal");
    const rider = state.combatants[actor]!;
    const mech = state.combatants[target]!;
    const outcome = resolveContest({
      state,
      challenger: actor,
      defender: target,
      challengerBonus: rider.base.hull ?? 0,
      defenderBonus: mech.base.hull ?? 0,
      challengerAxis: "grit",
      defenderAxis: "hull",
      dice,
    });
    const attach = outcome.winner === "challenger" ? jockeyAttachSteps(state, actor, target) : [];
    const steps: ResolvedStep[] = [...outcome.steps, ...attach];
    const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps, kind: "jockey" };
    const command: EncounterCommand = acting ? { type: "batch", commands: [resolved, ...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 2, actionId: "act_jockey" }], { state, policy: RULES_SPEND })] } : resolved;
    return applyIdentityResolution({ actor: intent.actor, state, actorId, command, resolution: { steps, kind: "jockey", actorId } });
  }

  // ── Jockey menu (RAW p.75) — a jockeying rider's ──
  // ── repeatable Full action: budget + `checkJockeyMenuLegality`, then branch on `choice` ──
  // ── (Distract/Shred/Damage). Chains destruction consequences if the cascade destroys the ──
  // ── carrier — the ONE verb in this file that can. ──
  if (intent.type === "request_jockey_menu") {
    const { actor, choice } = intent;
    // Stunned/Shut-Down/Down-and-Out wall — ring FIRST,
    // keyed on `actor` (the dispatching jockeying rider).
    const statusLegality = checkActorStatusLegality({ state, actor, actionId: null });
    if (!statusLegality.ok) return rejected(state, statusLegality.error, "illegal");
    const cost = intentCost(intent);
    const budget = checkBudget(state, cost);
    if (!budget.ok) return rejected(state, budget.error, "economy");
    const legal = checkJockeyMenuLegality(state, actor);
    if (!legal.ok) return rejected(state, legal.error, "illegal");
    const mechId = jockeyPartner(state, actor)!;
    const mech = state.combatants[mechId]!;
    let steps: ResolvedStep[];
    let damageFinal = 0;
    let damagedId = mechId;
    let reactionSpentBy: NonAttackReactionSpend[] | undefined;
    try {
      switch (choice) {
        case "distract":
          steps = distractSteps(state, mechId);
          break;
        case "shred": {
          // Threaded for the same reason and on the same terms as Damage below — `interactive: true`
          // unconditionally, one production caller, no command tier behind it. **The pick this can
          // raise is never a heat/stress one**: the Overheating/Stress table has no *"of your
          // choice"* row (`lancer-core-book.txt:4371` is the book's only occurrence in a
          // destruction context and it is on the STRUCTURE table). Shred reaches a pick only when
          // the carrier has no heat track at all — RAW p.281's Biological signature — because
          // `resolveHeatCascade` then re-routes the 2 heat into `heatAsEnergyDamage` and back into
          // the damage cascade, which can mark a structure point and land System Trauma. A
          // heat-track-ful carrier stops at the stress table and cannot halt here at all.
          const cascade = resolveHeatCascade({
            target: mech,
            source: actor,
            amount: 2,
            dice,
            choices: intent.choices,
            interactive: true,
            turnOrdinal: state.activation.turnOrdinal,
            selfCheck: selfCheckContext(state, ctx.overlay, { loop }),
          });
          // A Weak Grunt the rider shreds is destroyed (`grunt.ts`).
          const destroy = foreignHeatDestroy({ target: mech, amount: 2, from: actor, steps: cascade.steps });
          steps = destroy ? [...cascade.steps, destroy] : cascade.steps;
          break;
        }
        case "damage": {
          // Intercede (`nonAttackIntercept.ts`): the carrier's Bondmate may take the 4 kinetic
          // instead, measured from the rider, and mitigates it with its own defenses.
          const intercept = interceptNonAttackDamage({ state, target: mech, source: { combatant: actor }, emitter: "jockey", amount: 4, dtype: "kinetic", choices: intent.choices, interactive: true, dice, overlay: ctx.overlay });
          if (intercept) reactionSpentBy = reactionUsesNow([intercept.spend]);
          const taker = intercept ? state.combatants[intercept.protectorId]! : mech;
          damagedId = taker.id;
          // The jockeying rider is the source of the 4 kinetic, so an attacker-relative Resistance
          // grant on the carrier folds against the rider (`effects/nonAttackResistance.ts`).
          // `interactive: true` unconditionally, exactly as `refereeGmDamage` does and for the same
          // reason: this referee has ONE production caller (`encounterRoomCore`'s
          // `resolveIdentityActionIntent`), reached only from a wire intent that carries a
          // `choices` answer channel. There is no command tier behind it to keep on the
          // deterministic first-valid leg — unlike `move_token`, whose raw-command path
          // `refereeCommand` deliberately leaves non-interactive.
          const before = intercept?.steps ?? [];
          const landed = dealDamagePacket({
            packet: { kind: "damage_packet", source: actor, target: taker.id, instances: [{ dtype: "kinetic", amount: 4 }], fromAttack: false, ap: false },
            state: before.length > 0 ? applyResolved(state, before) : state,
            dice,
            overlay: ctx.overlay,
            choices: intent.choices,
            interactive: true,
            selfCheck: selfCheckContext(state, ctx.overlay, { loop }),
            loop,
          });
          // A damage-Immune carrier (RAW p.68) takes nothing: its flagged witness is the whole
          // resolution, and the hit is still reported with `final: 0` (Personal Shield disperses).
          steps = [...before, ...landed.steps];
          damageFinal = landed.report.final;
          break;
        }
      }
    } catch (sig) {
      if (sig instanceof NeedsDecisionSignal) {
        // Replay-then-fresh (`decisions/0094` mode 2): echo the intent carrying every die drawn so
        // far, apply NOTHING, and let the room card the prompt. The answered re-submit replays this
        // exact roll and continues from the pick.
        //
        // **`who` is the CARRIER MECH, never the jockeying rider that dispatched the intent.** It
        // is the carrier's own mount or system being torn off, so RAW gives the pick to the
        // carrier's owner (Core p.80, *"of your choice"*; p.79's *"its player (or the GM)"* names
        // the answerer). `resolveStructureDamage` and the structure-loss interception window both
        // throw with `who` already set to the carrier, so the `?? mech.id` fallback is
        // belt-and-braces — but the fallback is deliberately the MECH and not `actor`, because a
        // Jockey Menu is the one verb in this file where the dispatching combatant and the
        // combatant taking the consequence are different people's.
        return {
          entries: [],
          needsDecision: {
            who: sig.who ?? mech.id,
            promptId: sig.promptId,
            prompt: sig.prompt,
            options: sig.options,
            answerKind: sig.answerKind,
            ...(sig.title !== undefined ? { title: sig.title } : {}),
            intent: { ...intent, recordedDice: dice.log() },
          },
          finalState: state,
        };
      }
      throw sig;
    }
    const kind = `jockey_${choice}`;
    const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps, kind };
    const siblings: EncounterCommand[] = [...(acting ? economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 2, actionId: "act_jockey_menu" }], { state, policy: RULES_SPEND }) : []), ...reactionSpendCommands(actorId, reactionSpentBy)];
    const command: EncounterCommand = siblings.length > 0 ? { type: "batch", commands: [resolved, ...siblings] } : resolved;
    // Only the Damage option deals damage: Distract deals none, and Shred's 2 heat is not damage
    // (its Biological heat→energy re-route is `heatAsEnergyDamage`, audited-and-excluded on
    // `resolveDamageTrigger`'s site audit).
    const damageFire = choice === "damage" ? { dice, overlay: ctx.overlay, loop, damaged: [{ id: damagedId, final: damageFinal, dtype: "kinetic" as const }] } : undefined;
    // The answered cross-actor prompt ids ride the broadcast so a stale card comes down (`refereeGmDamage`'s identical rider).
    const answeredPrompts = Object.keys(intent.choices ?? {}).filter(isCrossActorAnsweredPrompt);
    return applyIdentityResolution({ actor: intent.actor, state, actorId, command, resolution: { steps, kind, actorId, ...(answeredPrompts.length > 0 ? { promptIds: answeredPrompts } : {}) }, chainDestructionOn: steps, damageFire });
  }

  // ── Shake Off (RAW p.75) — the Jockeyed carrier's own ──
  // ── contested-HULL Full action to throw off its rider: budget + `checkShakeOffLegality`, ──
  // ── then a HULL-vs-GRIT contest (carrier is the challenger this time, carrier wins ties). ──
  if (intent.type === "request_shake_off") {
    const { actor } = intent;
    // Stunned/Shut-Down/Down-and-Out wall — ring FIRST,
    // keyed on `actor`, the dispatching MECH (Shake Off is the one verb in this file where the
    // dispatching combatant is the carrier, not a pilot — unlike Mount/Jockey/Ride's dispatch).
    const statusLegality = checkActorStatusLegality({ state, actor, actionId: null });
    if (!statusLegality.ok) return rejected(state, statusLegality.error, "illegal");
    const cost = intentCost(intent);
    const budget = checkBudget(state, cost);
    if (!budget.ok) return rejected(state, budget.error, "economy");
    const legal = checkShakeOffLegality(state, actor);
    if (!legal.ok) return rejected(state, legal.error, "illegal");
    const riderId = jockeyedRiderOf(state, actor)!;
    const mech = state.combatants[actor]!;
    const rider = state.combatants[riderId]!;
    const outcome = resolveContest({
      state,
      challenger: actor,
      defender: riderId,
      challengerBonus: mech.base.hull ?? 0,
      defenderBonus: rider.base.hull ?? 0,
      challengerAxis: "hull",
      defenderAxis: "grit",
      dice,
    });
    const detach = outcome.winner === "challenger" ? jockeyDetachSteps(state, riderId, actor) : [];
    const steps: ResolvedStep[] = [...outcome.steps, ...detach];
    const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps, kind: "jockey_shake_off" };
    const command: EncounterCommand = acting ? { type: "batch", commands: [resolved, ...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 2, actionId: "act_shake_off" }], { state, policy: RULES_SPEND })] } : resolved;
    return applyIdentityResolution({ actor: intent.actor, state, actorId, command, resolution: { steps, kind: "jockey_shake_off", actorId } });
  }

  // ── Ride (`act_ride`, RAW p.70) — the ──
  // ── consent-based allied MOUNT: budget + `checkRideLegality`, then attach unconditionally ──
  // ── (no dice — a willing ally always attaches). ──
  if (intent.type === "request_ride") {
    const { actor, target } = intent;
    // Stunned/Shut-Down/Down-and-Out wall — ring FIRST,
    // keyed on `actor` (the dispatching rider), never `target` (the willing ally being mounted).
    const statusLegality = checkActorStatusLegality({ state, actor, actionId: null });
    if (!statusLegality.ok) return rejected(state, statusLegality.error, "illegal");
    const cost = intentCost(intent);
    const budget = checkBudget(state, cost);
    if (!budget.ok) return rejected(state, budget.error, "economy");
    const legal = checkRideLegality(state, actor, target);
    if (!legal.ok) return rejected(state, legal.error, "illegal");
    const steps = rideAttachSteps(state, actor, target);
    const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps, kind: "ride" };
    const command: EncounterCommand = acting ? { type: "batch", commands: [resolved, ...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 2, actionId: "act_ride" }], { state, policy: RULES_SPEND })] } : resolved;
    return applyIdentityResolution({ actor: intent.actor, state, actorId, command, resolution: { steps, kind: "ride", actorId } });
  }

  // ── Ride-Dismount (`act_ride_dismount`, RAW p.70) — the riding ──
  // ── rider's own explicit allied-DISMOUNT: budget + `checkRideDismountLegality`, then clear ──
  // ── the pair and land the rider on the player-chosen adjacent free cell. ──
  const { actor } = intent;
  const at = intent.at as Cell;
  // Stunned/Shut-Down/Down-and-Out wall — ring FIRST,
  // keyed on `actor` (the dispatching riding rider, dismounting its own carrier).
  const statusLegality = checkActorStatusLegality({ state, actor, actionId: null });
  if (!statusLegality.ok) return rejected(state, statusLegality.error, "illegal");
  const cost = intentCost(intent);
  const budget = checkBudget(state, cost);
  if (!budget.ok) return rejected(state, budget.error, "economy");
  const legal = checkRideDismountLegality(state, actor, at);
  if (!legal.ok) return rejected(state, legal.error, "illegal");
  const steps = rideDismountSteps(state, actor, at);
  const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps, kind: "ride_dismount" };
  const command: EncounterCommand = acting ? { type: "batch", commands: [resolved, ...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 2, actionId: "act_ride_dismount" }], { state, policy: RULES_SPEND })] } : resolved;
  return applyIdentityResolution({ actor: intent.actor, state, actorId, command, resolution: { steps, kind: "ride_dismount", actorId } });
}
