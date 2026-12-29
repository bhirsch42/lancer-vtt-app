#!/usr/bin/env bun
// Serial browser-E2E runner: runs each `*.e2e.ts` flow in its OWN `bun test` subprocess,
// one at a time, then prints a per-flow verdict roll-up.
//
//   bun run e2e                         # the whole suite
//   bun run e2e combat-windows login    # a subset (bare flow names, no path / suffix)
//   bun run e2e --changed [<base>]      # only the flows the diff can affect (mid-build)
//   bun run e2e --changed --list        # print that selection and its reasons; run nothing
//
// CHANGED: `--changed` diffs the working tree (staged, unstaged and untracked) against `<base>`,
// default `git merge-base HEAD origin/main`; `<base>..<head>` diffs two commits instead. The area
// table (`./e2e-areas`) and `./e2e-select` turn the diff into flows, printed one per line with the
// reason before the run starts. A FULL-list or unclassified path runs the whole suite and names the
// rule; an empty selection exits 0. It runs one worker unless `--jobs`/`E2E_JOBS` says otherwise,
// matching the one-slot mid-build rule. Mid-build only: a merge is validated by the full suite.
//
// WHY PER-PROCESS / SERIAL:
// A single `bun test fileA fileB … fileN` runs every flow in ONE process. Each flow boots a
// backend + launches a chromium; run back-to-back in a shared
// process those resources (ws connections, chromium child processes, event-loop load)
// ACCUMULATE across the suite faster than they're reaped, and starve whichever late flow
// draws the short straw — a non-deterministic ~2-fail tail that passes in isolation. Giving
// each flow its own subprocess means its backend + chromium are fully reaped at process exit
// before the next flow boots, so nothing accumulates. Trade-off: a fresh process per flow
// adds a little wall time over one shared process, but the full run is repeatably green —
// and the in-loop tool stays the fast single-flow path (`E2E_SKIP_BUILD=1 bun test ./e2e/<one>.e2e.ts`).
//
// BUILD ONCE: the SPA is built up front, then every child runs with E2E_SKIP_BUILD=1 so it
// reuses `frontend/dist` instead of rebuilding once per flow. (Pre-set E2E_SKIP_BUILD=1 yourself
// to skip even the one build and reuse an existing dist.)
//
// OUTPUT MODEL (mirrors scripts/test.ts): each flow's stdout/stderr is piped, tee'd to the
// terminal live as it arrives (a long run is never silent), AND captured per-flow. After every
// flow settles we print a self-contained summary block last, so `bun run e2e | tail` always
// shows the whole picture (one verdict line per flow + an overall verdict), not just the last
// flow.
//
// VERDICTS: each flow's raw process EXIT CODE feeds `./e2e-classify`'s `classifyFlow`, which
// widens it against `EXPECTED_RED_FLOWS` (`./e2e-flows`) into one of PASS / FAIL / XFAIL / XPASS
// — see that module's header for the full table. Overall exit is nonzero unless every flow is
// PASS or XFAIL; an XFAIL's `reason`/`tracker` is printed beside its line so the baseline is
// legible straight out of the roll-up, not only in the source. The pass/fail COUNTS (as opposed
// to the verdict) are still parsed from bun's summary lines for display only.
//
// TIMING: children run with E2E_TIMING=1, so the harness stamps its fixed-cost phases (backend
// boot, Chrome launch, teardown) and `./e2e-timing` splits each flow's wall time around them. The
// breakdown is written as JSON (`$E2E_TIMING_JSON`, default a timestamped file beside the
// screenshots) and the roll-up prints the phase totals and the path.
//
// SLOW FLOWS: any flow over the budget (`SLOW_FLOW_MS` in `./e2e-timing`, `E2E_SLOW_MS` overrides)
// is listed in a SLOW block under the roll-up, with the load average so a reader can tell a slow
// flow from a busy box. A warning only; it never changes the exit code.
//
// PARALLEL: `E2E_JOBS=N` (or `--jobs N`) runs N flows at once — still one process per flow, each
// reaped as its own group. Flows start longest-first, ranked from the newest timing JSON in the
// default timing dir, so the slowest flow never starts last. With N > 1 the live tee is replaced by
// one start/finish line per flow, and a failed flow's captured output is printed before the
// roll-up. The roll-up stays in registry order. Default 2; `E2E_JOBS=1` runs serially with the live
// tee, and a one-flow run always tees live.
//
// QUEUE: before the SPA build, the run takes min(jobs, flows) `e2e` slots from the machine-wide
// queue (`./test-queue-lib`; `bun run queue` shows holders and waiters) and waits in line when they
// aren't free. `--list` and an empty selection exit before queueing. Jobs above the queue's
// capacity are clamped to it, with a printed note.
//
// DEGRADED CHECKS: orthogonal to the verdict. A flow that SKIPPED an assertion because this box
// couldn't support it prints an `[e2e:degraded]` marker (`frontend/e2e/degraded.ts`); the roll-up
// lists those reasons under the flow's line and counts them in the OVERALL verdict, so a run that
// passed VACUOUSLY is visible here rather than only in scrollback. It deliberately does NOT change
// the verdict or the exit code — see `./e2e-degraded`'s header for why failing on it would
// reintroduce the environment-invalidates-a-bound problem it exists to surface.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
// The ordered suite (kept in sync with the harness doc). Each entry is a flow file under
// frontend/e2e/. It lives in its OWN module so the guard test can import it without importing this
// runner (whose top level builds the SPA and spawns children) — and that guard, not a comment, is
// what keeps the list and the directory in lockstep. An unregistered flow is silently never run.
import { EXPECTED_RED_FLOWS, FLOWS } from "./e2e-flows";
import { AREAS, FULL, IGNORE } from "./e2e-areas";
import { readFlowImports, selectFlows } from "./e2e-select";
import { classifyFlow } from "./e2e-classify";
import { parseDegraded } from "./e2e-degraded";
import { parseCounts, parseFailingNames } from "./bunTestOutput";
import { installReaper, spawnInGroup } from "./e2e-reap";
import { pcbStamp } from "./pcb-stamp";
import { ranOnLine } from "./remote/config";
import { routeRemote, runnerRoute } from "./remote/route";
import { acquire } from "./test-queue-lib";
import { SLOW_FLOW_MS, orderLongestFirst, parseTestTimings, parseTimingMarks, slowFlows, summarizeFlow, type FlowTiming, type TestTiming } from "./e2e-timing";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const frontendDir = resolve(repoRoot, "frontend");

