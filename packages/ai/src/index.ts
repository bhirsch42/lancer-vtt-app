/**
 * `@lancer-vtt/ai` — search-based unit AI plus the Monte-Carlo balance sweep. A pure,
 * headless library: the legal macro-move generator, the closed-form EV toolkit, the
 * pluggable weighted-feature static evaluator, the utility advisor, the autoplay/search
 * policies, and the simulation/aggregation stack built on them. **No CLI surface** here.
 *
 * Depends on `@lancer-vtt/domain` + `@lancer-vtt/rules` + `@lancer-vtt/space` (+ `@lancer-vtt/
 * compendium`/`@lancer-vtt/shared` for their types) — never `backend`/`frontend`/`cli`. Every
 * legality/EV computation composes an already-exported engine primitive; **this package never
 * re-derives a rule.**
 */

// ── Legality — the proof seam shared by the generator and by tests ──────────────────────────
export { checkAttackLegal, checkBarrageLegal, checkMoveLegal } from "./legality";

// ── The legal macro-move generator ──────────────────────────────────────────────────────────
export { generateMacroMoves } from "./generator";
export type { GenerateMacroMovesArgs, MacroMove, MacroMoveAttack } from "./generator";

// ── The closed-form probability + EV toolkit ────────────────────────────────────────────────
export { expectedValue, hitCritProbabilities, topNDiceSumDistribution, expectedOverkillHeat, damageDicePool } from "./probability";
export type { HitCritArgs } from "./probability";

export { evaluateAttackEv, toHitInputsFor } from "./ev";
export type { AttackEv, AttackEvArgs, ToHitInputs } from "./ev";

// ── The pluggable weighted-feature static evaluator ────────────────────────────────────────
export {
  evaluateState,
  DEATHMATCH_TERMS,
  evDamageOutputTerm,
  evDamageIntakeTerm,
  materialTerm,
  statusEconomyTerm,
  positionTerm,
} from "./evaluator";
export type { EvaluationBreakdown, FeatureContext, FeatureTerm, TermContribution } from "./evaluator";

// ── The utility advisor ──────────────────────────────────────────────────────────────────────
export { rankMacroMoves } from "./advisor";
export type { AdvisorArgs, RankedMacroMove } from "./advisor";

// ── The MatchHandle seam + the receding-horizon autoplay policy ────────────────────────────
// Transport-agnostic on purpose — no ws-concrete code lives here. `cli/src/wsMatchHandle.ts`
// supplies the one shipped `MatchHandle` impl.
export type { MatchHandle, MatchObservation, MatchOp } from "./matchHandle";
export { autoplayActivation, autoplaySide, DEFAULT_MAX_STEPS, DEFAULT_MAX_ACTIVATIONS } from "./autoplay";
export type { AutoplayArgs, AutoplayOutcome, AutoplayStep, AutoplaySideArgs, AutoplaySideOutcome, PromptPolicy } from "./autoplay";

// ── activation-pick — which unit a side activates next ─────────────────────────────────────
// A thin argmax over per-unit best plans (`rankMacroMoves`'s top-1 score), composed over the
// SAME `MatchHandle` seam by `autoplaySide` above. See `./activationPick.ts`'s header for the
// documented simplification (no lookahead over activation ORDER).
export { pickActivation } from "./activationPick";
export type { PickActivationArgs } from "./activationPick";

// ── The prompt policy (Brace/interception, Overwatch checkpoint, variable-damage-type) ──────
// A pure decision layer + a thin `MatchHandle.submit()`-composing driver — independently useful
// even when a human drives turns, not welded into `autoplayActivation`'s loop.
export { answerPrompt, decidePromptAnswer, decideInterceptionOffer, decideOverwatchCheckpoint, decideVariableDamageType, withRecordedChoice } from "./promptPolicy";
export type { PromptDecision, PromptPolicyOutcome, CheckpointDecision } from "./promptPolicy";

// ── The match-runner core ──────────────────────────────────────────────────────────────────
// The loop ABOVE `autoplaySide` — alternates sides across rounds (submitting `end_round` at
// every boundary) until a `terminationCheck` decides the fight, a round-cap backstop trips
// (inconclusive), or a watchdog fires (aborted — a real engine/policy bug, never tolerated).
// `sitrepTerminationCheck` is a thin adapter over `@lancer-vtt/rules`'s pinned `sitrepStatus`
// seam — never a forked deathmatch predicate. See `./matchRunner.ts`'s header for the full
// design rationale and the three-category outcome taxonomy.
export { runMatch, sitrepTerminationCheck, DEFAULT_ROUND_CAP } from "./matchRunner";
export type { MatchOutcome, RunMatchArgs, TerminationCheck } from "./matchRunner";

// ── The direct-referee MatchHandle (headless) ──────────────────────────────────────────────
// Drives the referee family in-process, no transport/sockets/auth. Adjudication-identical to
// the live room by construction: it
// dispatches to the SAME referee entry points the room uses and walks the SAME plan shape
// through its own real `EncounterHistory`. See `./directRefereeHandle.ts`'s header for the
// full dispatch table + the two documented, sanctioned scope boundaries (the room's pre-
// referee gate ladder, and bespoke-family intents the v1 bot policy never emits).
export { DirectRefereeHandle } from "./directRefereeHandle";
export type { DirectRefereeHandleArgs } from "./directRefereeHandle";

