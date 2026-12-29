#!/usr/bin/env bun
// Replays the area table (`./e2e-areas`) against recent merges, to measure how well
// `bun run e2e --changed` would have picked their flows (`projects/e2e-targeted-runs.md` Phase 2).
//
//   bun scripts/e2e-replay.ts [<count>=40] [<ref>=origin/main]
//
// For each of the last <count> first-parent merges on <ref>, it takes `git diff --name-only m^1 m`,
// drops the merge's own flow files (a changed flow always selects itself, which would make recall
// vacuous), runs `selectFlows`, and checks which of the flows the merge edited were selected. Flows
// no longer registered are left out of the edited set. Overall recall counts a FULL merge as full
// recall; the non-FULL recall and the selection size median are over the merges the table decided.
//
// It reads today's table and today's flow imports, so it measures the table as it stands now.
import { resolve } from "node:path";
import { AREAS, FULL, IGNORE } from "./e2e-areas";
import { FLOWS } from "./e2e-flows";
import { readFlowImports, selectFlows } from "./e2e-select";

const repoRoot = resolve(import.meta.dir, "..");
const count = Number(process.argv[2] ?? 40);
const ref = process.argv[3] ?? "origin/main";

function gitLines(args: string[]): string[] {
  return Bun.spawnSync(["git", ...args], { cwd: repoRoot }).stdout.toString().split("\n").filter(Boolean);
}

const FLOW_FILE = /^frontend\/e2e\/([^/]+)\.e2e\.ts$/;
const registered = new Set<string>(FLOWS);
const flowImports = readFlowImports(repoRoot, FLOWS, new Set(gitLines(["ls-files"])));
const merges = gitLines(["log", "--first-parent", "--merges", `-${count}`, "--format=%h %s", ref]);

let editedTotal = 0;
let hitTotal = 0;
let editedSelected = 0;
let hitSelected = 0;
const sizes: number[] = [];
const rows: string[] = [];
for (const line of merges) {
  const [sha, ...subject] = line.split(" ");
  const diff = gitLines(["diff", "--name-only", `${sha}^1`, sha!]);
  const edited = diff.map((p) => FLOW_FILE.exec(p)?.[1]).filter((n): n is string => !!n && registered.has(n));
  const s = selectFlows(
    diff.filter((p) => !FLOW_FILE.test(p)),
    { areas: AREAS, full: FULL, ignore: IGNORE, flows: FLOWS, flowImports },
  );
  const selected = new Set(s.flows.map((f) => f.name));
  const missed = s.full ? [] : edited.filter((n) => !selected.has(n));
  editedTotal += edited.length;
  hitTotal += edited.length - missed.length;
  if (!s.full) {
    sizes.push(selected.size);
    editedSelected += edited.length;
    hitSelected += edited.length - missed.length;
  }
  const size = s.full ? `FULL (${s.full.rule}: ${s.full.path})` : String(selected.size);
  rows.push(`${sha}  ${size.padEnd(8)}  edited ${edited.length}  missed ${missed.length ? missed.join(", ") : "-"}  | ${subject.join(" ").slice(0, 60)}`);
}

sizes.sort((a, b) => a - b);
const pct = (hit: number, of: number) => `${hit}/${of} (${of ? ((100 * hit) / of).toFixed(1) : "n/a"}%)`;
const median = sizes.length === 0 ? 0 : sizes.length % 2 ? sizes[(sizes.length - 1) / 2]! : (sizes[sizes.length / 2 - 1]! + sizes[sizes.length / 2]!) / 2;
process.stdout.write(`${rows.join("\n")}\n`);
process.stdout.write(
  `\nmerges ${merges.length}, FULL ${merges.length - sizes.length}; recall ${pct(hitTotal, editedTotal)} edited flows, ${pct(hitSelected, editedSelected)} over non-FULL merges; median non-FULL selection ${median} of ${FLOWS.length}\n`,
);