// `bun run e2e [--jobs N] <name> …` runs a subset; bare names (a `.e2e.ts` suffix is tolerated).
const rawArgv = process.argv.slice(2);
const jobsAt = rawArgv.indexOf("--jobs");
let argv = jobsAt >= 0 ? rawArgv.filter((_, i) => i !== jobsAt && i !== jobsAt + 1) : rawArgv;
const listOnly = argv.includes("--list");
const changedAt = argv.indexOf("--changed");
const changedBase = changedAt >= 0 && argv[changedAt + 1] && !argv[changedAt + 1]!.startsWith("--") ? argv[changedAt + 1] : undefined;
argv = argv.filter((a, i) => a !== "--list" && i !== changedAt && !(changedBase !== undefined && i === changedAt + 1));
if ((changedAt >= 0 && argv.length > 0) || (listOnly && changedAt < 0)) {
  console.error("e2e: usage: bun run e2e [--jobs N] [<flow-name> …] | bun run e2e [--jobs N] --changed [<base>|<base>..<head>] [--list]");
  process.exit(2);
}
// Default 2: measured 2026-09-26 (`projects/e2e-speed.md` 4.1) — 2 workers ran the suite 1.8x
// faster at load ~8, 3 were 2.1x but drove load to ~17–23 on their own, 4 saturated the box.
// `--changed` is the mid-build loop, which holds one e2e slot, so it defaults to 1.
const DEFAULT_JOBS = changedAt >= 0 ? 1 : 2;
let jobs = Math.max(1, Number(jobsAt >= 0 ? rawArgv[jobsAt + 1] : process.env.E2E_JOBS) || DEFAULT_JOBS);