// ── The pure per-fight simulation boundary ─────────────────────────────────────────────────
// `(seed, encounterConfig) → OutcomeRecord` — composes `seededDiceSource` + `DirectRefereeHandle`
// + `runMatch`, then extracts a rich, aggregation-ready record off the match's start/end state.
// Embarrassingly parallel (each fight shares zero state); see `./simulateFight.ts`'s header for
// the full design rationale and the named repairs-to-restore gap (Everest's structure-cost
// override).
export { simulateFight } from "./simulateFight";
export type { SimulateFightArgs, OutcomeRecord, OutcomeBucket, SideAttrition, PolicyNoiseArgs } from "./simulateFight";

// ── The move-selection seam (argmax default + epsilon-greedy) ──────────────────────────────
// The pluggable policy-wrapper `autoplayActivation`/`autoplaySide`/`runMatch` consult instead of
// hardcoding "top-ranked plan wins" — `argmaxMoveSelector` is the default,
// `epsilonGreedySelector` the mechanism behind the CLI's `--policy-noise <eps>`. See
// `./moveSelector.ts`'s header for the full design rationale.
export { argmaxMoveSelector, epsilonGreedySelector } from "./moveSelector";
export type { MoveSelector, MoveSelectorContext, EpsilonGreedySelectorArgs } from "./moveSelector";

// ── The fixed-depth positional expectiminimax skeleton ─────────────────────────────────────
// My macro-move (maximize) → the opponent's best macro-move reply (minimize) → evaluateState at
// the leaf, fixed depth 2 (default). See `./search.ts`'s header for the full design rationale,
// including the policy-seam widening (`./moveSelector.ts`'s MoveSelectorContext, above).
export { searchBestMacroMove, makeSearchMoveSelector } from "./search";
export type { SearchArgs, SearchedMove, OpponentReply, SearchMoveSelectorArgs } from "./search";

// ── Explicit chance-node bucketing ─────────────────────────────────────────────────────────
// Instead of folding an attack's value at the leaf, an attack-bearing macro-move builds a TRUE
// chance node — one REAL post-attack state per non-zero-probability d20 bucket (miss/hit/crit,
// forced dice through the SAME synchronous referee family `DirectRefereeHandle` already
// composes), weighted by `evaluateAttackEv`'s own pHit/pCrit/pMiss. See `./chanceNode.ts`'s
// header for the full referee-composition + damage-expectation design and its scope boundary.
export { buildAttackChanceNode, computeDamageFace, pickToHitDice } from "./chanceNode";
export type { Bucket, ChanceBucket, ChanceNode, BuildAttackChanceNodeArgs } from "./chanceNode";

// ── Deterministic seed expansion ───────────────────────────────────────────────────────────
// `perRunSeeds` expands ONE master seed into N per-run seeds — the reproducibility pillar;
// `policySeedFor`/`splitmix32Stream` derive the salt-separated policy sub-seed off a per-run
// seed, independent of the dice axis. See `./seeding.ts`'s header for why `splitmix32`,
// distinct from `seededDiceSource`'s dice LCG.
export { perRunSeeds, policySeedFor, splitmix32Stream } from "./seeding";
export type { PerRunSeedsArgs } from "./seeding";

// ── The N-run Monte-Carlo sweep ────────────────────────────────────────────────────────────
// `runSweep({ masterSeed, n, encounterConfig, compendium, policyNoise? }) → OutcomeRecord[]` —
// derives N per-run seeds off ONE master seed and runs `simulateFight` sequentially. See
// `./sweep.ts`'s header for the full design rationale, including the load-bearing "no policy
// noise ⇒ byte-identical to the noiseless path" invariant.
export { runSweep } from "./sweep";
export type { RunSweepArgs } from "./sweep";

// ── Pure aggregation over a sweep's OutcomeRecord[] ────────────────────────────────────────
// `aggregateSweep(records) -> SweepReport` — the 5-way outcome distribution + P(PC win) with a
// Wilson 95% CI (never the normal approximation), plus per-side attrition (mechsDestroyed
// reported separately) and rounds-to-resolution as mean + p10/p50/p90 quantiles. A PURE function
// of `OutcomeRecord[]`; the CLI table/`--json` renders this struct directly. See
// `./aggregate.ts`'s header for the denominator rule and the quantile method.
export { aggregateSweep } from "./aggregate";
export type { SweepReport, OutcomeCounts, WilsonInterval, WinRateReport, Quantiles, SideAttritionReport } from "./aggregate";

// ── The opt-in planning-vs-clone benchmark diagnostic ──────────────────────────────────────
// `perfHooks`/`resetPerfHooks`/`timePlanning` — a zero-cost-when-disabled wall-time accumulator
// that answers where sweep time goes (planning vs. the referee's per-command `structuredClone`).
// See `./perfHooks.ts`'s header for the full rationale; `cli/scripts/bench-sweep.ts` is the one
// consumer that flips `perfHooks.enabled = true`.
export { perfHooks, resetPerfHooks, timePlanning } from "./perfHooks";
