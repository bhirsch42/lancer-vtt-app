/**
 * **`refereeDeployAction`** — the referee for the room's **five drone/mine bespoke intents**:
 * Deploy Drone
 * (`request_deploy_drone`), Deploy Mine (`request_deploy_mine`), Detect Mine
 * (`request_detect_mine`), Disarm Mine (`request_disarm_mine`), and Detonate Mine
 * (`request_detonate_mine`).
 *
 * **Why these five are their own entry point, not a `refereeSelfAction`/`refereeContestAction`
 * branch.** All five are routed off `backend/src/encounterRoom.ts`'s `resolveIntentAfterReveal`
 * BEFORE the shared budget/once-per-turn-ledger/granted-activate/actor-status/mid-attack-lock
 * gate ladder — the same seam its siblings use — so each composes its OWN complete legality gate
 * independently. They don't fit either existing sibling's documented ctx contract: three of the
 * five (Detect/Disarm/Detonate Mine) draw a NON-interactive check roll over `ctx.dice` (like
 * `refereeContestAction`'s verbs), but Deploy Drone/Deploy Mine draw no dice at all and instead
 * MINT a fresh `Combatant` as a step of their atomic batch. This file takes ONE ctx shape
 * (`RefereeDeployActionCtx = {actorId, dice, overlay, compendium?}`) uniform across all five, grouping
 * them by their shared subject (drone/mine deployables) rather than by ctx need.
 *
 * **The compendium wrinkle — this file is the ONE referee entry point that reads the compendium.**
 * Deploy Mine's `intent.gearId` branch resolves a MINE-tagged pilot-gear item's data
 * (`spawnMineFromGear`/`gearDeployableMineProfile`) directly off it. Every other referee entry
 * point holds to "the resolution/hook/spawn path reads a combatant's frozen `base`, never the
 * compendium," which is why `compendium` rides only THIS file's own bounded ctx rather than the
 * shared `RefereeCtx` — and is **optional**, so a compendium-less caller still resolves every
 * non-`gearId` deploy/detect/disarm/detonate path.
 *
 * **Minting a combatant composes cleanly through the scratch executor.** `add_combatant` is an
 * ordinary `EncounterCommand` leaf, folded into the SAME atomic batch as the Quick-action spend;
 * `createScratchExecutor`'s `.apply()` drives it through the real reducer on the scratch copy, no
 * different from any other leaf/batch this module applies. Ownership derives as
 * `controllerSlotId ?? null` off the DEPLOYING combatant, snapshot AT DEPLOY TIME.
 *
 * **That snapshot is deliberate, not a missed cascade.** `controllerSlotId` is reassignable at
 * runtime (`set_controller`), but a deployed drone/mine does NOT track its deployer's controller
 * afterward — reassigning the deployer leaves the already-deployed thing's own `controllerSlotId`
 * exactly where it was minted. A GM who wants the drone moved too issues a second
 * `set_controller`, targeting the drone directly. This file has no dedicated unit test — it's
 * exercised through the room — and the pin lives in `backend/src/encounterRoom.test.ts`. The
 * sibling authored-DSL path (`effects/interpret.ts`'s `deploy_mine` atom) and the eject/dismount
 * pilot-bridge site (`pilotBridge.ts`) carry their own pins in `interpret.deployMine.test.ts` and
 * `encounterRoom.test.ts` respectively.
 *
 * **Chaining destruction consequences reuses `refereeIntent`'s
 * `spawnDestructionConsequences(exec, actorId)` — not a second copy.** Detonate/Disarm Mine's
 * blast can land a kill; that primitive (pilot ejection then wreck conversion, against a
 * `ScratchExecutor`) is exported from `refereeIntent.ts` alongside `rejected` for exactly this.
 *
 * **What each mints.** Deploy Drone/Deploy Mine: one `add_combatant` (+ a `spend_action` sibling
 * gated on `acting`) with an EMPTY-steps resolution rider (`steps: []` — deploying touches nothing
 * on the deployer besides its own budget). Detect Mine: one `apply_resolved` (+ `spend_action`
 * sibling) whose steps already fold any `concealed_set` reveal internally (via
 * `resolveMineDetection` itself — no separate reveal-sweep entry, so `revealedIds: []` throughout,
 * same as Search). Disarm/Detonate Mine: one `batch[apply_resolved, remove_combatant(,
 * spend_action)]` primary entry, THEN (only on Disarm's fail-that-kills, or Detonate's kill)
 * `spawnDestructionConsequences` appends its own followup entries to the SAME scratch pass —
 * mirroring `refereeIntent`'s own generic destroy-chain. All five stamp
 * `ResolutionBroadcastRider{revealedIds: []}` — none runs its own post-resolve auto-reveal sweep
 * as a SEPARATE entry.
 *
 * **What stays room-side, in front of this call** (same list `refereeSelfAction`/
 * `refereeContestAction`'s own headers document, restated for this entry point): the ownership
 * gate, `resolutionAttribution`, the pre-dice auto-reveal guard, the held-action lockout, every
 * OTHER bespoke intent's dispatch, and — for these five specifically — the room never runs the
 * shared budget/ledger/status/mid-attack-lock ladder at all before calling here, since each
 * composes an equivalent, narrower gate itself.
 */
