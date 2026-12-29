#!/usr/bin/env bun
// The bash smoke-tier runner (`decisions/0182`): runs each `cli/scripts/*.sh` smoke script
// (`SMOKE_TIER` in `./proof-scripts`) serially and prints a per-script verdict roll-up. Every other
// CLI acceptance test is a `cli/proofs/*.test.ts` and runs under `bun run test`.
//
//   bun run proofs                 # the smoke tier
//   bun run proofs world-restart   # one script (bare name)
//
// Each script's combined output goes to its own log file; the terminal gets one line per script
// and a summary block printed last, so `bun run proofs 2>&1 | tail -20` shows the whole picture.
// Timeout 240s per script: SIGTERM first so the script's `trap … EXIT` reaps its backend, then
// SIGKILL. A timeout counts as a failure.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PROOF_DIR, proofScriptNames } from "./proof-scripts";
import { ranOnLine } from "./remote/config";
import { routeRemote, runnerRoute } from "./remote/route";

const TIMEOUT_MS = 240_000;
const KILL_GRACE_MS = 5_000;

type Verdict = "PASS" | "FAIL";

type ProofResult = {
  name: string;
  verdict: Verdict;
  code: number;
  timedOut: boolean;
  durationMs: number;
  logPath: string;
  tail: string[];
};

const onDisk = proofScriptNames();

// `bun run proofs <name> …` runs a subset; bare names (a `.sh` suffix is tolerated).
const argv = process.argv.slice(2).map((a) => a.replace(/\.sh$/, ""));
const unknown = argv.filter((name) => !onDisk.includes(name));
if (unknown.length > 0) {
  process.stderr.write(
    `[proofs] no such proof script: ${unknown.join(", ")}\n` +
      `[proofs] scripts live in cli/scripts/ — run \`bun run proofs\` with no arguments for the full sweep\n`,
  );
  process.exit(2);
}
const selected = argv.length > 0 ? argv : onDisk;

// A remote mode may run this on the remote test box instead (`./remote/route.ts`); then it exits
// here. The smoke tier takes no queue slot, so the mode never waits on a queue for it.
await routeRemote(runnerRoute("proofs", 0, process.argv.slice(2)));

// `TEST_LOG_DIR` pins where the logs go (a remote run puts them in its run dir).
const LOG_DIR = process.env.TEST_LOG_DIR ?? mkdtempSync(join(tmpdir(), "lancer-vtt-proofs-"));
mkdirSync(LOG_DIR, { recursive: true });

/** The last few lines of a failing script's output — where `set -euo pipefail` left off. `[compendium]` load chatter is skipped so it can't crowd out the failure. */
function tailLines(text: string, count: number): string[] {
  return text.split("\n").filter((l) => l.trim().length > 0 && !l.trimStart().startsWith("[compendium]")).slice(-count);
}

async function runProof(name: string): Promise<ProofResult> {
  const started = Date.now();
  const proc = Bun.spawn([resolve(PROOF_DIR, `${name}.sh`)], { stdout: "pipe", stderr: "pipe" });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill(); // SIGTERM first, so the script's own EXIT trap reaps its backend + temp world
    setTimeout(() => proc.kill("SIGKILL"), KILL_GRACE_MS);
  }, TIMEOUT_MS);

  // A proof script interleaves its narration (stdout) with its dying assertion (stderr), so read
  // both and keep them together — the `!!!` line that explains a failure is on stderr.
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  clearTimeout(timer);

  const combined = `${stdout}\n${stderr}`;
  const logPath = join(LOG_DIR, `${name}.log`);
  writeFileSync(logPath, combined);

  const failed = code !== 0;
  const verdict: Verdict = failed ? "FAIL" : "PASS";

  return {
    name,
    verdict,
    code,
    timedOut,
    durationMs: Date.now() - started,
    logPath,
    tail: failed ? tailLines(combined, 6) : [],
  };
}

const results: ProofResult[] = [];
process.stdout.write(`[proofs] ${selected.length} script(s), serially, from ${PROOF_DIR}\n`);
for (const [index, name] of selected.entries()) {
  const r = await runProof(name);
  results.push(r);
  const progress = `${String(index + 1).padStart(String(selected.length).length)}/${selected.length}`;
  const timing = ` [${(r.durationMs / 1000).toFixed(1)}s]`;
  process.stdout.write(`[proofs] ${progress}  ${r.verdict.padEnd(5)}  ${name}${timing}${r.timedOut ? "  TIMED OUT" : ""}\n`);
}

// Self-contained roll-up, printed last so `| tail` always captures the whole picture.
const labelWidth = Math.max(...results.map((r) => r.name.length));
const rule = "=".repeat(72);
const lines: string[] = ["", rule, " PROOF SCRIPT SUMMARY", rule];
for (const r of results) {
  const timing = `${(r.durationMs / 1000).toFixed(1)}s`;
  const flag = r.timedOut ? "  TIMED OUT" : "";
  lines.push(`  ${r.verdict.padEnd(5)}  ${r.name.padEnd(labelWidth)}  ${timing}${flag}`);
  for (const line of r.tail) lines.push(`    | ${line}`);
  if (r.verdict === "FAIL") lines.push(`    log: ${r.logPath}`);
}

const tally = (v: Verdict): number => results.filter((r) => r.verdict === v).length;
const failed = results.filter((r) => r.verdict === "FAIL");
const totalMs = results.reduce((sum, r) => sum + r.durationMs, 0);
const counts = `${tally("PASS")} pass, ${tally("FAIL")} fail`;
lines.push("-".repeat(72));
lines.push(
  failed.length === 0
    ? ` OVERALL: PASS  (${results.length} scripts — ${counts}; ${(totalMs / 1000).toFixed(1)}s)`
    : ` OVERALL: FAIL  (${failed.length}/${results.length} scripts: ${failed.map((r) => r.name).join(", ")}; ${counts}; ${(totalMs / 1000).toFixed(1)}s)`,
);
lines.push(` logs: ${LOG_DIR}`);
lines.push(...ranOnLine());
lines.push(rule);
process.stdout.write(`${lines.join("\n")}\n`);

process.exit(failed.length > 0 ? 1 : 0);
