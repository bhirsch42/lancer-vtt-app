/**
 * **`refereeGmDamage`** — the referee for `request_gm_damage`, the GM's out-of-band damage
 * adjudication. One intent, one damage instance, through the **real** damage path.
 *
 * **Why this exists.** A GM who has adjudicated damage at the table (a fall, an unmodelled hazard,
 * a ruling) previously had only `set_hp`, which skips every rule that makes damage mean something:
 * armor, AP, Resistance, the Overshield drain, the Burn mark, the Heat→Overheating cascade, the
 * Structure cascade, and destruction. The load-bearing consequence is the last one:
 * {@link "../tables".resolveDamageCascade} never leaves a structure-tracked combatant resting at
 * 0 HP — it destroys it, or resets HP to full inside the same fold — so routing GM adjudication
 * through damage makes the 0-HP state **unreachable** rather than a state the engine must learn to
 * interpret. (That was the alternative, and it was built, validated and reverted on the
 * developer's ruling; `projects/gm-adjudicated-damage.md` carries the history.)
 *
 * **The entry point is the damage packet** (`resolve/damagePacket.ts`), the one pipeline every
 * damage site lands through: Exposed, Armor, Resistance, Immunity, then `routeFinalDamage`'s type
 * router, which owns the Overshield drain, the Burn mark and the Heat→Overheating cascade. Since a
 * *selected damage type* is this feature's entire point, entering below that router (straight at
 * `resolveDamageCascade`) would make three of the five offered types silently wrong. **Do not
 * "simplify" this to `resolveDamageCascade`.**
 *
 * **There is no attacker, and every difference from its sibling entry points follows from that.**
 * The GM is the source, so the intent names only a `target`; there is no actor whose budget could
 * be spent, whose turn could gate it, or whose ownership could be checked. Hence: no economy
 * sibling (nothing is spent — this is fiat, not an action), no `checkBudget`, no status legality,
 * PRE-ladder routing, and a **GM-only** wall enforced room-side in `canResolveIntent`
 * (`packages/domain/src/permissions.ts`) rather than here — the gate-on-source doctrine puts the
 * permission wall in front of the referee, never inside it.
 *
 * **Interactive by contract.** A Structure check can raise a System Trauma row whose "which mount
 * or system" choice belongs to the target's owner, and this entry point threads
 * `interactive: true` so that prompt genuinely round-trips
 * ({@link "../resolve/types".NeedsDecision} → the room's `sendDecisionPrompt`) instead of being
 * auto-picked. **This was the FIRST bespoke entry point to wire the round-trip**, and it is no
 * longer the only one: `refereeIdentityAction` threads the identical pair into Jockey Menu's
 * Damage option (`silent-equipment-autopick` Phase 3), so the carrier's owner picks there too.
 * The remaining two siblings (`refereeSelfAction`/`refereeContestAction`) reach no damage cascade
 * at all, and `refereeDeployAction`'s Detonate Mine still passes no `interactive` and therefore
 * still auto-picks — a live instance of the defect that tracker names, kept honest here rather
 * than tidied into a blanket claim about siblings.
 *
 * **The same `choices`/`interactive` pair is what makes the structure-loss interception window
 * reachable here** (`projects/track-damage-event-family.md` Phase 2 step 7). A GM's adjudicated hit
 * that drops a mech to 0 HP offers Custom Paint Job before the System Trauma pick, exactly as a
 * weapon hit does — ruled deliberately, because a mech that ignores structure damage from a weapon
 * but not from the GM's hit is table-visible inconsistency. **Both parameters are optional the
 * whole way down to `resolveDamageCascade`, so dropping either one compiles and merely stops
 * offering the window, silently.** That is why the wiring is pinned at the room boundary by
 * `backend/src/gmDamageInterceptRoundtrip.integration.test.ts` rather than left to the type checker.
 *
 * **Dice are recorded, because a prompt means the whole resolution re-runs.** The
 * `needs_decision` contract is replay-then-fresh: the halted plan echoes the intent carrying
 * `recordedDice`, and the client re-submits with the answer recorded in `choices`. The replay
 * must reproduce the same rolls, so every draw goes through {@link recordingDiceSource} exactly as
 * `refereeIntent`'s generic path does.
 */
