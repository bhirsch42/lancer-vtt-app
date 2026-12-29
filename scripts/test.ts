#!/usr/bin/env bun
// Sharded test runner: splits the suite into independent `bun test` processes and
// runs them concurrently. The full suite is I/O-bound — the integration tests boot
// servers/CLIs and block on round-trips, so wall-clock is dominated by idle waiting,
// not CPU. Packing the shards onto idle cores cuts the wall time roughly in half.
//
//   bun run test                 # all shards in parallel; exits non-zero if any fails
//
// Shards are split to balance the two heavy, integration-bound buckets (`backend`,
// `cli`) against everything else; the wall time is bounded by the slowest single
// shard. To scope a run while iterating, call `bun test <path>` directly instead —
// sharding only makes sense for the whole suite.
//
// Only `*.test.ts`/`*.spec.ts` are auto-discovered, so the `*.e2e.ts` browser flows
// stay out of these shards (run them with `bun run e2e`).
//
// SHARD MEMBERSHIP IS DIRECTORY-SCOPED, NEVER A NAME SUBSTRING. `bun test <bare-word>`
// matches the word as a substring against every test file's path, not just files under
// a same-named directory — `bun test cli` (no leading `./`) matched 22 files: the 15
// under `cli/` PLUS 7 `backend/src/*-cli*.integration.test.ts` files (case-sensitive
// substring on `-cli`), which were ALSO inside the `backend` shard's substring match —
// so those 7 heavy, server-booting files ran twice, concurrently, in separate processes,
// self-inflicting ws/server load and double-paying their wall time. A leading `./` makes
// bun treat the argument as a literal directory instead of a substring pattern (verified:
// `bun test ./cli -t ZZZ` → "Searched 15 files", `bun test cli -t ZZZ` → "Searched 22
// files", same tree). Every path below MUST keep its `./` prefix — dropping it silently
// reopens the double-run.
//
// OUTPUT MODEL — why this isn't just `stdio: inherit`:
// Three shards running concurrently under `inherit` interleave their lines onto the
// terminal with no final roll-up, so `bun run test | tail` (or a context-trimmed log)
// only catches whichever shard finished last — agents kept reporting "tail only showed
// one shard." Instead each shard's stdout/stderr is *piped*, tee'd to the terminal live
// as it arrives (so a long run is never silent — progress still streams) AND captured
// per-shard. After every shard settles we print a self-contained summary block as the
// very last thing on stdout: one PASS/FAIL line per shard (with parsed counts, failing
// test names, and a per-shard log file path) plus an overall verdict and a load-average
// stamp, so a `| tail` always sees the whole picture regardless of how the bodies
// interleaved above. Trade-off: piping (vs. inherit) hands the child `bun test` a
// non-TTY, so its live body loses TTY colors/spinners — the lines still stream live, just
// plain. A correct, tail-safe roll-up beats the colors.
//
// VERDICT vs. COUNTS: the per-shard verdict is driven by the process *exit code* (the
// authority). The pass/fail/skip counts and failing-test names are parsed from `bun
// test`'s output for display only; if parsing fails (line format drifts across bun
// versions) we still report the correct PASS/FAIL from the exit code and just note the
// counts were unparsed.
//
// TIMEOUT: the backend + cli shards (integration-heavy, real ws round-trips) get
// `--timeout 20000`, separating bun's per-test deadline from `wsRoundTrip.ts`'s own
// transport timeout (`DEFAULT_TIMEOUT_MS`, 15000ms) — at bun's stock 5000ms the two would
// race, so a CLI transport timeout's own descriptive error could never surface before bun
// kills the test first. The unit-dominated third shard keeps bun's 5000ms default (its tests don't do
// real ws round-trips, so the tighter budget still catches a genuine hang quickly).
//
// QUEUE: the run first takes one `test` slot from the machine-wide queue (`./test-queue-lib`,
// `bun run queue` shows holders and waiters) and waits in line when none is free.
//
// The `bunfig.toml` `[test]` preload (scripts/test-preload.ts) still applies: spawning
// `bun test` (not a bare interpreter) means each child reads bunfig and loads the preload.
// The preload also sets an unroutable default-URL sentinel — see that file's header.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCounts, parseFailingNames } from "./bunTestOutput";
import { installReaper, spawnInGroup } from "./e2e-reap";
import { pcbStamp } from "./pcb-stamp";
import { ranOnLine } from "./remote/config";
import { routeRemote, runnerRoute } from "./remote/route";
import { acquire } from "./test-queue-lib";

