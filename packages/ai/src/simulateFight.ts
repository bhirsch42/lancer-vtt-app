/**
 * `simulateFight` — the pure per-fight boundary: `(seed, encounterConfig) → OutcomeRecord`.
 * Composes `seededDiceSource(seed)` + `DirectRefereeHandle` + `runMatch` — the same headless
 * engine `cli/src/encounter-cli.ts`'s `simulate` verb (`vSimulate`) drives for ONE fight off a
 * room snapshot — then extracts a rich `OutcomeRecord` off the match's start/end state. This is
 * the boundary `runSweep` calls repeatedly and `aggregateSweep` folds over: **embarrassingly
 * parallel** (each fight shares zero state with any other), so `OutcomeRecord` carries
 * everything the report needs — dropping in a `worker_threads` pool must change nothing about
 * aggregation.
 *
 * Pure, backend-free, no ws — `packages/ai` stays pure.
 *
 * **Optional `policyNoise`:** see {@link PolicyNoiseArgs}'s doc below. The dice-only default
 * path is unchanged; policy noise only ever activates when a caller explicitly supplies it.
 *
 * **Optional `moveSelectorFor`:** forwarded straight through to `runMatch`'s own same-named
 * per-side selector seam (`./matchRunner.ts`'s header) — this file adds no logic of its own
 * around it, just plumbing.
 */
import {
  hasStatus,
  hasStructureTrack,
  hasStressTrack,
  isActor,
  sideOf,
  REPAIR_CAP_RESOURCE,
  REPAIR_COST_HP,
  REPAIR_COST_STRUCTURE,
  REPAIR_COST_STRESS,
  type Combatant,
  type EncounterState,
  type Side,
} from "@lancer-vtt/domain";
import type { Compendium } from "@lancer-vtt/compendium";
import { seededDiceSource } from "@lancer-vtt/rules";
import { DirectRefereeHandle } from "./directRefereeHandle";
import { epsilonGreedySelector, type MoveSelector } from "./moveSelector";
import { runMatch, type MatchOutcome } from "./matchRunner";
import { policySeedFor } from "./seeding";

/**
 * The 5-way outcome taxonomy — a straight map off `MatchOutcome` that additionally splits
 * `"decided"` by winning {@link Side}, so aggregation can report a PC win-rate directly without
 * re-inspecting the raw union at every consumer. **Never folds a non-win into a win**:
 * `inconclusive`/`aborted` stay their own buckets, because folding either into a win-rate
 * silently biases it.
 */
export type OutcomeBucket =
  | { kind: "pc_win" }
  | { kind: "npc_win" }
  | { kind: "draw" }
  | { kind: "inconclusive"; reason: "round_cap" }
  | { kind: "aborted"; reason: "watchdog"; detail: string };

/** Map a raw {@link MatchOutcome} to its {@link OutcomeBucket} — the one place `"decided"` gets split by winner. */
function bucketFor(outcome: MatchOutcome): OutcomeBucket {
  if (outcome.kind === "decided") {
    if (outcome.winner === "draw") return { kind: "draw" };
    return outcome.winner === "pc" ? { kind: "pc_win" } : { kind: "npc_win" };
  }
  if (outcome.kind === "inconclusive") return { kind: "inconclusive", reason: outcome.reason };
  return { kind: "aborted", reason: outcome.reason, detail: outcome.detail };
}

/**
 * Per-side attrition — everything aggregation needs to report as mean + p10/p50/p90 quantiles,
 * computed once here off the match's start/end state so aggregation stays a PURE function of
 * `OutcomeRecord[]`: it never re-reads a combatant or re-derives a cost.
 */
