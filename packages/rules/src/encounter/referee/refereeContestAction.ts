/**
 * **`refereeContestAction`** — the referee for the room's **four contest-drawing,
 * no-interactive-dice bespoke intents**: Search (`request_search`), Grapple-break
 * (`request_grapple_break`), Grapple-contest (`request_grapple_contest`), and Grapple-release
 * (`request_grapple_release`; a GM forces it through `gm_force`).
 *
 * **Why these four are their own entry point, not a `refereeSelfAction` branch.** Every one of
 * them is routed off `backend/src/encounterRoom.ts`'s `resolveIntentAfterReveal` BEFORE the
 * shared budget/once-per-turn-ledger/granted-activate/actor-status/mid-attack-lock gate ladder —
 * the same seam `refereeSelfAction`'s seven use — so each composes its OWN complete legality gate
 * independently. The reason they're a SEPARATE file from `refereeSelfAction.ts`: that file's
 * `RefereeSelfActionCtx` documents itself as taking no ctx beyond `{actorId}` because none of its
 * seven verbs draw dice. These four are the opposite — Search/Grapple-break/Grapple-contest each
 * draw a NON-interactive opposed check (`resolveContest`) over the room's real dice source before
 * deciding their consequence, so they get a sibling entry point with its OWN bounded ctx
 * (`RefereeContestActionCtx = {actorId, dice}`) rather than contradicting that file's documented
 * no-dice contract. Grapple-release draws no dice itself (its two tiers are budget/legality gates
 * + an unconditional clear) but lives here as the natural third leg of the Grapple trio
 * (break/contest/release), sharing this file's imports.
 *
 * **Roll-free apply.** Every draw happens once, during this function's OWN scratch pass
 * (`resolveContest({..., dice: ctx.dice})`), and the resulting `ContestStep` (both rolls + the
 * outcome) is folded into the single `apply_resolved` command each verb mints — the room's later
 * REAL apply of that same command never re-rolls, it just replays the already-decided step list
 * through the reducer. **None of the four can round-trip a `needsDecision`** — every call rejects,
 * no-ops (an idempotent verb re-applied, or a non-Grappled release), or resolves in one shot.
 *
 * **What each mints.** Search/Grapple-break/Grapple-contest each build one grounded step list
 * (the `ContestStep` + its own consequence steps) via their own pure step-builders, fold it into
 * one `apply_resolved` (+ a `spend_action` sibling in the SAME atomic batch, gated on the actor's
 * turn phase being `"acting"` — mirrors every other resolution's fold), and stamp the room's
 * {@link ResolutionBroadcastRider} on that single entry (`revealedIds: []` always — Search folds
 * its own `clearHiddenSteps` reveal INTO the same `apply_resolved` rather than a separate
 * reveal-sweep entry, so it never needs the room to union anything into its `revealed`
 * accumulator; `applyRefereePlanEntries` still threads the room's pre-dice `revealed` set through
 * to `broadcastResolution` regardless). Grapple-release mints a bare `apply_resolved` with no
 * `spend_action` fold (release is inherently free) and the same `revealedIds: []` rider shape.
 *
 * **What stays room-side, in front of this call** (same list `refereeSelfAction`'s own header
 * documents, restated for this entry point): the ownership gate, `resolutionAttribution`, the
 * pre-dice auto-reveal guard, the held-action lockout, every OTHER bespoke intent's dispatch, and
 * — for these four specifically — the room never runs the shared budget/ledger/status/mid-
 * attack-lock ladder at all before calling here, since each composes an equivalent, narrower gate
 * itself.
 */