const repoRoot = join(import.meta.dir, "..");

// The CLI acceptance tests (`cli/proofs/*.test.ts`, decisions/0182) each boot a real backend
// process and run serially within their shard, so they get their own shards, dealt round-robin
// by filename. ~160 files at ~3s each is ~8 min serial, so 6 shards keeps each near the backend
// shard's time. Raise PROOF_SHARDS if a proofs shard becomes the slowest one.
const PROOF_SHARDS = 6;
const proofFiles = readdirSync(join(repoRoot, "cli/proofs"))
  .filter((f) => f.endsWith(".test.ts"))
  .sort()
  .map((f) => `./cli/proofs/${f}`);
const proofShards = Array.from({ length: PROOF_SHARDS }, (_, i) => ({
  name: `proofs-${i + 1}`,
  paths: proofFiles.filter((_, j) => j % PROOF_SHARDS === i),
  timeoutMs: 60_000,
})).filter((shard) => shard.paths.length > 0);

const shards: { name: string; paths: string[]; timeoutMs: number | null }[] = [
  { name: "backend", paths: ["./backend/src"], timeoutMs: 20_000 },
  { name: "cli", paths: ["./cli/src"], timeoutMs: 20_000 },
  ...proofShards,
  { name: "shared+frontend+packages", paths: ["./shared", "./frontend", "./packages", "./packs", "./scripts"], timeoutMs: null },
];

// The Massif NPC pack is paid content and not in this repo. Without your own copy, the test files
// that load it (`scripts/npc-pack-tests.txt`) are left out and the run says so.
const NPC_PACK = join(repoRoot, "packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");
if (!existsSync(NPC_PACK)) {
  const needsPack = new Set(readFileSync(join(import.meta.dir, "npc-pack-tests.txt"), "utf8").split("\n").filter(Boolean));
  const mocksModule = (f: string) => readFileSync(join(repoRoot, f), "utf8").includes("mock.module(");
  for (const shard of shards) {
    shard.paths = shard.paths
      .flatMap((p) => (p.endsWith(".ts") ? [p] : [...new Bun.Glob("**/*.test.{ts,tsx}").scanSync({ cwd: join(repoRoot, p) })].filter((f) => !f.includes("node_modules")).map((f) => `${p}/${f}`)))
      .filter((f) => !needsPack.has(f))
      .sort()
      // Bun keeps a `mock.module` for the rest of the process, so files that call it go last.
      .sort((a, b) => Number(mocksModule(a)) - Number(mocksModule(b)));
  }
  console.log(`NPC pack not found: skipping ${needsPack.size} test files that need it (packages/compendium/test/fixtures/README.md)`);
}

type ShardResult = {
  name: string;
  code: number;
  durationMs: number;
  counts: { pass: number; fail: number; skip: number } | null;
  failingNames: string[];
  logPath: string;
};

// Tee a child stream to the terminal as it arrives while capturing it for parsing.
async function pump(
  stream: ReadableStream<Uint8Array>,
  sink: NodeJS.WriteStream,
  capture: { text: string },
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    sink.write(value); // live tee — raw bytes, preserves ordering within the stream
    capture.text += decoder.decode(value, { stream: true });
  }
  capture.text += decoder.decode(); // flush any trailing multibyte
}