export type SideAttrition = {
  /**
   * Actors on this side (`isActor`: mech/npc/pilot) carrying a structure track
   * (`hasStructureTrack` — mech/NPC-mech, never an on-foot pilot) that ended the match marked
   * `"Destroyed"`. A SEPARATE headline metric, deliberately excluded from `repairsToRestore`
   * below: Core p.82's `spend_repairs` model has nothing to restore on a destroyed hull — RAW
   * routes that through the pooled `restore_destroyed_mech`/`reprint` instead (`packages/
   * domain/src/commands.ts`'s `RestoreDestroyedMechContribution`), not `spend_repairs`.
   */
  mechsDestroyed: number;
  /** Sum of `maxHp - hp` across every actor (`isActor`) on this side — includes a destroyed actor's terminal HP (legitimate damage absorbed, not excluded the way `repairsToRestore` excludes it). */
  hpDamage: number;
  /** Sum of `maxStructure - structure` across every actor on this side that carries a structure track (`hasStructureTrack`). */
  structureDamage: number;
  /** Sum of `maxStress - stress` across every actor on this side that carries a stress track (`hasStressTrack`). */
  stressDamage: number;
  /**
   * In-combat `repair_cap` spent — the Patch action's ONLY consumer (`packages/rules/src/
   * encounter/stabilize.ts`'s `resource_delta repair_cap -1`) — the start-state `REPAIR_CAP_
   * RESOURCE` reading minus the end-state one, summed across every combatant that carries the
   * resource at all (only a spawned PC mech ever does — `spawnMech` seeds it, `spawnNpc` never
   * does). **Expect ≈0 for today's bot** (`./autoplay.ts` never emits Patch) — an honest
   * policy-fidelity signal, not a gap to paper over.
   */
  repairCapSpent: number;
  /**
   * Repairs-to-restore, derived off the SHIPPED `spend_repairs` cost model
   * (`@lancer-vtt/domain`'s `REPAIR_COST_HP`/`REPAIR_COST_STRUCTURE`/`REPAIR_COST_STRESS` —
   * Core p.82: 1 Repair restores HP to full regardless of magnitude; 2 Repairs per Structure;
   * 2 Repairs per Stress), summed over every SURVIVING (non-`"Destroyed"`) combatant on this
   * side that carries `base.repairCapMax` — the printed-mech Repair Cap capability.
   *
   * **PC-only by construction, not a simplification**: `base.repairCapMax` + the
   * `REPAIR_CAP_RESOURCE` current-value are ONLY ever frozen/seeded by `spawnMech`
   * (`packages/rules/src/encounter/spawn.ts`) — `spawnNpc` never sets either, because the
   * printed-mech repair system (a pilot's own downtime repair economy, Core p.82) has no NPC
   * analogue. So this is always `0` on the npc side by the real domain model, not an unmodeled
   * gap needing a name.
   *
   * **Named gap:** this always uses the FLAT `REPAIR_COST_STRUCTURE` default (2 Repairs/point)
   * — it does NOT thread a frame's `structureRepairCost` OVERRIDE (the Everest's "Replaceable
   * Parts" trait: 1 Repair/point instead of 2), because
   * resolving that override needs the mech's FRAME via `@lancer-vtt/rules`' `printedMechMaxes`/
   * `compute`, and `simulateFight` never runs frame resolution (the direct-referee handle only
   * ever needs a mech's already-frozen `base`, never its frame). This over-counts an Everest's
   * structure-repair cost by up to 2x; every other frame (the overwhelming majority) is exact.
   * Threading the real per-frame override is future scope if an Everest fixture ever needs it —
   * not invented here, and not silently wrong for the common case.
   */
  repairsToRestore: number;
};

export type OutcomeRecord = {
  /** The dice seed this run drew from — `simulateFight({ seed, encounterConfig, compendium })` reproduces this EXACT record byte-for-byte. */
  seed: number;
  /** The raw `MatchOutcome` `runMatch` returned, kept alongside `bucket` for a consumer that wants the untransformed taxonomy (e.g. `aborted`'s `detail` string). */
  outcome: MatchOutcome;
  /** The 5-way taxonomy, PC/NPC-win-split off `outcome` — see {@link bucketFor}. */
  bucket: OutcomeBucket;
  /** Rounds played (`finalState.activation.round`) — rounds-to-resolution. */
  rounds: number;
  /** Per-side attrition — see {@link SideAttrition}. */
  perSide: Record<Side, SideAttrition>;
};

/**
 * The MECHANISM behind the CLI's `--policy-noise <eps>`. When present, `simulateFight` builds an
 * {@link epsilonGreedySelector} seeded from a policy sub-seed that's SALT-SEPARATED off the SAME
 * `seed` the dice axis uses (`./seeding.ts`'s `policySeedFor`) — so the dice and policy axes
 * never correlate, and the whole run stays reproducible from `seed` alone. **Omitting this field
 * entirely** passes no `moveSelector` to `runMatch` at all, so `autoplayActivation` falls back to
 * its own default ({@link argmaxMoveSelector}) — the "no policy noise" invariant
 * `simulateFight.test.ts`/`sweep.test.ts` pin. Passing `eps: 0` degenerates
 * {@link epsilonGreedySelector} to the same argmax choices, so the two agree; leaving the field
 * off entirely doesn't even construct the machinery.
 */
export type PolicyNoiseArgs = {
  /** Probability of picking a non-argmax top-k plan per selection; see `epsilonGreedySelector`'s doc for the `eps <= 0` degenerate case. */
  eps: number;
};

export type SimulateFightArgs = {
  /** The dice seed — feeds `seededDiceSource(seed)`. The SAME seed against the SAME `encounterConfig` reproduces an identical `OutcomeRecord` (proof: `simulateFight.test.ts`'s byte-reproducibility case); a DIFFERENT seed is free to diverge. */
  seed: number;
  /** The starting `EncounterState` snapshot — the same shape `vSimulate`/`lvtt encounter simulate` reads off a live room once. `simulateFight` never mutates the caller's object: it flows straight into a fresh `DirectRefereeHandle`, which owns its own copy from there (mirrors `DirectRefereeHandleArgs.state`'s own contract). */
  encounterConfig: EncounterState;
  /** The loaded compendium `runMatch`'s autoplay policy needs to enumerate/evaluate macro-moves. */
  compendium: Compendium;
  /** The optional policy-noise knob — see {@link PolicyNoiseArgs}'s doc. Omitted ⇒ the dice-only default policy. */
  policyNoise?: PolicyNoiseArgs;
  /** Per-side move-selector override — forwarded verbatim to `runMatch`'s own `moveSelectorFor`. Omitted ⇒ `runMatch`'s default path (independent of `policyNoise`). */
  moveSelectorFor?: (side: Side) => MoveSelector | undefined;
};