// A remote mode may run this on the remote test box instead (`./remote/route.ts`), which computes
// `--changed` there against the pushed origin/main; then it exits here. `--list` stays local.
if (!listOnly) await routeRemote(runnerRoute("e2e", jobs, rawArgv));

function gitLines(args: string[]): string[] {
  const r = Bun.spawnSync(["git", ...args], { cwd: repoRoot });
  if (r.exitCode !== 0) {
    console.error(`e2e: git ${args.join(" ")} failed: ${r.stderr.toString().trim()}`);
    process.exit(2);
  }
  return r.stdout.toString().split("\n").filter(Boolean);
}

/** The flow names `--changed` selects, after printing why. */
function changedFlows(): string[] {
  const range = changedBase?.includes("..") ? changedBase.split("..") : undefined;
  const base = range ? range[0]! : (changedBase ?? gitLines(["merge-base", "HEAD", "origin/main"])[0]!);
  const changed = range
    ? gitLines(["diff", "--name-only", base, range[1]!])
    : [...new Set([...gitLines(["diff", "--name-only", base]), ...gitLines(["ls-files", "--others", "--exclude-standard"])])];
  const tracked = new Set(gitLines(["ls-files"]));
  const selection = selectFlows(changed, { areas: AREAS, full: FULL, ignore: IGNORE, flows: FLOWS, flowImports: readFlowImports(repoRoot, FLOWS, tracked) });
  process.stdout.write(`[e2e] --changed against ${changedBase ?? `${base.slice(0, 8)} (merge-base with origin/main)`}: ${changed.length} path(s)\n`);
  if (selection.full) {
    process.stdout.write(`FULL: ${selection.full.path} (${selection.full.rule})\n`);
    for (const path of selection.unclassified.filter((p) => p !== selection.full!.path)) process.stdout.write(`FULL: ${path} (unclassified)\n`);
    process.stdout.write(`[e2e] running the whole suite (${FLOWS.length} flows)\n`);
    return [...FLOWS];
  }
  if (selection.flows.length === 0) {
    process.stdout.write("no flows selected\n");
    process.exit(0);
  }
  for (const { name, reasons } of selection.flows) {
    process.stdout.write(`${name} ← ${reasons[0]}${reasons.length > 1 ? ` (+${reasons.length - 1} more)` : ""}\n`);
  }
  process.stdout.write(`[e2e] ${selection.flows.length}/${FLOWS.length} flow(s) selected\n`);
  return selection.flows.map((f) => f.name);
}

const names = changedAt >= 0 ? changedFlows() : argv.length ? argv.map((a) => a.replace(/\.e2e\.ts$/, "")) : FLOWS;
if (listOnly) process.exit(0);
const flows = names.map((name) => ({
  name,
  path: resolve(frontendDir, "e2e", `${name}.e2e.ts`),
}));
const unknown = flows.filter((f) => !existsSync(f.path)).map((f) => f.name);
if (unknown.length > 0) {
  console.error(`e2e: unknown flow(s): ${unknown.join(", ")} — usage: bun run e2e [<flow-name> …] (bare names from scripts/e2e-flows.ts)`);
  process.exit(2);
}

type FlowResult = {
  name: string;
  code: number;
  durationMs: number;
  counts: { pass: number; fail: number; skip: number } | null;
  failingNames: string[];
  /** Checks this flow skipped because the environment couldn't support them — see `./e2e-degraded`. */
  degraded: string[];
  timing: FlowTiming;
  tests: TestTiming[];
};

// Tee a child stream to the terminal as it arrives while capturing it for parsing.
async function pump(
  stream: ReadableStream<Uint8Array>,
  sink: NodeJS.WriteStream | null,
  capture: { text: string },
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    sink?.write(value); // live tee — raw bytes, preserves ordering within the stream
    capture.text += decoder.decode(value, { stream: true });
  }
  capture.text += decoder.decode();
}

