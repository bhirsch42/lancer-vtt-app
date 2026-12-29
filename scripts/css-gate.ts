#!/usr/bin/env bun
// The CSS parse gate — every `frontend/src/**/*.css` must parse cleanly.
//
//   bun scripts/css-gate.ts            # exit 0 clean, exit 1 with file:line:col for each problem
//
// Wired into `bun run lint` after `cast-gate`, so the `.githooks/pre-push` hook runs it.
//
// WHY. oxlint and tsc never open a `.css` file, and a browser drops a malformed rule silently. A
// comment with stray text after its `*/` (`/* note */ more words */`) turned the next rule's
// selector into garbage, the browser discarded that whole rule, and only a browser e2e flow
// noticed (friction 2026-08-14, `frontend/src/routes/home/gms-desktop.css`).
//
// HOW. lightningcss (already in the tree as vite's CSS engine, pinned as a root devDependency) with
// `errorRecovery: true`: it reports each rule it had to discard as a warning instead of throwing,
// which is exactly the set of rules a browser would drop. It accepts an unclosed `/*` (CSS allows
// a comment to run to EOF), which swallows the rest of the file, so a small scanner catches that
// case separately. This is a parse check, not a style linter: unknown properties and values pass.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { transform } from "lightningcss";

export const REPO_ROOT = join(import.meta.dir, "..");
export const CSS_GLOB = "frontend/src/**/*.css";

export type CssProblem = { file: string; line: number; column: number; message: string };

/** Position of the first `/*` that never closes, skipping quoted strings; undefined if none. */
function unclosedComment(text: string): number | undefined {
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      i += 1;
      while (i < text.length && text[i] !== ch && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
      i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) return i;
      i = end + 2;
      continue;
    }
    i += 1;
  }
  return undefined;
}

/** Every parse problem in one stylesheet's source text. */
export function checkCss(file: string, text: string): CssProblem[] {
  const { warnings } = transform({ filename: file, code: Buffer.from(text), errorRecovery: true });
  const problems: CssProblem[] = warnings.map((w) => ({
    file,
    line: w.loc.line,
    column: w.loc.column,
    message: w.message,
  }));
  const open = unclosedComment(text);
  if (open !== undefined) {
    const before = text.slice(0, open).split("\n");
    problems.push({
      file,
      line: before.length,
      column: (before.at(-1)?.length ?? 0) + 1,
      message: "unclosed comment: everything after this `/*` is ignored",
    });
  }
  return problems;
}

/** Check every gated stylesheet in the repo. */
export function scanRepo(): { files: number; problems: CssProblem[] } {
  const rels = [...new Glob(CSS_GLOB).scanSync({ cwd: REPO_ROOT })].sort();
  const problems = rels.flatMap((rel) => checkCss(rel, readFileSync(join(REPO_ROOT, rel), "utf8")));
  return { files: rels.length, problems };
}

if (import.meta.main) {
  const { files, problems } = scanRepo();
  if (problems.length > 0) {
    for (const p of problems) console.error(`${p.file}:${p.line}:${p.column}  ${p.message}`);
    console.error(`css gate: FAILED — ${problems.length} problem(s) in ${CSS_GLOB}; the browser drops the affected rule`);
    process.exit(1);
  }
  console.log(`css gate: PASSED — ${files} stylesheets parse clean`);
}
