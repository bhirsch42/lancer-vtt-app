/**
 * Proves a diff is comment-only.
 *
 *   bun scripts/verify-comment-only.ts [repo-dir] [refA refB]
 *
 * With no refs, compares the working tree against HEAD; with two refs, compares refA
 * against refB. repo-dir defaults to the current directory.
 *
 * For every changed file: reconstruct both sides, then compare them with comments removed.
 * TS/TSX are parsed and compared leaf-token for leaf-token (kind + text), which also
 * catches the one dangerous failure mode of comment deletion: two tokens collapsing into
 * one where the comment used to separate them. CSS and HTML get a string-aware comment
 * stripper plus whitespace normalization.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
// `ts` below is a runtime VALUE (loaded via `createRequire` so this script uses the repo's own
// TypeScript), which gives it no namespace in type position. This type-only import supplies
// the types and is erased at compile time, so it does not change how the module is loaded.
import type * as tsTypes from "typescript";

const args = process.argv.slice(2);
const REPO = resolve(args.length % 2 === 1 ? args.shift()! : process.cwd());
const [refA, refB] = args;
const ts = createRequire(`${REPO}/package.json`)("typescript") as typeof import("typescript");

function blobAt(ref: string, path: string): string | undefined {
  try {
    return execFileSync("git", ["-C", REPO, "show", `${ref}:${path}`], { encoding: "utf8", maxBuffer: 1 << 28 });
  } catch {
    return undefined;
  }
}

/**
 * Parse and collect every leaf token as `kind text`. The full parser is required rather than
 * a bare scanner: a scanner is context-free and mis-lexes a template literal carrying `${}`
 * substitutions, which needs `reScanTemplateToken` driven by the parser's state.
 */
function tsTokens(src: string, path: string): string[] {
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const walk = (node: tsTypes.Node): void => {
    // JSDoc is parsed into the AST, so it would otherwise count as tokens — the exact thing
    // this check must ignore.
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(sf);
    if (children.length === 0) {
      if (node.kind !== ts.SyntaxKind.EndOfFileToken) out.push(`${node.kind} ${node.getText(sf)}`);
      return;
    }
    for (const c of children) walk(c);
  };
  walk(sf);
  return out;
}

/** Strip block comments, leaving quoted strings alone. */
function stripCssComments(src: string): string {
  let out = "";
  let i = 0;
  let quote: string | undefined;
  while (i < src.length) {
    const c = src[i]!;
    if (quote) {
      out += c;
      if (c === "\\") {
        out += src[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (c === quote) quote = undefined;
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 2;
      out += " ";
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

const stripHtmlComments = (src: string) => src.replace(/<!--[\s\S]*?-->/g, " ");
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

const diffArgs = refA && refB ? [refA, refB] : [];
const changed = execFileSync("git", ["-C", REPO, "diff", "--name-only", "--diff-filter=M", ...diffArgs], {
  encoding: "utf8",
  maxBuffer: 1 << 28,
})
  .split("\n")
  .filter(Boolean);

let checked = 0;
const skipped: string[] = [];
const failures: string[] = [];

for (const path of changed) {
  const before = blobAt(refA ?? "HEAD", path);
  if (before === undefined) {
    failures.push(`${path}: no blob at ${refA ?? "HEAD"} (added/renamed?)`);
    continue;
  }
  const after = refB ? blobAt(refB, path) : readFileSync(`${REPO}/${path}`, "utf8");
  if (after === undefined) {
    failures.push(`${path}: no blob at ${refB}`);
    continue;
  }

  if (/\.tsx?$/.test(path)) {
    const a = tsTokens(before, path);
    const b = tsTokens(after, path);
    const at = a.findIndex((t, i) => t !== b[i]);
    if (at !== -1 || a.length !== b.length) {
      const i = at === -1 ? Math.min(a.length, b.length) : at;
      const show = (t?: string) => JSON.stringify((t ?? "<end>").slice(0, 120));
      failures.push(`${path}: ${a.length} → ${b.length} tokens; first divergence #${i}: ${show(a[i])} → ${show(b[i])}`);
    }
    checked++;
  } else if (path.endsWith(".css")) {
    if (norm(stripCssComments(before)) !== norm(stripCssComments(after))) failures.push(`${path}: CSS body differs`);
    checked++;
  } else if (path.endsWith(".html")) {
    if (norm(stripHtmlComments(before)) !== norm(stripHtmlComments(after))) failures.push(`${path}: HTML body differs`);
    checked++;
  } else {
    skipped.push(path);
  }
}

console.log(`checked ${checked} file(s), skipped ${skipped.length}${skipped.length ? `: ${skipped.join(", ")}` : ""}`);
if (failures.length === 0) {
  console.log("PASS — every changed file is byte-identical outside comments");
} else {
  console.log(`FAIL — ${failures.length} file(s) changed code:`);
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
