#!/usr/bin/env bun
// Entry-test runner: runs every `packs/core-rulebook/entries/<category>/*.test.ts` (setup +
// scripted dice + fixed intent + end-state assertion, beside the entry module it tests) as its
// own `bun test` subprocess, then prints a tail-safe per-entry PASS/FAIL roll-up as the LAST
// thing on stdout.
//
//   bun run entry-tests                          # every entry test
//   bun run entry-tests inaccurate tags/smart    # a subset, by test name (with or without
//                                                # its category; `walking-armory.1` is rank 1)
//   bun run entry-tests talents/                 # a whole category (trailing slash)
//
// These files also run in the flat `bun run test` suite; this runner gives them a named,
// addressable tier with a per-entry roll-up.
//
// Runs in parallel: an entry test is a pure `resolve()` unit test with no server or browser
// to starve (unlike scripts/e2e.ts's serial flows).
//
// Entries are discovered by glob, so a new entry picks up a runner slot automatically.
//
// Output mirrors scripts/test.ts / scripts/e2e.ts: each entry's output is tee'd live and
// captured, and a self-contained summary prints last, so `bun run entry-tests | tail` shows
// the whole picture. The verdict is the process exit code; pass/fail/skip counts are parsed
// from bun's summary lines for display only.
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ranOnLine } from "./remote/config";
import { routeRemote, runnerRoute } from "./remote/route";
import { acquire } from "./test-queue-lib";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const entriesDir = resolve(repoRoot, "packs/core-rulebook/entries");

type EntryTestFile = { name: string; path: string };

// Every `*.test.ts` in a category dir under `entries/`, named `<category>/<stem>`
// (`entries/tags/inaccurate.test.ts` → `tags/inaccurate`). `_helpers/` holds pack-wide pins,
// not entry tests.
const allEntryTests: EntryTestFile[] = [...new Bun.Glob("*/*.test.ts").scanSync({ cwd: entriesDir })]
  .filter((rel) => !rel.startsWith("_"))
  .map((rel) => ({ name: `${dirname(rel)}/${basename(rel, ".test.ts")}`, path: resolve(entriesDir, rel) }))
  .sort((a, b) => a.name.localeCompare(b.name));

if (allEntryTests.length === 0) {
  process.stderr.write(`[entry-tests] no entry tests found under ${entriesDir}\n`);
  process.exit(1);
}

// `bun run entry-tests <name> <name> …` runs a named subset. A bare stem matches when it names
// one test (`statuses/argonaut-shield` and `systems/argonaut-shield` need their category).
const argv = process.argv.slice(2);
let entryTests = allEntryTests;
if (argv.length > 0) {
  const byName = new Map(allEntryTests.map((g) => [g.name, g]));
  for (const g of allEntryTests) {
    const stem = g.name.slice(g.name.indexOf("/") + 1);
    if (allEntryTests.filter((o) => o.name.endsWith(`/${stem}`)).length === 1) byName.set(stem, g);
  }
  const isCategory = (a: string) => a.endsWith("/") && allEntryTests.some((g) => g.name.startsWith(a));
  const missing = argv.filter((a) => !byName.has(a) && !isCategory(a));
  if (missing.length > 0) {
    process.stderr.write(`[entry-tests] unknown entry(s): ${missing.join(", ")}\n`);
    process.stderr.write(`[entry-tests] known: ${allEntryTests.map((g) => g.name).join(", ")}\n`);
    process.exit(1);
  }
  entryTests = [...new Set(argv.flatMap((a) => (isCategory(a) ? allEntryTests.filter((g) => g.name.startsWith(a)) : [byName.get(a)!])))];
}

type EntryTestResult = {
  name: string;
  code: number;
  durationMs: number;
  counts: { pass: number; fail: number; skip: number } | null;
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

// Parse `bun test`'s summary lines (e.g. " 3 pass", " 0 fail", " 1 skip"). Best-effort;
// the exit code is the verdict authority. Returns null when no pass/fail line is found.
function parseCounts(out: string): EntryTestResult["counts"] {
  const grab = (label: string): number | null => {
    const m = out.match(new RegExp(`^\\s*(\\d+)\\s+${label}\\s*$`, "m"));
    return m ? Number(m[1]) : null;
  };
  const pass = grab("pass");
  const fail = grab("fail");
  if (pass === null && fail === null) return null;
  return { pass: pass ?? 0, fail: fail ?? 0, skip: grab("skip") ?? 0 };
}

async function runEntryTest(entry: EntryTestFile): Promise<EntryTestResult> {
  const started = Date.now();
  const proc = Bun.spawn(["bun", "test", entry.path], { env: process.env, stdout: "pipe", stderr: "pipe", cwd: repoRoot });
  const capStdout = { text: "" };
  const capStderr = { text: "" };
  await Promise.all([
    pump(proc.stdout, process.stdout, capStdout),
    pump(proc.stderr, process.stderr, capStderr),
  ]);
  const code = await proc.exited;
  return {
    name: entry.name,
    code,
    durationMs: Date.now() - started,
    counts: parseCounts(`${capStdout.text}\n${capStderr.text}`),
  };
}

// A remote mode may run this on the remote test box instead (`./remote/route.ts`); then it exits here.
await routeRemote(runnerRoute("entry", 1, argv));

// One `test` slot from the machine-wide queue (`./test-queue-lib`): this runner spawns every entry
// test at once, so it weighs like a full `bun run test`.
await acquire("test", 1, { cmd: ["bun run entry-tests", ...argv].join(" ") });

process.stdout.write(`[entry-tests] running ${entryTests.length} entry test${entryTests.length === 1 ? "" : "s"} in parallel…\n`);
const results = await Promise.all(entryTests.map(runEntryTest));

// Self-contained roll-up, printed last so `| tail` always captures the whole picture.
const labelWidth = Math.max(...results.map((r) => r.name.length));
const rule = "=".repeat(64);
const lines: string[] = ["", rule, " ENTRY TEST SUMMARY", rule];
let totalPass = 0;
let totalFail = 0;
for (const r of results.sort((a, b) => a.name.localeCompare(b.name))) {
  const verdict = r.code === 0 ? "PASS" : "FAIL";
  if (r.counts) {
    totalPass += r.counts.pass;
    totalFail += r.counts.fail;
  }
  const counts = r.counts
    ? `${r.counts.pass} pass, ${r.counts.fail} fail` + (r.counts.skip ? `, ${r.counts.skip} skip` : "")
    : `exit ${r.code}, counts unparsed`;
  lines.push(`  ${verdict}  ${r.name.padEnd(labelWidth)}  ${counts}  [${(r.durationMs / 1000).toFixed(2)}s]`);
}
const failed = results.filter((r) => r.code !== 0);
const totalMs = Math.max(...results.map((r) => r.durationMs)); // parallel — wall time is the slowest one, not the sum
lines.push("-".repeat(64));
lines.push(
  failed.length === 0
    ? ` OVERALL: PASS  (${results.length}/${results.length} entries, ${totalPass} pass / ${totalFail} fail, ${(totalMs / 1000).toFixed(1)}s wall)`
    : ` OVERALL: FAIL  (${failed.length}/${results.length} entries failed: ${failed.map((r) => r.name).join(", ")}; ${totalPass} pass / ${totalFail} fail, ${(totalMs / 1000).toFixed(1)}s wall)`,
);
lines.push(...ranOnLine());
lines.push(rule);
process.stdout.write(`${lines.join("\n")}\n`);

process.exit(failed.length > 0 ? 1 : 0);