import { applyResolvedStep, type CombatantId, type EncounterCommand, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import type { RequestGrappleBreak, RequestGrappleContest, RequestGrappleRelease, RequestSearch } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import type { DiceSource } from "../../dice";
import { checkBudget, checkTechRange, intentCost } from "../economy";
import { clearHiddenSteps } from "../hide";
import { checkSearchLoS } from "../search";
import { resolveContest } from "../contest";
import {
  GRAPPLE_CONTEST_ACTION_ID,
  GRAPPLE_DOMINANCE_STATUS,
  checkGrappleBreakLegality,
  checkGrappleContestLegality,
  checkGrappleReleaseLegality,
  grappleClearSteps,
  grappleImmobilizedSyncSteps,
  grapplePartner,
  grappleReleaseSteps,
  statusRemoveStep,
} from "../grapple";
import { createScratchExecutor } from "./scratchExecutor";
import { headlessAbout, rejected, type ResolutionBroadcastRider, type SpendPolicy } from "./refereeIntent";
import { checkActorStatusLegality } from "../statusLegality";
import type { RefereePlan } from "./types";
import { economyNow } from "../events/gameEvents";

/** `refereeContestAction`'s bounded call context — the command-log attribution plus the dice source its three contest-drawing verbs need; Grapple-release draws none but shares this ctx shape for uniformity across the file's one entry point. */
export type RefereeContestActionCtx = {
  actorId: string;
  dice: DiceSource;
};

/** The intent shapes `refereeContestAction` handles — the contest-drawing carve-out of the bespoke resolvers. */
export type ContestActionIntent = RequestSearch | RequestGrappleBreak | RequestGrappleContest | RequestGrappleRelease;

/**
 * Apply one resolution `command` to a fresh scratch pass, stamping the primary (and only)
 * entry with a {@link ResolutionBroadcastRider} carrying `resolution` — the shared tail all four
 * verbs below end on. Mirrors `refereeSelfAction.ts`'s own `applySelfResolution` (not imported
 * across files — both are 6-line private builders, kept local to their own file).
 */
function applyContestResolution(args: {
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
 * The referee for the four contest-drawing bespoke intents — see this file's header. Every gate
 * reject returns `{entries: [], rejection}`; an idempotent no-op (Grapple-release on a
 * non-Grappled actor) returns `{entries: [], finalState: state}` with neither, mirroring
 * `refereeSelfAction`'s own zero-step no-op shape. The gameplay door: {@link contestActionLegality},
 * then {@link resolveContestAction}.
 */
export function refereeContestAction(state: EncounterState, intent: ContestActionIntent, ctx: RefereeContestActionCtx): RefereePlan {
  return contestActionLegality(state, intent) ?? resolveContestAction({ state, intent, ctx, policy: { kind: "rules" } });
}

/**
 * **The legality half**, in the room's gate order: the Stunned/Shut-Down/Down-and-Out wall first
 * (not for the grapple contest — RAW p.69 frames it as a same-Size turn-start tiebreak, not an
 * action, so p.78's action ban never reaches it; Stunned auto-failing HULL checks is a separate,
 * unimplemented rule), then the budget, then each verb's own legality. A GM override never runs it.
 */
function contestActionLegality(state: EncounterState, intent: ContestActionIntent): RefereePlan | undefined {
  const actor = intent.actor;
  if (intent.type !== "request_grapple_contest") {
    // Release is a FREE action (RAW p.69), and p.78 bans "any actions – including free actions",
    // so it is gated too, unlike `end_attack`.
    const statusLegality = checkActorStatusLegality({ state, actor, actionId: null });
    if (!statusLegality.ok) return rejected(state, statusLegality.error, "illegal");
  }
  const budget = checkBudget(state, intentCost(intent));
  if (!budget.ok) return rejected(state, budget.error, "economy");
  if (intent.type === "request_search") {
    const range = checkTechRange({ state, attacker: actor, target: { kind: "unit", id: intent.target } });
    if (!range.ok) return rejected(state, range.error, "illegal");
    const los = checkSearchLoS(state, actor, intent.target);
    return los.ok ? undefined : rejected(state, los.error, "illegal");
  }
  const legal =
    intent.type === "request_grapple_break"
      ? checkGrappleBreakLegality(state, actor)
      : intent.type === "request_grapple_contest"
        ? checkGrappleContestLegality(state, actor)
        : checkGrappleReleaseLegality(state, actor);
  return legal.ok ? undefined : rejected(state, legal.error, "illegal");
}

/**
 * **The resolution half**: the contest, its outcome steps, and the action spend under `policy`
 * (the gameplay door's while a turn is acting; a GM override's only on the actor's own turn,
 * `decisions/0209`). It keeps only what the resolution needs to exist — both parties on the map, a
 * grapple partner to contest — and re-checks no rule.
 */
export function resolveContestAction(args: { state: EncounterState; intent: ContestActionIntent; ctx: RefereeContestActionCtx; policy: SpendPolicy }): RefereePlan {
  const { state, intent, ctx, policy } = args;
  const { actorId, dice } = ctx;

  // ── Search — a SYSTEMS-vs-AGILITY contest, reveal folded into the SAME apply_resolved. ──
  if (intent.type === "request_search") {
    const { actor, target } = intent;
    const searcher = state.combatants[actor];
    const defender = state.combatants[target];
    if (!searcher || !defender) return rejected(state, `search: ${actor} or ${target} is not on the map`, "illegal");
    const outcome = resolveContest({
      state,
      challenger: actor,
      defender: target,
      challengerBonus: searcher.base.systems ?? 0,
      defenderBonus: defender.base.agility ?? 0,
      challengerAxis: "systems",
      defenderAxis: "agility",
      dice,
    });
    // The searcher wins on a strict win OR a tie (compareContestRolls resolves a tie to
    // "challenger" — the RAW initiator-wins-ties rule), so this one check captures both.
    const reveal = outcome.winner === "challenger" ? clearHiddenSteps(defender) : [];
    const steps: ResolvedStep[] = [...outcome.steps, ...reveal];
    const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps, kind: "search" };
    const spend = economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 1 }], { state, policy });
    const command: EncounterCommand = spend.length > 0 ? { type: "batch", commands: [resolved, ...spend] } : resolved;
    return applyContestResolution({ actor: intent.actor, state, actorId, command, resolution: { steps, kind: "search", actorId } });
  }

  // ── Grapple-break — a HULL-vs-HULL contest that clears Grappled on a breaker win/tie. ──
  if (intent.type === "request_grapple_break") {
    const { actor } = intent;
    const partner = grapplePartner(state, actor);
    if (partner === undefined) return rejected(state, `grapple break: ${actor} is not grappled`, "illegal");
    const challenger = state.combatants[actor];
    const defender = state.combatants[partner];
    if (!challenger || !defender) return rejected(state, `grapple break: ${actor} or ${partner} is not on the map`, "illegal");
    const outcome = resolveContest({
      state,
      challenger: actor,
      defender: partner,
      challengerBonus: challenger.base.hull ?? 0,
      defenderBonus: defender.base.hull ?? 0,
      challengerAxis: "hull",
      defenderAxis: "hull",
      dice,
    });
    // The breaker wins on a strict win OR a tie (compareContestRolls resolves a tie to
    // "challenger" — the RAW initiator-wins-ties rule), so this one check captures both.
    const release = outcome.winner === "challenger" ? grappleClearSteps(state, actor, partner) : [];
    const steps: ResolvedStep[] = [...outcome.steps, ...release];
    const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps, kind: "grapple_break" };
    const spend = economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 1 }], { state, policy });
    const command: EncounterCommand = spend.length > 0 ? { type: "batch", commands: [resolved, ...spend] } : resolved;
    return applyContestResolution({ actor: intent.actor, state, actorId, command, resolution: { steps, kind: "grapple_break", actorId } });
  }

  // ── Grapple-contest — a RAW-free (0-point) HULL-vs-HULL turn-start tiebreak that flips ──
  // ── Grapple Dominance. ──
  if (intent.type === "request_grapple_contest") {
    const { actor } = intent;
    const partner = grapplePartner(state, actor);
    if (partner === undefined) return rejected(state, `grapple contest: ${actor} is not grappled`, "illegal");
    const challenger = state.combatants[actor];
    const defender = state.combatants[partner];
    if (!challenger || !defender) return rejected(state, `grapple contest: ${actor} or ${partner} is not on the map`, "illegal");
    const outcome = resolveContest({
      state,
      challenger: actor,
      defender: partner,
      challengerBonus: challenger.base.hull ?? 0,
      defenderBonus: defender.base.hull ?? 0,
      challengerAxis: "hull",
      defenderAxis: "hull",
      dice,
    });
    const winnerId = outcome.winnerId;
    const loserId = outcome.loserId;
    const dominanceSteps: ResolvedStep[] = [];
    for (const id of [actor, partner].sort()) {
      const marker = state.combatants[id]?.statuses.find((s) => s.name === GRAPPLE_DOMINANCE_STATUS);
      if (marker !== undefined) dominanceSteps.push(statusRemoveStep(id, marker));
    }
    dominanceSteps.push({
      op: "status_add",
      target: winnerId,
      status: GRAPPLE_DOMINANCE_STATUS,
      expiry: { kind: "until_removed" },
      partner: loserId,
    });
    // Project the dominance-marker steps onto a scratch state BEFORE deriving the Immobilized
    // sync — grappleImmobilizedSyncSteps reads dominance off the LIVE marker (grappleDominantOf),
    // so deriving it against the pre-contest state would miss the flip.
    let projected = state;
    for (const s of dominanceSteps) projected = applyResolvedStep(projected, s);
    const immobSteps = grappleImmobilizedSyncSteps(projected);
    const steps: ResolvedStep[] = [...outcome.steps, ...dominanceSteps, ...immobSteps];
    const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps, kind: "grapple_contest" };
    // Fold the once-per-turn ledger use (0 points — RAW-free) into the SAME atomic batch, so
    // undo reverses the contest + dominance flip + Immobilized sync + ledger together. This
    // stamp is what `checkGrappleContestLegality` READS to cap the contest at once per turn —
    // it stopped being merely documentary when the turn-virgin window went cost-keyed and
    // dropped its `actionUses` leg (`action-ordering-audit` D4): a 0-point action leaves the
    // spend counter untouched, so the ledger is the only thing that closes this door.
    const spend = economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 0, actionId: GRAPPLE_CONTEST_ACTION_ID }], { state, policy });
    const command: EncounterCommand = spend.length > 0 ? { type: "batch", commands: [resolved, ...spend] } : resolved;
    return applyContestResolution({ actor: intent.actor, state, actorId, command, resolution: { steps, kind: "grapple_contest", actorId } });
  }

  // ── Grapple-release — a free action that clears both parties' Grappled. ──
  const actor = intent.actor;
  const steps = grappleReleaseSteps(state, actor);
  if (steps.length === 0) return { entries: [], finalState: state }; // not Grappled.
  const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps, kind: "grapple_release" };
  return applyContestResolution({ actor: intent.actor, state, actorId, command: resolved, resolution: { steps, kind: "grapple_release", actorId } });
}
