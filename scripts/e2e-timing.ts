// Parses the per-phase TIMING markers a flow prints, so `scripts/e2e.ts` can split each flow's
// wall time into where it actually went (`projects/e2e-speed.md` Phase 1).
//
// THE CONTRACT: when the runner sets `E2E_TIMING=1`, the harness prints one line per phase edge —
//
//   [e2e:timing] backend_start 1790404123456
//
// — the mark name and an epoch-ms timestamp (`Date.now()`, comparable across the runner and the
// child because both read the same wall clock). Flows never call it; the harness does, at the
// three fixed-cost seams every flow passes through: `bootBackend`, `launchBrowser`, `stack.stop()`.
// A flow that boots two stacks prints two sets, and the durations sum.
//
// THE BREAKDOWN sums to the flow's measured wall time BY CONSTRUCTION: `startup` is spawn → first
// mark (bun start, transpile, imports, seeding), `exitTail` is the last `teardown_end` → process exit, the three
// paired intervals are measured, and `body` is the remainder (the tests themselves, plus anything
// between the marked phases). A flow that prints no marks is all `body`.
//
// Pure module, no I/O — unit-tested at `frontend/e2e/timing.pin.test.ts`.

/** The marker prefix. Keep in sync with `frontend/e2e/timing.ts`. */
export const TIMING_PREFIX = "[e2e:timing]";

export type TimingMark = { mark: string; t: number };

export type FlowTiming = {
  totalMs: number;
  startupMs: number;
  backendMs: number;
  chromeMs: number;
  bodyMs: number;
  teardownMs: number;
  exitTailMs: number;
};

/** Extract every timing mark from one flow's combined stdout+stderr, in the order printed. */
export function parseTimingMarks(output: string): TimingMark[] {
  const marks: TimingMark[] = [];
  for (const line of output.split("\n")) {
    const at = line.indexOf(TIMING_PREFIX);
    if (at < 0) continue;
    const [mark, t] = line.slice(at + TIMING_PREFIX.length).trim().split(/\s+/);
    const n = Number(t);
    if (mark && Number.isFinite(n)) marks.push({ mark, t: n });
  }
  return marks;
}

/** Sum the `<phase>_start` → `<phase>_end` intervals, pairing each start with the next end. */
function phaseMs(marks: TimingMark[], phase: string): number {
  let sum = 0;
  let open: number | undefined;
  for (const m of marks) {
    if (m.mark === `${phase}_start`) open = m.t;
    else if (m.mark === `${phase}_end` && open !== undefined) {
      sum += m.t - open;
      open = undefined;
    }
  }
  return sum;
}

/** Split one flow's wall time, from the runner's spawn and exit stamps plus the child's marks. */
export function summarizeFlow(spawnedAt: number, exitedAt: number, marks: TimingMark[]): FlowTiming {
  const totalMs = exitedAt - spawnedAt;
  if (marks.length === 0) {
    return { totalMs, startupMs: 0, backendMs: 0, chromeMs: 0, bodyMs: totalMs, teardownMs: 0, exitTailMs: 0 };
  }
  const startupMs = Math.min(...marks.map((m) => m.t)) - spawnedAt;
  // Only time after the LAST teardown is exit tail. A flow that launches its own Chrome (the
  // `dice-*` flows, `combat-crisp-zoom`) never marks a teardown, and its tests run after its last
  // mark — that time is body, not process exit.
  const lastTeardown = marks.filter((m) => m.mark === "teardown_end").at(-1);
  const exitTailMs = lastTeardown ? exitedAt - lastTeardown.t : 0;
  const backendMs = phaseMs(marks, "backend");
  const chromeMs = phaseMs(marks, "chrome");
  const teardownMs = phaseMs(marks, "teardown");
  const bodyMs = totalMs - startupMs - exitTailMs - backendMs - chromeMs - teardownMs;
  return { totalMs, startupMs, backendMs, chromeMs, bodyMs, teardownMs, exitTailMs };
}

// SLOW-FLOW BUDGET: the roll-up warns about any flow slower than this, so a new flow that
// accidentally costs half a minute gets noticed by whoever wrote it instead of silently taxing
// every later sweep. It warns and never fails: flow time moves with box load, and a hard bound
// would go red for a loaded machine rather than a slow flow (the same stance as `./e2e-degraded`).
// 15 s sits above the suite's p90 (12.6 s on 2026-09-26, `projects/e2e-speed.md`), so a normal
// combat flow stays quiet. `E2E_SLOW_MS` overrides it.
export const SLOW_FLOW_MS = 15_000;

/** The flows over `budgetMs`, slowest first. */
export function slowFlows<T extends { name: string; durationMs: number }>(results: T[], budgetMs: number): T[] {
  return results.filter((r) => r.durationMs > budgetMs).sort((a, b) => b.durationMs - a.durationMs);
}

/**
 * Order flows longest-first from a previous run's durations, so a parallel run doesn't start its
 * slowest flow last and finish on it alone. Flows with no recorded duration (new ones) go first:
 * an unknown flow might be slow, and running it early costs nothing if it isn't. Stable otherwise.
 */
export function orderLongestFirst<T extends { name: string }>(flows: T[], durations: Map<string, number>): T[] {
  const rank = (f: T) => durations.get(f.name) ?? Number.POSITIVE_INFINITY;
  return flows
    .map((f, i) => ({ f, i }))
    .sort((a, b) => rank(b.f) - rank(a.f) || a.i - b.i)
    .map(({ f }) => f);
}

export type TestTiming = { name: string; ms: number };

/**
 * Per-test durations from bun's `(pass) … [123.45ms]` / `(fail) … [123.45ms]` lines, slowest
 * first. bun prints pass lines only when `CLAUDECODE` / `AI_AGENT` are unset, so the runner unsets
 * them for its children; the SLOW block uses this to name where a slow flow's time goes.
 */
export function parseTestTimings(output: string): TestTiming[] {
  const out: TestTiming[] = [];
  for (const line of output.split("\n")) {
    const m = /^\((?:pass|fail)\) (.*) \[([\d.]+)(ms|s)\]\s*$/.exec(line.trim());
    const [, name, n, unit] = m ?? [];
    if (name !== undefined && n !== undefined) out.push({ name, ms: Number(n) * (unit === "s" ? 1000 : 1) });
  }
  return out.sort((a, b) => b.ms - a.ms);
}