// `parseCounts`/`parseFailingNames` live in `./bunTestOutput` (shared with `scripts/test.ts`) —
// see that module's header for why. Best-effort display/classification only; the exit code is
// the per-flow verdict authority for PASS/FAIL, and `classifyFlow` (`./e2e-classify`) is the
// authority for the wider XFAIL/XPASS distinction.

// One `e2e` slot per flow process that can run at once, from the machine-wide queue
// (`./test-queue-lib`). The queue clamps the weight to its capacity, and the run uses what it got.
// Children inherit LVTT_QUEUE_HELD=1, so a flow never queues again.
const held = await acquire("e2e", Math.min(jobs, flows.length), { cmd: ["bun run e2e", ...rawArgv].join(" ") });
jobs = held.weight;

pcbStamp("run_start", "e2e");

const runStarted = Date.now();
let buildMs = 0;
// Build the SPA once up front (unless the caller already opted into reusing an existing dist).
if (process.env.E2E_SKIP_BUILD !== "1") {
  process.stdout.write("[e2e] building frontend/dist once (children reuse it via E2E_SKIP_BUILD=1)…\n");
  const build = Bun.spawn(["bun", "run", "build"], { cwd: frontendDir, stdout: "pipe", stderr: "pipe" });
  const code = await build.exited;
  buildMs = Date.now() - runStarted;
  if (code !== 0) {
    process.stderr.write(`${await new Response(build.stderr).text()}\n[e2e] build failed (exit ${code})\n`);
    pcbStamp("run_end", "e2e", 1);
    process.exit(1);
  }
}

// bun test prints only failures when CLAUDECODE / AI_AGENT are set (every agent session), which
// hides the per-test `(pass) … [ms]` lines the SLOW block reads. Children run without them.
const { CLAUDECODE: _cc, AI_AGENT: _aa, ...parentEnv } = process.env;
const childEnv = { ...parentEnv, E2E_SKIP_BUILD: "1", E2E_TIMING: "1" };
// bun's default 5s timeout also bounds hooks, and a flow's teardown (`stack.stop()` /
// `closeOpenPages()`, i.e. closing Chrome) outran it under heavy box load in the 2026-09-25 sweep:
// four flows whose tests all passed went red on "a beforeEach/afterEach hook timed out".
// `--timeout` is the only knob that reaches hooks (bunfig has none). Tests that set their own
// timeout are unaffected; the rest get the same wider budget.
const CHILD_TIMEOUT_MS = 30000;

// Each flow leads its own process group, so its whole Chrome tree dies with it — on a normal
// finish, a flow that died mid-click, or a killed runner. See `./e2e-reap`.
const reaper = installReaper();

