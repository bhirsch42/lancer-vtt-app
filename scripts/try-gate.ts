#!/usr/bin/env bun
// The try/catch gate — enforces `CODE_STYLE.md`'s "`Result`, never `throw`, for an expected
// rejection" by requiring every non-test `try` block in the repo to carry a written justification
// in `scripts/try-allowlist.ts`.
//
//   bun scripts/try-gate.ts            # the gate: exit 0 clean, exit 1 with a diff
//   bun scripts/try-gate.ts --report   # print the current per-file counts and exit 0
//
// Wired into `bun run lint`, which the `.githooks/pre-push` hook runs, so a new unjustified block
// cannot leave the machine.
//
// WHY A BUN SCRIPT AND NOT A LINT RULE. The obvious shape was oxlint's `no-restricted-syntax` with
// a `TryStatement` selector. **oxlint 1.70.0 does not implement that rule**, measured 2026-08-13:
// it does not merely fail to fire, it rejects the whole config file (`Rule 'no-restricted-syntax'
// not found in plugin 'eslint'`), which would take `bun run lint` down for every *other* rule too.
// Don't re-probe it; if a later oxlint gains the rule, note that a selector-based version still
// could not carry the per-file reasons, which are the point.
//
// Counting is by TypeScript AST (`ts.SyntaxKind.TryStatement`), never by regex. See the header of
// `scripts/try-allowlist.ts` for the two counting traps that motivated it (a `try {` inside a doc
// comment is an `rg` hit; a `try`/`finally` with no `catch` is still a `TryStatement`), for how
// entries are keyed and why it is not a line number, and for what sits outside the gate.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { REPO_ROOT, TRY_ALLOWLIST, gatedSourceFiles } from "./try-allowlist";

/** Count `TryStatement` nodes in one source file. */
function countTryBlocks(relPath: string): number {
  const abs = join(REPO_ROOT, relPath);
  const text = readFileSync(abs, "utf8");
  const source = ts.createSourceFile(
    abs,
    text,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ false,
    relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isTryStatement(node)) count += 1;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return count;
}

/** Every gated file that contains at least one `try`, with its block count. */
export function scanTryBlocks(): Map<string, number> {
  const found = new Map<string, number>();
  for (const rel of gatedSourceFiles()) {
    const n = countTryBlocks(rel);
    if (n > 0) found.set(rel, n);
  }
  return found;
}

const report = process.argv.includes("--report");
const actual = scanTryBlocks();

if (report) {
  const rows = [...actual.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [file, n] of rows) console.log(`${n}\t${file}`);
  const total = rows.reduce((sum, [, n]) => sum + n, 0);
  console.log(`\n${total} non-test try blocks across ${rows.length} files`);
  process.exit(0);
}

const problems: string[] = [];

// Unjustified: a file with blocks and no entry, or more blocks than the entry justifies.
for (const [file, count] of [...actual.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const reasons = TRY_ALLOWLIST[file];
  if (reasons === undefined) {
    problems.push(
      `  ${file}\n` +
        `      has ${count} try block${count === 1 ? "" : "s"} and no allowlist entry.\n` +
        `      Put the expected rejection on the Result channel (CODE_STYLE.md), or wrap the\n` +
        `      throwing API once beside the existing wrappers — then add an entry with a reason.`,
    );
    continue;
  }
  if (count > reasons.length) {
    problems.push(
      `  ${file}\n` +
        `      has ${count} try blocks; the allowlist justifies ${reasons.length}.\n` +
        `      ${count - reasons.length} new block${count - reasons.length === 1 ? "" : "s"} landed without a reason.`,
    );
  } else if (count < reasons.length) {
    problems.push(
      `  ${file}\n` +
        `      has ${count} try block${count === 1 ? "" : "s"}; the allowlist justifies ${reasons.length}.\n` +
        `      STALE — a block was removed or converted. Trim the entry to ${count} reason${count === 1 ? "" : "s"}.`,
    );
  }
}

// Stale: an entry naming a file with no blocks left (or no file left at all).
for (const file of Object.keys(TRY_ALLOWLIST).sort()) {
  if (actual.has(file)) continue;
  problems.push(
    `  ${file}\n` +
      `      is allowlisted but has no try blocks (file removed, or every block converted).\n` +
      `      STALE — delete the entry. Good news: that is the registry draining itself.`,
  );
}

const total = [...actual.values()].reduce((sum, n) => sum + n, 0);

if (problems.length > 0) {
  console.error("try-gate: FAIL\n");
  console.error(problems.join("\n\n"));
  console.error(
    `\n${problems.length} problem${problems.length === 1 ? "" : "s"}. ` +
      `${total} non-test try blocks found across ${actual.size} files.\n` +
      "The convention is not \"no try/catch\" — 74 of the 94 blocks at audit time were legitimate\n" +
      "boundary handling. It is that every try/catch earns its place with a stated reason.\n" +
      "Registry + the full rationale: scripts/try-allowlist.ts. Style rule: CODE_STYLE.md.",
  );
  process.exit(1);
}

console.log(
  `try-gate: OK — ${total} non-test try blocks across ${actual.size} files, all justified.`,
);
