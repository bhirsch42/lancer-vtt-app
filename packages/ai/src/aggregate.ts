/**
 * `aggregateSweep` — the pure aggregation over a Monte-Carlo sweep's `OutcomeRecord[]`.
 * A **PURE function of `OutcomeRecord[]`**: it never re-runs a fight, never re-reads a
 * combatant, never re-derives a cost — every input it needs already rode in on `runSweep`'s
 * (`./sweep.ts`) records. The CLI table/`--json` renders exactly the `SweepReport` this file
 * produces; nothing else needs computing there.
 *
 * **The 5-way outcome distribution + P(PC win):**
 *   - All five `OutcomeBucket` counts are reported, never collapsed.
 *   - The win-rate **denominator is the non-aborted runs** (pc_win + npc_win + draw +
 *     inconclusive) — `aborted` runs are EXCLUDED (a watchdog abort is a validation FAILURE, not
 *     a sampled outcome; folding it in would silently understate/overstate the rate depending on
 *     which way it leaned). `draw` and `inconclusive` STAY in the denominator: they are real
 *     non-win outcomes under the sampled policy and dropping them would inflate the rate by
 *     shrinking `n`, but neither is ever folded INTO the `pc_win` numerator.
 *   - The aborted count/details are carried in the report under `outcomeCounts.aborted` /
 *     `abortedDetails`, clearly separated so the caller can print it loudly — a nonzero count
 *     means the sweep itself is invalid and points at an engine/policy bug, never something to
 *     swallow into the headline.
 *
 * **Wilson score interval, not the normal approximation.** The normal (Wald) approximation
 * `p̂ ± z·√(p̂(1−p̂)/n)` produces intervals that spill past `[0, 1]` exactly where this tool's
 * validation cases live — a lopsided 4-mechs-vs-1-grunt or 4-mechs-vs-8-Ultras matchup pushes
 * `p̂` to the 0/1 boundary, and the Wald interval's symmetric `±` term doesn't know the
 * proportion is bounded. The Wilson score interval inverts the normal approximation to the
 * *score test* instead of the estimate itself, which keeps the whole interval inside `[0, 1]`
 * by construction (clamped defensively below anyway — see `wilsonInterval`'s doc for the tiny
 * float-noise case). **Do not "simplify" this to p̂ ± z·SE** — that is the exact regression this
 * paragraph exists to prevent.
 *
 * **Quantile method: linear interpolation between closest ranks** (the same convention as
 * NumPy's default `"linear"` method / R's type-7 — sort ascending, index by `p·(n−1)`, linearly
 * interpolate between the two bracketing order statistics). Chosen over nearest-rank because it
 * matches the most common default a later reader will assume; documented here and applied
 * uniformly to every quantile in this file so "p90" means the same thing everywhere in the
 * report. Quantiles (and the mean) are computed over the **non-aborted** runs only — an aborted
 * run's end-state is unreliable (the watchdog fired before/instead of a clean resolution), so it
 * would pollute the attrition shape, not just the win-rate.
 */
import type { Side } from "@lancer-vtt/domain";
import type { OutcomeRecord, SideAttrition } from "./simulateFight";

/** The 95% z-score used by {@link wilsonInterval} — the standard two-sided normal critical value. */
const WILSON_Z_95 = 1.96;

/** The 5-way outcome distribution, never collapsed. */
export type OutcomeCounts = {
  pcWin: number;
  npcWin: number;
  draw: number;
  inconclusive: number;
  aborted: number;
};

/** A Wilson score 95% confidence interval — `width` is `hi - lo`, the honest "N too small, rerun higher" signal. */
export type WilsonInterval = {
  lo: number;
  hi: number;
  width: number;
};

/** The headline win-rate report — `n` is the non-aborted denominator, never the raw run count. */
export type WinRateReport = {
  /** The non-aborted denominator (pc_win + npc_win + draw + inconclusive). */
  n: number;
  /** The pc_win numerator. */
  pcWins: number;
  /** `pcWins / n` — `0` (not `NaN`) in the degenerate `n === 0` case (every run aborted). */
  pHat: number;
  wilson95: WilsonInterval;
};

/** Mean + p10/p50/p90 over some non-aborted-run metric — the shape a bare mean hides. */
export type Quantiles = {
  mean: number;
  p10: number;
  p50: number;
  p90: number;
};

/** Per-side attrition, one {@link Quantiles} summary per `SideAttrition` field. `mechsDestroyed` is a separate headline, never folded into `repairsToRestore`. */
export type SideAttritionReport = Record<keyof SideAttrition, Quantiles>;

export type SweepReport = {
  /** Every record in the sweep, aborted included — `outcomeCounts.aborted + winRate.n` reconstructs this. */
  totalRuns: number;
  outcomeCounts: OutcomeCounts;
  /** The `detail` string off every `{ kind: "aborted" }` bucket, in sweep order — flagged loudly by the caller whenever non-empty. */
  abortedDetails: string[];
  winRate: WinRateReport;
  /** Rounds-to-resolution is match-level (not per-side), over non-aborted runs. */
  roundsToResolution: Quantiles;
  perSide: Record<Side, SideAttritionReport>;
};