/**
 * Run ONE fight to an outcome and extract its `OutcomeRecord`. Composes, in order:
 * `seededDiceSource(seed)` → `DirectRefereeHandle` (the headless `MatchHandle`) → `runMatch` —
 * identical to `vSimulate`'s single-fight path, just without the ws read (the caller already
 * holds the `EncounterState` snapshot) and with the rich record extraction this file adds.
 */
export async function simulateFight(args: SimulateFightArgs): Promise<OutcomeRecord> {
  const { seed, encounterConfig, compendium, policyNoise, moveSelectorFor } = args;
  const handle = new DirectRefereeHandle({ state: encounterConfig, dice: seededDiceSource(seed) });
  // `seed` feeds `seededDiceSource` directly; the policy axis only ever gets built when
  // `policyNoise` is actually supplied, so leaving it off is a bare
  // `runMatch({ handle, compendium })` rather than merely `eps: 0`-equivalent (see
  // `PolicyNoiseArgs`'s doc). `moveSelectorFor` is independent plumbing straight through to
  // `runMatch`'s own same-named seam; omitted, its spread contributes nothing.
  const outcome = await runMatch({
    handle,
    compendium,
    ...(policyNoise ? { moveSelector: epsilonGreedySelector({ eps: policyNoise.eps, policySeed: policySeedFor(seed) }) } : {}),
    ...(moveSelectorFor ? { moveSelectorFor } : {}),
  });
  const finalState = await handle.getState();

  return {
    seed,
    outcome,
    bucket: bucketFor(outcome),
    rounds: finalState.activation.round,
    perSide: {
      pc: sideAttrition(encounterConfig, finalState, "pc"),
      npc: sideAttrition(encounterConfig, finalState, "npc"),
    },
  };
}

/** Repairs-to-restore for ONE surviving mech's end-state damage — see {@link SideAttrition.repairsToRestore}'s doc for the named Everest-override gap. Caller only invokes this for a combatant that carries `base.repairCapMax` and is not `"Destroyed"`. */
function mechRepairsToRestore(c: Combatant): number {
  let cost = 0;
  if (c.current.hp < c.base.maxHp) cost += REPAIR_COST_HP;
  if (hasStructureTrack(c)) {
    const damage = (c.base.maxStructure ?? 0) - (c.current.structure ?? c.base.maxStructure ?? 0);
    if (damage > 0) cost += damage * REPAIR_COST_STRUCTURE;
  }
  if (hasStressTrack(c)) {
    const damage = (c.base.maxStress ?? 0) - (c.current.stress ?? c.base.maxStress ?? 0);
    if (damage > 0) cost += damage * REPAIR_COST_STRESS;
  }
  return cost;
}

/** Fold one side's {@link SideAttrition} off the match's start/end state — see each field's doc above for the exact predicate it gates on. */
function sideAttrition(startState: EncounterState, finalState: EncounterState, side: Side): SideAttrition {
  let mechsDestroyed = 0;
  let hpDamage = 0;
  let structureDamage = 0;
  let stressDamage = 0;
  let repairCapSpent = 0;
  let repairsToRestore = 0;

  for (const [id, c] of Object.entries(finalState.combatants)) {
    if (!isActor(c) || sideOf(c) !== side) continue;
    const destroyed = hasStatus(c.statuses, "Destroyed");

    hpDamage += Math.max(0, c.base.maxHp - c.current.hp);
    if (hasStructureTrack(c)) {
      structureDamage += Math.max(0, (c.base.maxStructure ?? 0) - (c.current.structure ?? c.base.maxStructure ?? 0));
      if (destroyed) mechsDestroyed += 1;
    }
    if (hasStressTrack(c)) {
      stressDamage += Math.max(0, (c.base.maxStress ?? 0) - (c.current.stress ?? c.base.maxStress ?? 0));
    }

    // `REPAIR_CAP_RESOURCE` is only ever seeded onto a spawned PC mech (`spawnMech`) — an NPC
    // never carries it, so this is naturally a no-op on the npc side (both readings absent).
    const startResource = startState.combatants[id]?.current.resources?.[REPAIR_CAP_RESOURCE];
    const endResource = c.current.resources?.[REPAIR_CAP_RESOURCE];
    if (startResource !== undefined && endResource !== undefined) {
      repairCapSpent += Math.max(0, startResource - endResource);
    }

    // `base.repairCapMax` is the printed-mech repair capability's own presence gate (only
    // `spawnMech` freezes it) — see `SideAttrition.repairsToRestore`'s doc for why this makes
    // the field PC-only by construction, not a simplification.
    if (!destroyed && c.base.repairCapMax !== undefined) {
      repairsToRestore += mechRepairsToRestore(c);
    }
  }

  return { mechsDestroyed, hpDamage, structureDamage, stressDamage, repairCapSpent, repairsToRestore };
}