async function runShard(shard: { name: string; paths: string[]; timeoutMs: number | null }): Promise<ShardResult> {
  const started = Date.now();
  pcbStamp("run_start", `test:${shard.name}`);
  const args = ["bun", "test", ...shard.paths];
  if (shard.timeoutMs !== null) args.push("--timeout", String(shard.timeoutMs));
  // CWD IS LOAD-BEARING, and its absence caused cross-worktree test contamination.
  // The shard paths above are RELATIVE, and a spawn with no `cwd` inherits the parent's.
  // With several worktrees checked out side by side (the normal state here — see the
  // workspace AGENTS.md), a shard launched from anywhere but this repo root resolved
  // modules and test files out of a SIBLING worktree: measured 2026-09-06 as 15 failures
  // in one lane's run whose cited paths were another lane's files mid-refactor, with a
  // leaked `worktrees/<other>/node_modules/.bun/react-dom` proving it reached resolution
  // and was not merely a stale log line. It was INTERMITTENT on the same tree (0, then
  // 31, then 47 foreign paths across three runs), which is the worst shape: a suite that
  // is green when you check it and red when someone else is building. Pin the cwd to this
  // file's own repo root — the `import.meta.dir` idiom already used across the codebase.
  //
  // Each shard leads its own process group, tracked by the reaper and on the queue ticket, so a
  // killed run (or a dead runner, at the queue's next reap) leaves no shard or backend behind.
  const proc = spawnInGroup(args, { cwd: repoRoot, env: process.env });
  reaper.track(proc.pid);
  held.ticket?.trackGroup(proc.pid);
  // bun writes its results to stderr; tee + capture both, parse from the combined text.
  const capStdout = { text: "" };
  const capStderr = { text: "" };
  const pumped = Promise.all([
    pump(proc.stdout, process.stdout, capStdout),
    pump(proc.stderr, process.stderr, capStderr),
  ]);
  const code = await proc.exited;
  // Reap before draining: a straggler that inherited the pipes would otherwise hold them open.
  reaper.release(proc.pid);
  held.ticket?.untrackGroup(proc.pid);
  await pumped;
  pcbStamp("run_end", `test:${shard.name}`, code);
  const combined = `${capStdout.text}\n${capStderr.text}`;
  const logPath = join(LOG_DIR, `${shard.name.replace(/[^a-z0-9+-]/gi, "_")}.log`);
  writeFileSync(logPath, combined);
  return {
    name: shard.name,
    code,
    durationMs: Date.now() - started,
    counts: parseCounts(combined),
    failingNames: parseFailingNames(combined),
    logPath,
  };
}

const loadavgStr = (l: number[]): string => l.map((n) => n.toFixed(2)).join(" ");

// A remote mode may run this on the remote test box instead (`./remote/route.ts`); then it exits here.
await routeRemote(runnerRoute("test", 1, process.argv.slice(2)));

// One `test` slot from the machine-wide queue (`./test-queue-lib`), held until exit. Shards
// inherit LVTT_QUEUE_HELD=1, so nothing under them queues again.
const held = await acquire("test", 1, { cmd: ["bun run test", ...process.argv.slice(2)].join(" ") });
const reaper = installReaper("test");

// `TEST_LOG_DIR` pins where the shard logs go (a remote run puts them in its run dir).
const LOG_DIR = process.env.TEST_LOG_DIR ?? mkdtempSync(join(tmpdir(), "lancer-vtt-test-"));
mkdirSync(LOG_DIR, { recursive: true });
const loadStart = os.loadavg();
pcbStamp("run_start", "test");

const results = await Promise.all(shards.map(runShard));

const loadEnd = os.loadavg();

// Self-contained roll-up, printed last so `| tail` always captures the whole picture.
const labelWidth = Math.max(...shards.map((s) => s.name.length));
const rule = "=".repeat(64);
const lines: string[] = ["", rule, " TEST SHARD SUMMARY", rule];
for (const r of results) {
  const verdict = r.code === 0 ? "PASS" : "FAIL";
  const counts = r.counts
    ? `${r.counts.pass} pass, ${r.counts.fail} fail` +
      (r.counts.skip ? `, ${r.counts.skip} skip` : "")
    : `exit ${r.code}, counts unparsed`;
  lines.push(
    `  ${verdict}  ${r.name.padEnd(labelWidth)}  ${counts}  [${(r.durationMs / 1000).toFixed(2)}s]`,
  );
  if (r.failingNames.length > 0) {
    const shown = r.failingNames.slice(0, 20);
    const suffix = r.failingNames.length > shown.length ? ` (+${r.failingNames.length - shown.length} more)` : "";
    lines.push(`    failing (${r.failingNames.length}): ${shown.join("; ")}${suffix}`);
  }
  lines.push(`    log: ${r.logPath}`);
}
const failed = results.filter((r) => r.code !== 0);
lines.push("-".repeat(64));
lines.push(
  failed.length === 0
    ? ` OVERALL: PASS  (${results.length}/${results.length} shards passed)`
    : ` OVERALL: FAIL  (${failed.length}/${results.length} shards failed: ${failed
        .map((r) => r.name)
        .join(", ")})`,
);
lines.push(` LOAD (1m 5m 15m): start ${loadavgStr(loadStart)}  end ${loadavgStr(loadEnd)}`);
lines.push(...ranOnLine());
lines.push(rule);
process.stdout.write(`${lines.join("\n")}\n`);

pcbStamp("run_end", "test", failed.length > 0 ? 1 : 0);
process.exit(failed.length > 0 ? 1 : 0);