/**
 * The Wilson score 95% interval for `k` successes in `n` trials (see this file's header for why
 * Wilson over the normal approximation). Degenerates to `{ lo: 0, hi: 1, width: 1 }` when
 * `n === 0` (no non-aborted runs at all — nothing is known). The raw algebraic result can leak a
 * sliver past `[0, 1]` on floating-point noise at the exact `k = 0`/`k = n` boundaries (e.g.
 * `-1.16e-17` instead of `0`) even though the interval is mathematically bounded there — clamped
 * defensively so the invariant `0 <= lo <= hi <= 1` holds exactly, not just "up to float noise".
 */
function wilsonInterval(k: number, n: number): WilsonInterval {
  if (n === 0) return { lo: 0, hi: 1, width: 1 };

  const z = WILSON_Z_95;
  const z2 = z * z;
  const phat = k / n;
  const denom = 1 + z2 / n;
  const center = phat + z2 / (2 * n);
  const adjustment = z * Math.sqrt((phat * (1 - phat)) / n + z2 / (4 * n * n));

  const lo = Math.min(1, Math.max(0, (center - adjustment) / denom));
  const hi = Math.min(1, Math.max(0, (center + adjustment) / denom));
  return { lo, hi, width: hi - lo };
}

/**
 * Mean + p10/p50/p90 over `values` — linear interpolation between closest ranks (this
 * file's header names the method). `values` need not be pre-sorted; this sorts its own copy.
 * `{ mean: 0, p10: 0, p50: 0, p90: 0 }` on an empty input — only reachable if EVERY run in the
 * sweep aborted, itself already flagged via `outcomeCounts.aborted`/`abortedDetails`.
 */
function quantileSummary(values: number[]): Quantiles {
  if (values.length === 0) return { mean: 0, p10: 0, p50: 0, p90: 0 };

  const sorted = [...values].sort((a, b) => a - b);
  const mean = sorted.reduce((sum, v) => sum + v, 0) / sorted.length;

  const rank = (p: number): number => {
    const idx = p * (sorted.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo]!;
    const frac = idx - lo;
    return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
  };

  return { mean, p10: rank(0.1), p50: rank(0.5), p90: rank(0.9) };
}

const ATTRITION_FIELDS: (keyof SideAttrition)[] = [
  "mechsDestroyed",
  "hpDamage",
  "structureDamage",
  "stressDamage",
  "repairCapSpent",
  "repairsToRestore",
];

/** Fold one side's {@link SideAttritionReport} — one {@link quantileSummary} per `SideAttrition` field, over `nonAborted` only. */
function sideAttritionReport(nonAborted: OutcomeRecord[], side: Side): SideAttritionReport {
  const report = {} as SideAttritionReport;
  for (const field of ATTRITION_FIELDS) {
    report[field] = quantileSummary(nonAborted.map((r) => r.perSide[side][field]));
  }
  return report;
}

/**
 * Aggregate a Monte-Carlo sweep's `OutcomeRecord[]` (`./sweep.ts`'s `runSweep` output) into a
 * `SweepReport` — see this file's header for the denominator rule, the Wilson-over-normal
 * rationale, and the quantile method. Pure: never touches anything but `records`.
 */
export function aggregateSweep(records: OutcomeRecord[]): SweepReport {
  const outcomeCounts: OutcomeCounts = { pcWin: 0, npcWin: 0, draw: 0, inconclusive: 0, aborted: 0 };
  const abortedDetails: string[] = [];

  for (const record of records) {
    switch (record.bucket.kind) {
      case "pc_win":
        outcomeCounts.pcWin += 1;
        break;
      case "npc_win":
        outcomeCounts.npcWin += 1;
        break;
      case "draw":
        outcomeCounts.draw += 1;
        break;
      case "inconclusive":
        outcomeCounts.inconclusive += 1;
        break;
      case "aborted":
        outcomeCounts.aborted += 1;
        abortedDetails.push(record.bucket.detail);
        break;
    }
  }

  // The win-rate denominator EXCLUDES aborted runs — draw/inconclusive stay IN it (real
  // sampled non-wins), never folded into the pc_win numerator.
  const nonAborted = records.filter((r) => r.bucket.kind !== "aborted");
  const n = nonAborted.length;
  const pcWins = outcomeCounts.pcWin;
  const pHat = n > 0 ? pcWins / n : 0;

  return {
    totalRuns: records.length,
    outcomeCounts,
    abortedDetails,
    winRate: { n, pcWins, pHat, wilson95: wilsonInterval(pcWins, n) },
    roundsToResolution: quantileSummary(nonAborted.map((r) => r.rounds)),
    perSide: {
      pc: sideAttritionReport(nonAborted, "pc"),
      npc: sideAttritionReport(nonAborted, "npc"),
    },
  };
}
