#!/usr/bin/env bun
/**
 * The head-to-head harness: does the depth-2 chance-node search (`search.ts`'s
 * `makeSearchMoveSelector`) actually OUTPLAY the 1-ply utility advisor (`argmaxMoveSelector`)?
 * This is a SCRIPT, not a `bun run test` fixture — a full sweep is slow and variable-duration,
 * the same reason `cli/scripts/bench-sweep.ts` is one. It reuses
 * `runSweep`/`aggregateSweep`/`simulateFight`/`runMatch` wholesale via the per-side
 * `moveSelectorFor` seam (`packages/ai/src/matchRunner.ts`); it never hand-rolls a match loop, a
 * Wilson CI, or a win counter.
 *
 * **Experimental design (load-bearing):**
 *   - **Mirror-matched fixture**: both combatants share the IDENTICAL `base` (stats + loadout —
 *     same weapon, same HP/evasion/structure/stress/speed/attackBonus) AND the IDENTICAL `kind`
 *     ("mech" on both), differing only in `id`/`allegiance`/spawn position (mirrored 180° so the
 *     geometry is symmetric too). **`kind` must match, not just `base`** — building the npc side
 *     as `kind: "npc"` (the obvious-looking choice) measures PC winning 100% of BOTH color
 *     assignments (20/20 each way), which is not a side bias but a capability asymmetry: Brace
 *     (`reactionRegistry.ts`'s `BRACE_OFFER.eligible`) gates strictly on `target.kind === "mech"`,
 *     a sanctioned RAW-kind-semantic rule (`CLAUDE.md`'s capabilities-over-kinds section names it
 *     as single-kind, not a capability proxy), so an `npc`-kind combatant can NEVER Brace and a
 *     pc-mech-vs-npc-kind "mirror" silently hands the mech side a defensive edge having nothing to
 *     do with policy. So BOTH combatants are `kind: "mech"`, and `sideOf`/allegiance alone drives
 *     pc/npc for every policy/termination purpose here. The ONLY asymmetry between the sides is
 *     which POLICY each runs — never material or capability.
 *   - **Side-bias control**: the engine may have an activation-order bias independent of policy
 *     (RAW alternates per-activation, `matchRunner.ts`'s own header). This script runs BOTH color
 *     assignments — search-as-pc AND search-as-npc — and POOLS them (via `aggregateSweep` itself,
 *     not a hand-rolled combiner: the search-as-npc run's records are relabeled pc_win<->npc_win
 *     before being concatenated with the search-as-pc run's records, so "pc_win" in the pooled
 *     array uniformly means "search won" — `aggregateSweep`'s own Wilson interval is then computed
 *     over that pooled array, never re-derived) — this cancels a side bias that would otherwise
 *     masquerade as a policy verdict.
 *   - **Wall-clock**: the search costs ~400ms/decision at `maxDestinations` 6-10 on a 1v2/1v3
 *     fight, but this script's 1v1 mirror fixture is far cheaper (a smoke run measured 15-80ms per
 *     WHOLE match). So it TIMES a small calibration batch first, extrapolates, and picks N for a
 *     feasible wall-clock budget before running the full sweep — never assumes a number.
 *
 * Run: `bun cli/scripts/unit-ai-headtohead-sweep.ts [n-per-assignment] [master-seed]`
 * (both optional; the script calibrates its own N if omitted — see `DEFAULT_BUDGET_MS` below.)
 *
 * **Known result, and the trap behind it:** at n=150/assignment (300 pooled), the search LOST
 * every single pooled fight (0/300) — Wilson 95% CI [0.0%, 1.3%], statistically decisive in the
 * OPPOSITE direction of the bar. The cause is the static evaluator, not the search architecture:
 * the search reliably stops attacking once a further hit would push the target into a Lancer
 * structure-damage cascade (HP resets to max, 1 structure point lost, Core p.79-80), because
 * `evaluator.ts`'s `materialTerm` scores that outcome as a NET IMPROVEMENT for the attacked
 * opponent — its naive `hp/maxHp + 0.5*structure/maxStructure` sum rewards the HP reset more than
 * it penalizes the structure loss. The 1-ply advisor never hits this trap (it scores a pre-attack
 * position-swap plus a monotonic EV `attackBonus`, never the real post-structure-damage state),
 * but the search's chance-node realization does, so it actively avoids landing the hit its own
 * evaluator misjudges as helping the target. A re-run reproducing this result should look at
 * `materialTerm`'s structure-loss weighting before assuming the search needs to go deeper.
 */
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type Side } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { aggregateSweep, argmaxMoveSelector, makeSearchMoveSelector, runSweep, type MoveSelector, type OutcomeRecord, type SweepReport } from "@lancer-vtt/ai";

const GM = "gm";