import { sideOf, type Cell, type CombatantId, type ResolutionAbout, type EncounterCommand, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import type { RequestDeployDrone, RequestDeployMine, RequestDetectMine, RequestDetonateMine, RequestDisarmMine } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import type { Compendium } from "@lancer-vtt/compendium";
import type { DiceSource } from "../../dice";
import { NeedsDecisionSignal, type LoadedOverlay } from "../effects";
import type { DamageReport } from "../resolve";
import { checkBudget, intentCost } from "../economy";
import { checkDeployPlacement, checkMineAdjacency, deployCellFits } from "../deploy";
import { checkMineDetonateLegality, checkMineDisarmLegality, resolveMineDetection, resolveMineDetonation, resolveMineDisarm } from "../mine";
import { spawnDrone, spawnMine, spawnMineFromGear, type SpawnResult } from "../spawn";
import { stepsLandDestroy } from "../resolutionSteps";
import { createScratchExecutor } from "./scratchExecutor";
import { createIntentLoop, fireDamageTakenInto, headlessAbout, isCrossActorAnsweredPrompt, rejected, spawnDestructionConsequences, type IntentLoop, type ResolutionBroadcastRider, type SpendPolicy } from "./refereeIntent";
import { checkActorStatusLegality } from "../statusLegality";
import { economyNow, reactionSpendCommands } from "../events/gameEvents";
import type { RefereePlan } from "./types";
import { observeTrackChanges } from "./trackObserver";

/**
 * `refereeDeployAction`'s bounded call context — the command-log attribution, the dice source
 * Detect/Disarm/Detonate Mine's own non-interactive checks need, the overlay a mine blast's
 * `on:"damage"` notification fire gathers from (`fireDamageTakenInto`, `decisions/0175`), and an
 * OPTIONAL compendium for Deploy Mine's `gearId` branch (the referee's one compendium read — see
 * this file's header). Deploy Drone/Mine draw no dice but share this uniform ctx shape with their
 * three siblings.
 */
export type RefereeDeployActionCtx = {
  actorId: string;
  dice: DiceSource;
  overlay: LoadedOverlay;
  compendium?: Compendium;
};

/** The intent shapes `refereeDeployAction` handles — the drone/mine carve-out of the bespoke resolvers. */
export type DeployActionIntent = RequestDeployDrone | RequestDeployMine | RequestDetectMine | RequestDisarmMine | RequestDetonateMine;

/**
 * Apply one `command` to a fresh scratch pass, stamping the primary (and only non-followup)
 * entry with a {@link ResolutionBroadcastRider} carrying `resolution` — the shared tail every one
 * of the five verbs below ends on — then fires `on:"damage"` for every combatant in `damaged`
 * ({@link fireDamageTakenInto}), then, when `chainDestructionOn` is given and its steps land a
 * kill, chains {@link spawnDestructionConsequences} against the SAME scratch pass. Disarm/Detonate
 * Mine pass both; Deploy Drone/Mine/Detect Mine omit both.
 */
function applyDeployResolution(args: {
  /** The acting combatant, recorded as `about.actor` (`narration-ledger-retirement` 2.1). */
  actor: CombatantId;
  /** The drone or mine this resolution minted or set off, recorded as `about.item` (`narration-ledger-retirement` 2.2). */
  item?: ResolutionAbout["item"];
  state: EncounterState;
  ctx: RefereeDeployActionCtx & { intentLoop: IntentLoop };
  command: EncounterCommand;
  resolution: ResolutionBroadcastRider["resolution"];
  chainDestructionOn?: readonly ResolvedStep[];
  damaged?: readonly DamageReport[];
}): RefereePlan {
  const { actor, item, state, ctx, command, resolution, chainDestructionOn, damaged } = args;
  const { actorId } = ctx;
  const exec = createScratchExecutor(state);
  const rider: ResolutionBroadcastRider = { kind: "resolution", resolution: { ...resolution, about: resolution.about ?? headlessAbout(actor, resolution.kind, item) }, revealedIds: [] };
  unwrap(exec.apply(command, actorId, rider));
  fireDamageTakenInto(exec, { ...ctx, loop: ctx.intentLoop.loop }, damaged);
  if (chainDestructionOn !== undefined && stepsLandDestroy(chainDestructionOn)) {
    spawnDestructionConsequences(exec, actorId);
  }
  return exec.finish();
}

/**
 * The halted plan a mine burst's prompt (an Intercede offer, a System Trauma pick) turns into:
 * nothing applies, and the intent is echoed with every die drawn so far, so the answered
 * re-submit reproduces the roll (`decisions/0094` mode 2). `who` comes from the signal (the
 * protector, or the damaged mech); the actor fallback is belt-and-braces.
 */
function mineBurstHalt(args: { state: EncounterState; intent: RequestDisarmMine | RequestDetonateMine; sig: NeedsDecisionSignal; recordedDice: number[] }): RefereePlan {
  const { state, intent, sig, recordedDice } = args;
  return {
    entries: [],
    needsDecision: {
      who: sig.who ?? intent.actor,
      promptId: sig.promptId,
      prompt: sig.prompt,
      options: sig.options,
      answerKind: sig.answerKind,
      ...(sig.title !== undefined ? { title: sig.title } : {}),
      intent: { ...intent, recordedDice },
    },
    finalState: state,
  };
}

/** A mine's `about.item`: its combatant name, read before the resolution removes it. */
export function mineItem(state: EncounterState, mineId: CombatantId): ResolutionAbout["item"] {
  const mine = state.combatants[mineId];
  return mine === undefined ? undefined : { name: mine.name };
}

/**
 * The referee for the five drone/mine bespoke intents — see this file's header. Every gate
 * reject returns `{entries: [], rejection}`. **Disarm and Detonate Mine can return a
 * `needsDecision`**: their burst runs interactive, so a caught mech's System Trauma pick
 * round-trips to its owner (`projects/mine-detect-disarm.md` 2.2) and a caught character's
 * Bondmate is offered Intercede. The other three reject or resolve in one shot. Disarm Mine also keeps a defensive `{entries: [], finalState}` no-op for the
 * structurally-unreachable case where its legality gate passed but the mine/actor vanished before
 * the attempt ran.
 */
/** {@link adjudicateDeployAction} with the track observer's `track_damage`/`heat` fires after it (`trackObserver.ts`). */
export function refereeDeployAction(state: EncounterState, intent: DeployActionIntent, ctx: RefereeDeployActionCtx): RefereePlan {
  const intentLoop = createIntentLoop(intent, ctx.dice);
  return observeTrackChanges({ before: state, plan: adjudicateDeployAction(state, intent, { ...ctx, intentLoop }), ctx: { ...ctx, loop: intentLoop.loop } });
}

function adjudicateDeployAction(state: EncounterState, intent: DeployActionIntent, ctx: RefereeDeployActionCtx & { intentLoop: IntentLoop }): RefereePlan {
  return deployActionLegality(state, intent) ?? resolveDeployAction({ state, intent, ctx, policy: { kind: "rules" } });
}

/**
 * **The legality half**, in the room's gate order: the Stunned/Shut-Down/Down-and-Out wall first,
 * then the budget (each verb a costed Quick action), then the verb's own placement, adjacency or
 * ownership rule. A GM override never runs it.
 */
function deployActionLegality(state: EncounterState, intent: DeployActionIntent): RefereePlan | undefined {
  const statusLegality = checkActorStatusLegality({ state, actor: intent.actor, actionId: null });
  if (!statusLegality.ok) return rejected(state, statusLegality.error, "illegal");
  const budget = checkBudget(state, intentCost(intent));
  if (!budget.ok) return rejected(state, budget.error, "economy");
  if (intent.type === "request_deploy_drone" || intent.type === "request_deploy_mine") {
    const at = intent.at as Cell;
    const placement = checkDeployPlacement({ state, deployerId: intent.actor, at, size: intent.type === "request_deploy_drone" ? 0.5 : 1 });
    if (!placement.ok) return rejected(state, placement.error, "illegal");
    if (intent.type === "request_deploy_mine") {
      const adjacency = checkMineAdjacency(state, at);
      if (!adjacency.ok) return rejected(state, adjacency.error, "illegal");
    }
    return undefined;
  }
  if (intent.type === "request_disarm_mine") {
    const legality = checkMineDisarmLegality(state, intent.actor, intent.target);
    return legality.ok ? undefined : rejected(state, legality.error, "illegal");
  }
  if (intent.type === "request_detonate_mine") {
    const legality = checkMineDetonateLegality(state, intent.actor, intent.target);
    return legality.ok ? undefined : rejected(state, legality.error, "illegal");
  }
  return undefined;
}

/**
 * **The resolution half**: mint, sweep, disarm or detonate, folded with the Quick-action spend
 * under `policy` (the gameplay door's while a turn is acting; a GM override's only on the actor's
 * own turn, `decisions/0209`). It keeps only what the resolution needs to exist — the deployer on
 * the map, a free cell that fits the footprint, an unused id, a real mine — and re-checks no rule.
 */
export function resolveDeployAction(args: { state: EncounterState; intent: DeployActionIntent; ctx: RefereeDeployActionCtx & { intentLoop: IntentLoop }; policy: SpendPolicy }): RefereePlan {
  const { state, intent, ctx, policy } = args;
  const { actorId, compendium } = ctx;
  // The intent's one recording source and the loop over it (`decisions/0164` Decision 1): a mine
  // burst's halt echoes every die drawn before it, and every roll and cascade raises into the loop.
  const { recordingDice: recording, loop } = ctx.intentLoop;

  // ── Deploy Drone (DRONE tag Core p.105) — budget → placement legality (adjacent free cell, ──
  // ── Size ½) → mint the drone, ownership derived from the deployer's own `controllerSlotId`, ──
  // ── snapshot at deploy time (a deliberate non-cascade — see the header). ──
  if (intent.type === "request_deploy_drone") {
    const at = intent.at as Cell;
    const fit = deployFits({ state, deployerId: intent.actor, at, size: 0.5 });
    if (fit !== undefined) return rejected(state, fit, "illegal");
    if (state.combatants[intent.mintedId] !== undefined) {
      return rejected(state, `deploy: combatant id ${intent.mintedId} is already in use`, "illegal");
    }
    const deployer = state.combatants[intent.actor]!;
    const spawn = spawnDrone({ combatantId: intent.mintedId, name: intent.name, controllerSlotId: deployer.controllerSlotId ?? null });
    if (!spawn.ok) return rejected(state, spawn.error, "illegal");
    const drone = { ...spawn.value, pos: at };
    const commands: EncounterCommand[] = [{ type: "add_combatant", actorId, combatant: drone }];
    commands.push(...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 1, actionId: "deploy_drone" }], { state, policy }));
    const command: EncounterCommand = { type: "batch", commands };
    return applyDeployResolution({ actor: intent.actor, item: { name: drone.name }, state, ctx, command, resolution: { steps: [], kind: "deploy_drone", actorId } });
  }

  // ── Deploy Mine (MINE tag Core p.106) — budget → placement legality (Size 1) → mine-only ──
  // ── adjacency (`checkMineAdjacency`) → mint the mine, ALWAYS `concealed: true`, with ──
  // ── `mineProfile.deployedBy` AND `controllerSlotId` BOTH snapshot from the deployer AT DEPLOY ──
  // ── TIME (never the wire, never re-derived later — a deliberate non-cascade, see header). ──
  // ── `intent.gearId` present branches the payload onto the compendium (this file's one ──
  // ── compendium read — see header); absent, the caller-specified `spawnMine` path is used. ──
  if (intent.type === "request_deploy_mine") {
    const at = intent.at as Cell;
    const fit = deployFits({ state, deployerId: intent.actor, at, size: 1 });
    if (fit !== undefined) return rejected(state, fit, "illegal");
    if (state.combatants[intent.mintedId] !== undefined) {
      return rejected(state, `deploy: combatant id ${intent.mintedId} is already in use`, "illegal");
    }
    const deployer = state.combatants[intent.actor]!;
    let spawn: SpawnResult;
    if (intent.gearId !== undefined) {
      if (compendium === undefined) return rejected(state, "deploy-mine: no compendium loaded to resolve gearId", "illegal");
      spawn = spawnMineFromGear({
        combatantId: intent.mintedId,
        name: intent.name,
        pilotGearId: intent.gearId,
        compendium,
        saveDc: deployer.base.saveTarget ?? 10,
        deployedBy: intent.actor,
        controllerSlotId: deployer.controllerSlotId ?? null,
        allegiance: sideOf(deployer), // A mine takes its deployer's side.
      });
    } else {
      const { burstRadius, damage, damageType } = intent;
      if (burstRadius === undefined || damage === undefined || damageType === undefined) {
        return rejected(state, "deploy-mine: burstRadius/damage/damageType are required when gearId is absent", "illegal");
      }
      spawn = spawnMine({
        combatantId: intent.mintedId,
        name: intent.name,
        burstRadius,
        damage,
        damageType,
        ...(intent.saveAxis !== undefined ? { saveAxis: intent.saveAxis } : {}),
        ...(intent.saveDc !== undefined ? { saveDc: intent.saveDc } : {}),
        deployedBy: intent.actor,
        controllerSlotId: deployer.controllerSlotId ?? null,
        allegiance: sideOf(deployer), // A mine takes its deployer's side.
      });
    }
    if (!spawn.ok) return rejected(state, spawn.error, "illegal");
    const mine = { ...spawn.value, pos: at };
    const commands: EncounterCommand[] = [{ type: "add_combatant", actorId, combatant: mine }];
    commands.push(...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 1, actionId: "deploy_mine" }], { state, policy }));
    const command: EncounterCommand = { type: "batch", commands };
    return applyDeployResolution({ actor: intent.actor, item: { name: mine.name, ...(intent.gearId !== undefined ? { id: intent.gearId } : {}) }, state, ctx, command, resolution: { steps: [], kind: "deploy_mine", actorId } });
  }

  // ── Detect Mine (MINE tag Core p.106) — budget → an AREA-shaped SYSTEMS-vs-DC sweep within ──
  // ── the actor's own Sensors; the oracle guarantee lives ──
  // ── entirely inside `resolveMineDetection`, so this branch never branches on mine presence ──
  // ── itself. A pass folds any `concealed_set` reveals into the SAME `apply_resolved`. ──
  if (intent.type === "request_detect_mine") {
    const detection = resolveMineDetection({ state, actorId: intent.actor, dice: recording, overlay: ctx.overlay, loop });
    if (detection === null) return rejected(state, `detect: ${intent.actor} isn't placed on the map`, "illegal");
    const resolved: EncounterCommand = { type: "apply_resolved", actorId, steps: detection.steps, kind: "detect_mine" };
    const spend = economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 1, actionId: "detect_mine" }], { state, policy });
    const command: EncounterCommand = spend.length > 0 ? { type: "batch", commands: [resolved, ...spend] } : resolved;
    return applyDeployResolution({ actor: intent.actor, state, ctx, command, resolution: { steps: detection.steps, kind: "detect_mine", actorId } });
  }

  // ── Disarm Mine (MINE tag Core p.106) — budget → adjacency ──
  // ── legality → the SYSTEMS-vs-DC attempt; the mine is SPENT either way (a clean disarm on a ──
  // ── pass, or Core p.106's "the mine detonates as normal" on a fail, which can catch the ──
  // ── disarmer itself — adjacent by the legality gate), so `remove_combatant` is unconditional, ──
  // ── folded into ONE atomic batch with the roll + the Quick-action spend. Chains destruction ──
  // ── consequences on a fail that lands a kill. ──
  if (intent.type === "request_disarm_mine") {
    const notMine = mineRefusal(state, intent.target);
    if (notMine !== undefined) return rejected(state, `disarm: ${notMine}`, "illegal");
    // A failed disarm's burst runs `interactive`, so a caught mech that loses a structure point
    // halts on its owner's System Trauma pick (Core p.80), exactly as a proximity trigger's does.
    // Replay-then-fresh (`decisions/0094` mode 2): the halt echoes every die drawn so far, the
    // disarm check first, so the answered re-submit reproduces this roll before continuing. `who`
    // is the damaged mech (`resolveStructureDamage` throws with it), never substituted by the
    // disarmer, whose fallback here is belt-and-braces.
    let attempt: ReturnType<typeof resolveMineDisarm>;
    try {
      attempt = resolveMineDisarm({ state, actorId: intent.actor, mineId: intent.target, dice: recording, overlay: ctx.overlay, choices: intent.choices, interactive: true, loop });
    } catch (sig) {
      if (!(sig instanceof NeedsDecisionSignal)) throw sig;
      return mineBurstHalt({ state, intent, sig, recordedDice: recording.log() });
    }
    if (attempt === null) return { entries: [], finalState: state }; // defensive — the legality gate just confirmed both exist.
    const commands: EncounterCommand[] = [
      { type: "apply_resolved", actorId, steps: attempt.steps, kind: "disarm_mine" },
      { type: "remove_combatant", actorId, combatantId: intent.target },
      ...reactionSpendCommands(actorId, attempt.reactionSpentBy),
    ];
    commands.push(...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 1, actionId: "disarm_mine" }], { state, policy }));
    const command: EncounterCommand = { type: "batch", commands };
    const chainDestructionOn = attempt.passed ? undefined : attempt.steps;
    // The answered prompt ids ride the broadcast so the other recipient's stale card comes down
    // (`refereeGmDamage`'s identical rider).
    const answeredPrompts = Object.keys(intent.choices ?? {}).filter(isCrossActorAnsweredPrompt);
    const resolution = { steps: attempt.steps, kind: "disarm_mine", actorId, ...(answeredPrompts.length > 0 ? { promptIds: answeredPrompts } : {}) };
    return applyDeployResolution({ actor: intent.actor, item: mineItem(state, intent.target), state, ctx, command, resolution, chainDestructionOn, damaged: attempt.damaged });
  }

  // ── Detonate Mine (MINE tag Core p.106) — budget → ──
  // ── ownership legality (`intent.target` must be a mine `intent.actor` itself deployed; no ──
  // ── adjacency/range gate, RAW "remotely") → the SAME burst the proximity-trigger sweep fires, ──
  // ── reused verbatim. The mine is SPENT either way — `apply_resolved` + `remove_combatant` + ──
  // ── the Quick-action spend fold into ONE atomic batch. Chains destruction consequences when ──
  // ── the blast lands a kill. ──
  const notMine = mineRefusal(state, intent.target);
  if (notMine !== undefined) return rejected(state, `detonate: ${notMine}`, "illegal");
  // Remote Detonate Mine is a Quick action the DEPLOYER takes on themselves
  // (`checkMineDetonateLegality` already requires `intent.actor === mineProfile.deployedBy`)
  // — that same actor is the detonating character for RAW's area `source`.
  // Interactive like Disarm's burst: a caught character's Bondmate may Intercede, and a caught
  // mech's System Trauma pick goes to its owner.
  let detonation: ReturnType<typeof resolveMineDetonation>;
  try {
    detonation = resolveMineDetonation({ state, mineId: intent.target, dice: recording, detonatorId: intent.actor, overlay: ctx.overlay, choices: intent.choices, interactive: true, loop });
  } catch (sig) {
    if (!(sig instanceof NeedsDecisionSignal)) throw sig;
    return mineBurstHalt({ state, intent, sig, recordedDice: recording.log() });
  }
  const commands: EncounterCommand[] = [
    { type: "apply_resolved", actorId, steps: detonation.steps, kind: "mine_detonation" },
    { type: "remove_combatant", actorId, combatantId: intent.target },
    ...reactionSpendCommands(actorId, detonation.reactionSpentBy),
  ];
  commands.push(...economyNow(actorId, [{ kind: "action_points", carrier: intent.actor, points: 1, actionId: "detonate_mine" }], { state, policy }));
  const command: EncounterCommand = { type: "batch", commands };
  const answeredPrompts = Object.keys(intent.choices ?? {}).filter(isCrossActorAnsweredPrompt);
  const resolution = { steps: detonation.steps, kind: "mine_detonation", actorId, ...(answeredPrompts.length > 0 ? { promptIds: answeredPrompts } : {}) };
  return applyDeployResolution({ actor: intent.actor, item: mineItem(state, intent.target), state, ctx, command, resolution, chainDestructionOn: detonation.steps, damaged: detonation.damaged });
}

/** Why a deploy can't land at `at` at all: the deployer off the map, or no free footprint there. Adjacency is a rule, not structure. */
function deployFits(args: { state: EncounterState; deployerId: CombatantId; at: Cell; size: number }): string | undefined {
  const { state, deployerId, at, size } = args;
  const deployer = state.combatants[deployerId];
  if (!deployer) return `deploy: no such combatant ${deployerId}`;
  if ((deployer.pos ?? null) === null) return `deploy: ${deployer.name} isn't placed on the map`;
  return deployCellFits(state, at, size) ? undefined : "deploy: no free space at that cell";
}

/** Why `target` isn't a mine anything can disarm or set off, or `undefined`. */
function mineRefusal(state: EncounterState, target: CombatantId): string | undefined {
  const mine = state.combatants[target];
  if (mine === undefined) return `no combatant "${target}"`;
  return mine.mineProfile === undefined ? `${mine.name} is not a mine` : undefined;
}