const timingDir = join(tmpdir(), "lancer-vtt-e2e");
/** Per-flow durations from the newest timing JSON, for longest-first ordering. Empty if none. */
function lastDurations(): Map<string, number> {
  const out = new Map<string, number>();
  if (!existsSync(timingDir)) return out;
  const newest = readdirSync(timingDir)
    .filter((f) => f.startsWith("timing-") && f.endsWith(".json"))
    .map((f) => join(timingDir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!newest) return out;
  const parsed = JSON.parse(readFileSync(newest, "utf8")) as { flows?: { name: string; totalMs: number }[] };
  for (const f of parsed.flows ?? []) out.set(f.name, f.totalMs);
  return out;
}

const parallel = Math.min(jobs, flows.length) > 1;
if (parallel) process.stdout.write(`[e2e] running ${flows.length} flow(s) across ${jobs} workers, longest first\n`);
const queue = parallel ? orderLongestFirst(flows, lastDurations()) : [...flows];
const byName = new Map<string, FlowResult>();
const failedOutput: string[] = [];

async function runFlow(flow: { name: string; path: string }): Promise<void> {
  process.stdout.write(parallel ? `[e2e] ▶ ${flow.name}\n` : `\n[e2e] ▶ ${flow.name}\n`);
  const started = Date.now();
  pcbStamp("run_start", `e2e:${flow.name}`);
  const proc = spawnInGroup(["bun", "test", "--timeout", String(CHILD_TIMEOUT_MS), flow.path], { env: childEnv });
  reaper.track(proc.pid);
  // On the ticket too, so if this runner dies the queue's reap kills the flow's Chrome tree.
  held.ticket?.trackGroup(proc.pid);
  const capStdout = { text: "" };
  const capStderr = { text: "" };
  const pumped = Promise.all([
    pump(proc.stdout, parallel ? null : process.stdout, capStdout),
    pump(proc.stderr, parallel ? null : process.stderr, capStderr),
  ]);
  const code = await proc.exited;
  const exited = Date.now();
  // Reap before draining: a straggler that inherited the pipes would otherwise hold them open.
  reaper.release(proc.pid);
  held.ticket?.untrackGroup(proc.pid);
  await pumped;
  pcbStamp("run_end", `e2e:${flow.name}`, code);
  const combined = `${capStdout.text}\n${capStderr.text}`;
  byName.set(flow.name, {
    name: flow.name,
    code,
    durationMs: exited - started,
    counts: parseCounts(combined),
    failingNames: parseFailingNames(combined),
    degraded: parseDegraded(combined),
    timing: summarizeFlow(started, exited, parseTimingMarks(combined)),
    tests: parseTestTimings(combined),
  });
  if (parallel) {
    process.stdout.write(`[e2e] ${code === 0 ? "✓" : "✗"} ${flow.name} ${((exited - started) / 1000).toFixed(1)}s\n`);
    if (code !== 0) failedOutput.push(`\n[e2e] ── output of ${flow.name} (exit ${code}) ──\n${combined}`);
  }
}

await Promise.all(
  Array.from({ length: Math.min(jobs, queue.length) }, async () => {
    for (let flow = queue.shift(); flow; flow = queue.shift()) await runFlow(flow);
  }),
);
for (const out of failedOutput) process.stdout.write(out);
const results: FlowResult[] = flows.map((f) => byName.get(f.name)!);

// Classify every flow against EXPECTED_RED_FLOWS — PASS / FAIL / XFAIL / XPASS. See
// `./e2e-classify`'s header for the full verdict table.
const classified = results.map((r) => ({
  result: r,
  ...classifyFlow({ name: r.name, code: r.code, counts: r.counts, failingNames: r.failingNames }, EXPECTED_RED_FLOWS),
}));

// Self-contained roll-up, printed last so `| tail` always captures the whole picture.
const labelWidth = Math.max(...results.map((r) => r.name.length));
const rule = "=".repeat(64);
const lines: string[] = ["", rule, " E2E FLOW SUMMARY", rule];
let totalPass = 0;
let totalFail = 0;
for (const { result: r, verdict, note } of classified) {
  if (r.counts) {
    totalPass += r.counts.pass;
    totalFail += r.counts.fail;
  }
  const counts = r.counts
    ? `${r.counts.pass} pass, ${r.counts.fail} fail` + (r.counts.skip ? `, ${r.counts.skip} skip` : "")
    : `exit ${r.code}, counts unparsed`;
  const annotation = note ? `  — ${note}` : "";
  // A degraded flow keeps its verdict (see the header) but is flagged on its own line and has its
  // skipped checks itemised beneath it — the roll-up is the one place a green-but-vacuous run can
  // be noticed at all.
  const degradedFlag = r.degraded.length > 0 ? `  [DEGRADED: ${r.degraded.length} check(s) skipped]` : "";
  lines.push(`  ${verdict.padEnd(5)}  ${r.name.padEnd(labelWidth)}  ${counts}  [${(r.durationMs / 1000).toFixed(2)}s]${annotation}${degradedFlag}`);
  for (const reason of r.degraded) lines.push(`${" ".repeat(labelWidth + 11)}- ${reason}`);
}
// Overall PASS unless every flow is PASS or XFAIL — an XPASS (unexpectedly green) or a
// shape-change FAIL both count as failure, per the verdict table.
const failed = classified.filter((c) => c.verdict === "FAIL" || c.verdict === "XPASS");
const totalMs = results.reduce((sum, r) => sum + r.durationMs, 0);
// Degradation rides ALONGSIDE the verdict rather than changing it: the run is still PASS, but the
// OVERALL line says how much of it was vacuous, so "green" is never read as "fully asserted".
const degradedFlows = results.filter((r) => r.degraded.length > 0);
const degradedSuffix =
  degradedFlows.length > 0
    ? `; DEGRADED: ${degradedFlows.length} flow(s) skipped checks (${degradedFlows.map((r) => r.name).join(", ")})`
    : "";
lines.push("-".repeat(64));
lines.push(
  failed.length === 0
    ? ` OVERALL: PASS  (${results.length}/${results.length} flows, ${totalPass} pass / ${totalFail} fail, ${(totalMs / 1000).toFixed(1)}s flow time${degradedSuffix})`
    : ` OVERALL: FAIL  (${failed.length}/${results.length} flows failed: ${failed.map((c) => `${c.result.name} [${c.verdict}]`).join(", ")}; ${totalPass} pass / ${totalFail} fail, ${(totalMs / 1000).toFixed(1)}s flow time${degradedSuffix})`,
);
const wallMs = Date.now() - runStarted;
const phaseTotals = (["startupMs", "backendMs", "chromeMs", "bodyMs", "teardownMs", "exitTailMs"] as const).map(
  (k) => [k, results.reduce((sum, r) => sum + r.timing[k], 0)] as const,
);
const timingPath = process.env.E2E_TIMING_JSON ?? join(timingDir, `timing-${new Date(runStarted).toISOString().replace(/[:.]/g, "-")}.json`);
mkdirSync(dirname(timingPath), { recursive: true });
writeFileSync(
  timingPath,
  `${JSON.stringify({ startedAt: new Date(runStarted).toISOString(), jobs, wallMs, buildMs, flowsMs: totalMs, phaseTotals: Object.fromEntries(phaseTotals), flows: results.map((r) => ({ name: r.name, code: r.code, ...r.timing, tests: r.tests })) }, null, 2)}\n`,
);
lines.push(` TIMING: wall ${(wallMs / 1000).toFixed(1)}s, build ${(buildMs / 1000).toFixed(1)}s; ${phaseTotals.map(([k, v]) => `${k.replace(/Ms$/, "")} ${(v / 1000).toFixed(1)}s`).join(", ")}`);
lines.push(`         ${timingPath}`);
const slowBudgetMs = Number(process.env.E2E_SLOW_MS) > 0 ? Number(process.env.E2E_SLOW_MS) : SLOW_FLOW_MS;
const slow = slowFlows(results, slowBudgetMs);
if (slow.length > 0) {
  lines.push("-".repeat(64));
  lines.push(` SLOW: ${slow.length} flow(s) over the ${(slowBudgetMs / 1000).toFixed(0)}s budget (load ${loadavg().map((l) => l.toFixed(1)).join(" ")}) — make these faster:`);
  for (const r of slow) {
    lines.push(`   ${r.name.padEnd(labelWidth)}  ${(r.durationMs / 1000).toFixed(1)}s  (body ${(r.timing.bodyMs / 1000).toFixed(1)}s)`);
    for (const t of r.tests.slice(0, 3)) lines.push(`      ${(t.ms / 1000).toFixed(1).padStart(5)}s  ${t.name.length > 100 ? `${t.name.slice(0, 97)}...` : t.name}`);
  }
  lines.push("   Per-flow phases are in the TIMING json above, per-test times in its `tests` field.");
}
lines.push(...ranOnLine());
lines.push(rule);
process.stdout.write(`${lines.join("\n")}\n`);

pcbStamp("run_end", "e2e", failed.length > 0 ? 1 : 0);
process.exit(failed.length > 0 ? 1 : 0);