// Mirror-match fixture: IDENTICAL base stats + loadout on both sides (see file header) — a real
// assault-rifle-class weapon (2d6, matching `bench-sweep.ts`'s own calibration) and a real
// structure/stress track (so a fight can actually decide via the structure cascade rather than
// grinding to the round cap every time — `bench-sweep.ts`'s own documented finding).
const RIFLE = { id: "rifle", name: "Rifle", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

const MIRROR_BASE = {
  maxHp: 10,
  maxHeat: 6,
  maxStructure: 4,
  maxStress: 4,
  armor: 0,
  evasion: 8,
  edef: 8,
  speed: 4,
  size: 1,
  save: 10,
  attackBonus: 2,
  weapons: [RIFLE],
};

// BOTH combatants are `kind: "mech"` — see file header's "Mirror-matched fixture" note for why
// this is load-bearing (Brace's `target.kind === "mech"` eligibility gate). Only `id`/`allegiance`/
// position differ; `sideOf` (allegiance) alone drives pc/npc for every policy/termination purpose.
function combatant(id: string, allegiance: "pc" | "npc", pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { ...MIRROR_BASE, allegiance },
    current: { hp: MIRROR_BASE.maxHp, heat: 0, structure: MIRROR_BASE.maxStructure, stress: MIRROR_BASE.maxStress },
    statuses: [],
    pos,
  };
}

function fixture(): EncounterState {
  let s = emptyEncounter("h2h-enc", "Head-to-Head Arena");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: combatant("pc1", "pc", squareCell(-3, 0)) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: combatant("npc1", "npc", squareCell(3, 0)) })).state;
  return s;
}

/** `search.ts`'s depth-2 chance-node search on `searchSide`, the 1-ply advisor's argmax default on the other. */
function moveSelectorForAssignment(searchSide: Side): (side: Side) => MoveSelector | undefined {
  return (side) => (side === searchSide ? makeSearchMoveSelector({ depth: 2 }) : argmaxMoveSelector);
}

/**
 * Relabel a search-as-npc run's records so "pc_win" uniformly means "search won" in the POOLED
 * array — see file header. A no-op passthrough for the search-as-pc run (already in that
 * convention). Only touches `bucket`/`outcome`'s winner field; `perSide`/`rounds` are left as-is
 * (this script never reports pooled per-side attrition — only the search-as-pc and search-as-npc
 * runs' own reports do that, each already in its own real, non-relabeled perspective).
 */
function toSearchIsPcPerspective(record: OutcomeRecord, searchSide: Side): OutcomeRecord {
  if (searchSide === "pc") return record;
  if (record.bucket.kind === "pc_win") return { ...record, bucket: { kind: "npc_win" } };
  if (record.bucket.kind === "npc_win") return { ...record, bucket: { kind: "pc_win" } };
  return record;
}

function fmtPct(x: number): string {
  return `${(x * 100).toFixed(1)}%`;
}

function printReport(label: string, report: SweepReport): void {
  console.log(`\n${label}`);
  console.log(`  totalRuns=${report.totalRuns}  outcomeCounts=${JSON.stringify(report.outcomeCounts)}`);
  if (report.outcomeCounts.aborted > 0) {
    console.log(`  ABORTED DETAILS (validation failures — never a sampled outcome): ${JSON.stringify(report.abortedDetails)}`);
  }
  console.log(
    `  P(win)=${fmtPct(report.winRate.pHat)} (${report.winRate.pcWins}/${report.winRate.n})  Wilson95=[${fmtPct(report.winRate.wilson95.lo)}, ${fmtPct(report.winRate.wilson95.hi)}]  width=${fmtPct(report.winRate.wilson95.width)}`,
  );
  console.log(`  roundsToResolution: mean=${report.roundsToResolution.mean.toFixed(1)} p50=${report.roundsToResolution.p50.toFixed(1)}`);
}

/** A generous default wall-clock budget for the CALIBRATED portion of the run (ms) — the script picks N to fit under this, per assignment, twice (both colors). Override via argv if needed. */
const DEFAULT_BUDGET_MS = 90_000;

