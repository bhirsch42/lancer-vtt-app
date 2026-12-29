// Parsers for `bun test`'s stdout/stderr text — the display-only, best-effort layer both
// `scripts/e2e.ts` and `scripts/test.ts` build their roll-ups on top of. One parser, one place,
// importable and unit-testable without spawning either runner: `scripts/e2e.ts` also needs
// `parseFailingNames` to classify a flow's failing CASES against `EXPECTED_RED_FLOWS` (see
// `scripts/e2e-classify.ts`), so keeping a copy per runner is how they drift apart.
//
// VERDICT AUTHORITY: in both callers, the process EXIT CODE is the authoritative pass/fail
// signal. These parsers are best-effort text scraping for DISPLAY (and, for `parseFailingNames`
// in the e2e runner, for XFAIL/FAIL classification) — if bun's output format drifts, the exit
// code still rules and the caller falls back to "counts unparsed".

export type BunTestCounts = { pass: number; fail: number; skip: number };

/** Parse `bun test`'s summary lines (e.g. " 10 pass", " 0 fail", " 1 skip"). Returns null if
 * neither a pass nor a fail line is found. */
export function parseCounts(out: string): BunTestCounts | null {
  const grab = (label: string): number | null => {
    const m = out.match(new RegExp(`^\\s*(\\d+)\\s+${label}\\s*$`, "m"));
    return m ? Number(m[1]) : null;
  };
  const pass = grab("pass");
  const fail = grab("fail");
  if (pass === null && fail === null) return null;
  return { pass: pass ?? 0, fail: fail ?? 0, skip: grab("skip") ?? 0 };
}

/** Parse the individual `(fail) <test name> [<duration>]` lines bun prints per failing test
 * (nested describes are already flattened into the name by bun, e.g.
 * "describe block > the test"). A flow that dies before any case runs (a module-scope throw)
 * prints no `(fail)` lines at all even though the summary shows a nonzero `fail` count — that
 * distinction is exactly what lets a caller tell "died wholesale" apart from "a specific case
 * failed". */
export function parseFailingNames(out: string): string[] {
  const names: string[] = [];
  const re = /^\(fail\)\s+(.+?)(?:\s*\[[\d.]+m?s\])?\s*$/gm;
  for (const m of out.matchAll(re)) {
    const name = m[1]?.trim();
    if (name) names.push(name);
  }
  return names;
}