import { GM_ACTOR, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import type { RequestGmDamage } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { recordingDiceSource, type DiceSource, type RecordingDiceSource } from "../../dice";
import { createEventLoop, type EventLoop } from "../events/loop";
import { NeedsDecisionSignal, type LoadedOverlay } from "../effects";
import { applyDamagePacket, type DamagePacketResult } from "../resolve/damagePacket";
import { selfCheckContext } from "../selfCheck";
import { createScratchExecutor } from "./scratchExecutor";
import { chainDestroyAndMoveFollowups, fireDamageTakenInto, headlessAbout, isCrossActorAnsweredPrompt, rejected, type ResolutionBroadcastRider } from "./refereeIntent";
import type { RefereePlan } from "./types";
import { observeTrackChanges } from "./trackObserver";

/** The intents this entry point owns — a union of one, kept as a named type so the room's routing table can constrain against it exactly like its four siblings. */
export type GmDamageIntent = RequestGmDamage;

/** `refereeGmDamage`'s bounded call context — the log attribution, the dice the cascade's tables roll, and the overlay the target's `on:"damage"` notification fire gathers from (`fireDamageTakenInto`, `decisions/0175`). No `compendium`. */
export type RefereeGmDamageCtx = {
  actorId: string;
  dice: DiceSource;
  overlay: LoadedOverlay;
};

/** The largest adjudication accepted in one intent. A guard against a typo'd `--amount 100000` becoming an unreviewable wall of structure rows, not a rules limit. */
export const GM_DAMAGE_MAX = 1000;

/**
 * Validate the intent against the state. Returns a message on the first failure, or `null`.
 * Deliberately NOT a legality gate in the RAW sense — there is no actor to be illegal — just the
 * shape checks the reducer downstream cannot make for us.
 */
function gate(state: EncounterState, intent: RequestGmDamage): string | null {
  const target = state.combatants[intent.target];
  if (target === undefined) return `gm damage: no such combatant ${intent.target}`;
  if (!Number.isInteger(intent.amount)) return `gm damage: amount must be a whole number (got ${intent.amount})`;
  if (intent.amount < 0) return `gm damage: amount must not be negative (got ${intent.amount})`;
  if (intent.amount > GM_DAMAGE_MAX) return `gm damage: amount ${intent.amount} exceeds the ${GM_DAMAGE_MAX} cap`;
  return null;
}

/** The halted plan: nothing applies, and the intent is echoed with every die drawn so far. */
function gmDamageHalt(args: { state: EncounterState; intent: RequestGmDamage; sig: NeedsDecisionSignal; who: string; recordedDice: number[] }): RefereePlan {
  const { state, intent, sig, who, recordedDice } = args;
  return {
    entries: [],
    needsDecision: { who, promptId: sig.promptId, prompt: sig.prompt, options: sig.options, answerKind: sig.answerKind, intent: { ...intent, recordedDice } },
    finalState: state,
  };
}

/** {@link adjudicateGmDamage} with the track observer's `track_damage`/`heat` fires after it (`trackObserver.ts`). */
export function refereeGmDamage(state: EncounterState, intent: RequestGmDamage, ctx: RefereeGmDamageCtx): RefereePlan {
  const dice = recordingDiceSource(intent.recordedDice ?? [], ctx.dice);
  const loop = createEventLoop({ dice });
  return observeTrackChanges({ before: state, plan: adjudicateGmDamage(state, intent, { ...ctx, dice, loop }), ctx: { ...ctx, loop } });
}

function adjudicateGmDamage(state: EncounterState, intent: RequestGmDamage, ctx: RefereeGmDamageCtx & { dice: RecordingDiceSource; loop: EventLoop }): RefereePlan {
  const { actorId, dice, loop } = ctx;
  const gateError = gate(state, intent);
  if (gateError !== null) return rejected(state, gateError, "illegal");

  const target = state.combatants[intent.target]!; // `gate` proved it exists.

  // One damage packet (`resolve/damagePacket.ts`), in RAW's CALCULATING DAMAGE order: Exposed,
  // Armor (`ap` is a flag, never a type; burn and heat skip Armor on their own), Resistance,
  // Immunity, then Overshield and HP or the heat track. The intent names no source character, so
  // Resistance folds in no-attacker mode: an unconditional grant (Argonaut Shield, Stampede
  // Defense) halves the hit, an attacker-relative one (Point-Defense Shield) cannot
  // (`effects/nonAttackResistance.ts`). A damage-Immune target (RAW p.68) gets a flagged witness
  // and a warning instead of the routed damage, and the hit still fires `on:"damage"` with
  // `final: 0`, so Personal Shield disperses. Heat is not damage (the fire below skips it), so
  // Immunity to damage leaves a heat adjudication alone.
  let landed: DamagePacketResult;
  try {
    landed = applyDamagePacket({
      packet: { kind: "damage_packet", source: null, target: target.id, instances: [{ dtype: intent.damageType, amount: intent.amount }], fromAttack: false, ap: intent.ap === true },
      state,
      dice,
      ...(ctx.overlay !== undefined ? { overlay: ctx.overlay } : {}),
      ...(intent.choices !== undefined ? { choices: intent.choices } : {}),
      interactive: true,
      selfCheck: selfCheckContext(state, ctx.overlay, { loop }),
      // The adjudication's witness names the GM, since no weapon fired (`narration-ledger-retirement` 4.1).
      witness: { source: { kind: "effect", name: "GM" } },
    });
  } catch (sig) {
    // Replay-then-fresh: echo the intent with the dice drawn so far so the answered re-submit
    // reproduces this exact roll before continuing. `who` defaults to the TARGET — it is the
    // target's own mount/system being destroyed, so its owner chooses.
    if (sig instanceof NeedsDecisionSignal) return gmDamageHalt({ state, intent, sig, who: sig.who ?? target.id, recordedDice: dice.log() });
    throw sig;
  }
  const immune = landed.instances[0]!.witness.immune === true;
  const final = landed.report.final;

  // Zero mitigated damage is a legitimate no-op, not a rejection: "8 kinetic into Armor 4 that
  // already had an 8-point Overshield" is a real adjudication whose honest outcome is nothing.
  // An empty plan applies and broadcasts nothing, exactly as a gated-out activation does.
  if (landed.instances[0]!.landing.length === 0 && !immune) return { entries: [], finalState: state };
  const routed = { steps: landed.steps, warnings: landed.warnings };

  const exec = createScratchExecutor(state);
  const command: EncounterCommand = { type: "apply_resolved", actorId, steps: routed.steps, kind: "gm_damage" };
  // The resolution rider is what makes the room broadcast this as a RESOLUTION (a COMMS
  // resolution card the table can read) rather than a bare state change — the same mechanism every
  // other referee entry point stamps on its primary entry. `revealedIds: []` always: this path
  // runs no post-resolve auto-reveal sweep of its own.
  // The answered cross-actor prompt id rides the broadcast so a STALE modal on the other recipient
  // auto-dismisses — a `who`-routed prompt reaches the decider's slot AND every GM slot, so exactly
  // one of the two answers it and the other is left holding a dead window. `refereeIntent` stamps
  // this on its own primary rider; this entry point raises the same two prompt shapes (System
  // Trauma, and the structure-loss interception) through the same cascade, so it stamps it too,
  // through the same shared predicate rather than a second copy of the union.
  // A LIST since `area-attack-reaction-offers` D4 — `refereeIntent`'s twin carries every answered
  // key for the same reason (an area fan-out answers one per caught target). This path is
  // single-target, so it is normally 0 or 1, but the cascade can raise BOTH the structure-loss
  // interception and System Trauma across successive round trips, and the committing intent then
  // carries both answers.
  const answeredPrompts = Object.keys(intent.choices ?? {}).filter(isCrossActorAnsweredPrompt);
  const rider: ResolutionBroadcastRider = {
    kind: "resolution",
    resolution: {
      steps: routed.steps,
      kind: "gm_damage",
      actorId,
      // No combatant acted: the GM sentinel (`narration-ledger-retirement` 2.1).
      about: { ...headlessAbout(GM_ACTOR, "gm_damage"), targets: [intent.target] },
      ...(answeredPrompts.length > 0 ? { promptIds: answeredPrompts } : {}),
      ...(routed.warnings.length > 0 ? { warnings: routed.warnings } : {}),
    },
    revealedIds: [],
  };
  unwrap(exec.apply(command, actorId, rider));

  // The target's `on:"damage"` clauses fire before destruction consequences, like every other
  // notification site (`fireDamageTakenInto`'s own ordering rule). Heat is not damage (RAW
  // "HEAT", and `routeFinalDamage`'s type router), so a heat adjudication fires nothing; a
  // Biological target's heat→energy re-route is `heatAsEnergyDamage`, audited-and-excluded on
  // `resolveDamageTrigger`'s site audit. An adjudication armor reduces to 0 takes the empty-plan
  // return above and fires nothing — unlike the hazard emitters, which report every hit
  // (`Resolved.damaged`'s doc).
  // Interactive, with the intent's answers: a forced attack the fire queues (Aggression) can halt
  // on its target's Brace, and this intent's recorded-dice round trip re-runs the whole thing.
  if (intent.damageType !== "heat") {
    try {
      fireDamageTakenInto(exec, { actorId, dice, overlay: ctx.overlay, interactive: true, loop, ...(intent.choices ? { choices: intent.choices } : {}) }, [{ id: target.id, final, dtype: intent.damageType }]);
    } catch (sig) {
      if (sig instanceof NeedsDecisionSignal) return gmDamageHalt({ state, intent, sig, who: sig.who ?? target.id, recordedDice: dice.log() });
      throw sig;
    }
  }

  // The whole point: destruction is a CONSEQUENCE of real damage, chained through the same shared
  // primitive every damage-dealt kill uses — pilot ejection, then unplace + wreck. That helper's own
  // `stepsLandDestroy` gate is what keeps a burn mark or a heat tick from chaining anything.
  chainDestroyAndMoveFollowups(exec, actorId, routed.steps);
  return exec.finish();
}