async function main(): Promise<void> {
  const compendium = loadCoreCompendium();
  const argN = Number(process.argv[2]);
  const masterSeed = Number(process.argv[3] ?? 20260718);

  console.log("unit-ai Phase 4.2 — search (depth 2, chance-node) vs the 1-ply utility advisor, head-to-head\n");
  console.log("Mirror-match fixture: 1v1, identical base stats + loadout (2d6 rifle, HP 10, structure 4, stress 4, evasion/edef 8), only the POLICY differs between sides.\n");

  // ── Step 1: calibrate wall-clock with a small batch — measured on the search-as-pc
  // assignment; the search-as-npc assignment costs the same (same search depth/fixture,
  // opposite color). ──────────────────────────────────────────────────────────────────────────
  const CALIBRATION_N = 20;
  const calT0 = Bun.nanoseconds();
  const calRecords = await runSweep({ masterSeed: 999, n: CALIBRATION_N, encounterConfig: fixture(), compendium, moveSelectorFor: moveSelectorForAssignment("pc") });
  const calNs = Bun.nanoseconds() - calT0;
  const perMatchNs = calNs / CALIBRATION_N;
  console.log(`Calibration: ${CALIBRATION_N} matches in ${(calNs / 1e6).toFixed(0)}ms — ${(perMatchNs / 1e6).toFixed(1)}ms/match average.`);
  const calAborted = calRecords.filter((r) => r.bucket.kind === "aborted").length;
  if (calAborted > 0) {
    console.error(`  ${calAborted}/${CALIBRATION_N} calibration matches ABORTED (watchdog) — a real engine/policy bug; see abortedDetails in the final report.`);
  }

  // ── Step 2: pick N — either the caller's override, or extrapolated to fit DEFAULT_BUDGET_MS
  // for EACH of the two color-assignment sweeps (so the total two-sweep wall-clock is
  // ~2x DEFAULT_BUDGET_MS at most). ────────────────────────────────────────────────────────────
  const n = Number.isFinite(argN) && argN > 0 ? argN : Math.max(30, Math.floor((DEFAULT_BUDGET_MS * 1e6) / perMatchNs));
  console.log(`Picked n=${n} per color assignment (master seed ${masterSeed}) — estimated ${(2 * n * perMatchNs) / 1e9 | 0}s total wall-clock for both assignments.\n`);

  // ── Step 3: run BOTH color assignments (side-bias control, file header). ───────────────────
  const t0 = Bun.nanoseconds();
  const pcRecords = await runSweep({ masterSeed, n, encounterConfig: fixture(), compendium, moveSelectorFor: moveSelectorForAssignment("pc") });
  const pcNs = Bun.nanoseconds() - t0;
  const t1 = Bun.nanoseconds();
  const npcRecords = await runSweep({ masterSeed, n, encounterConfig: fixture(), compendium, moveSelectorFor: moveSelectorForAssignment("npc") });
  const npcNs = Bun.nanoseconds() - t1;

  const pcReport = aggregateSweep(pcRecords);
  const npcReport = aggregateSweep(npcRecords);

  console.log(`search-as-PC sweep: ${(pcNs / 1e6).toFixed(0)}ms total, ${(pcNs / 1e6 / n).toFixed(1)}ms/match`);
  printReport("search-as-PC — P(win) IS P(search wins)", pcReport);

  console.log(`\nsearch-as-NPC sweep: ${(npcNs / 1e6).toFixed(0)}ms total, ${(npcNs / 1e6 / n).toFixed(1)}ms/match`);
  // For this assignment, search is npc — "P(search wins)" is the NPC win rate, not the reported
  // (PC) winRate.pHat. Report it explicitly alongside the raw PC-perspective numbers.
  const npcSearchWinRate = npcReport.winRate.n > 0 ? npcReport.outcomeCounts.npcWin / npcReport.winRate.n : 0;
  console.log(`  (raw PC-perspective report — PC here runs the 1-ply advisor):`);
  printReport("  ", npcReport);
  console.log(`  => P(search wins) in this assignment = npcWin/n = ${fmtPct(npcSearchWinRate)} (${npcReport.outcomeCounts.npcWin}/${npcReport.winRate.n})`);

  // ── Step 4: pool both assignments into ONE search-vs-advisor verdict, via aggregateSweep
  // itself (file header's relabeling trick) — never a hand-rolled Wilson combination. ────────
  const pooled = [...pcRecords.map((r) => toSearchIsPcPerspective(r, "pc")), ...npcRecords.map((r) => toSearchIsPcPerspective(r, "npc"))];
  const pooledReport = aggregateSweep(pooled);
  printReport("POOLED (both color assignments; 'pc_win' relabeled to uniformly mean 'search won') — THE HEAD-TO-HEAD VERDICT", pooledReport);

  const bar = pooledReport.winRate.wilson95.lo > 0.5;
  console.log(
    `\nProvisional bar (foreman, 2026-07-18): search beats the advisor with the Wilson 95% CI excluding 0.5 (strict statistical dominance). ` +
      `Pooled CI lo=${fmtPct(pooledReport.winRate.wilson95.lo)}, hi=${fmtPct(pooledReport.winRate.wilson95.hi)} — bar is ${bar ? "CLEARED" : pooledReport.winRate.wilson95.hi < 0.5 ? "CLEARED IN REVERSE (the advisor beats the search)" : "NOT CLEARED — the CI straddles 0.5, inconclusive at this N"}.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
