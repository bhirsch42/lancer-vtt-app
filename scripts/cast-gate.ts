#!/usr/bin/env bun
// The `as Combatant` gate — every type assertion to bare `Combatant` must be the one allowlisted
// cast inside `partialCombatant()`, and `partialCombatant(` calls stay under a pinned budget.
//
//   bun scripts/cast-gate.ts            # the gate: exit 0 clean, exit 1 with the problems
//   bun scripts/cast-gate.ts --report   # per-file and per-tree census, then exit 0
//
// Wired into `bun run lint` after `try-gate`, which the `.githooks/pre-push` hook runs, so a new
// bare `as Combatant` or a budget overrun cannot leave the machine. Built by
// `projects/combatant-cast-suppression.md` (it landed report-only, then enforcing once the sweep
// reached zero).
//
// Counting is by TypeScript AST (`AsExpression` / `TypeAssertion`), never by regex, for the same
// reasons as `try-gate`: a regex counts prose, and it cannot tell `as Combatant` from
// `as Combatant[]` without a lookahead that is one refactor from wrong. What counts and what
// deliberately does not is documented at the top of `scripts/cast-allowlist.ts`.
//
// The classifier is exported and the runner is guarded on `import.meta.main`, so
// `shared/src/castGate.test.ts` can unit-test the classification on literal source strings.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import {
  CAST_ALLOWLIST,
  PARTIAL_COMBATANT_BUDGET,
  PARTIAL_COMBATANT_BUDGET_EXEMPT,
  REPO_ROOT,
  castScannedFiles,
} from "./cast-allowlist";

/** `as Combatant`, `as unknown as Combatant` (or `as any as`), and `<Combatant>x`. */
export type CastForm = "as" | "as-unknown" | "angle";

export type CastSite = { line: number; form: CastForm };

export type FileScan = {
  /** Assertions to bare `Combatant` — what the gate fails on. */
  casts: CastSite[];
  /** Assertions to a type that mentions `Combatant` but is not bare (`Combatant[]`, …). */
  ignored: { line: number; type: string }[];
  /** `partialCombatant(…)` call expressions. */
  partialCalls: number;
};

const COMBATANT = "Combatant";

function stripParenType(t: ts.TypeNode): ts.TypeNode {
  let cur = t;
  while (ts.isParenthesizedTypeNode(cur)) cur = cur.type;
  return cur;
}

function stripParenExpr(e: ts.Expression): ts.Expression {
  let cur = e;
  while (ts.isParenthesizedExpression(cur)) cur = cur.expression;
  return cur;
}

function refName(name: ts.EntityName): string {
  return ts.isIdentifier(name) ? name.text : name.right.text;
}

/** True when the type node is exactly `Combatant` (or `X.Combatant`), with no type arguments. */
function isBareRef(type: ts.TypeNode): boolean {
  const t = stripParenType(type);
  return ts.isTypeReferenceNode(t) && t.typeArguments === undefined && refName(t.typeName) === COMBATANT;
}

function isNullish(type: ts.TypeNode): boolean {
  const t = stripParenType(type);
  if (t.kind === ts.SyntaxKind.UndefinedKeyword) return true;
  return ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword;
}

/**
 * True when asserting to this type suppresses excess-property checking on a `Combatant` exactly
 * as `as Combatant` does: bare `Combatant`; a union of such a type with only `undefined`/`null`
 * (`Combatant | undefined`); or an intersection with such a type as a member
 * (`Combatant & { statuses?: unknown }`). Every other mention — `Combatant[]`, `Record<…>`,
 * `Combatant["x"]`, `Partial<Combatant>`, `Combatant | Other` — is not.
 */
export function isBareCombatant(type: ts.TypeNode): boolean {
  const t = stripParenType(type);
  if (isBareRef(t)) return true;
  if (ts.isUnionTypeNode(t)) {
    const rest = t.types.filter((m) => !isNullish(m));
    return rest.length > 0 && rest.every(isBareCombatant);
  }
  if (ts.isIntersectionTypeNode(t)) return t.types.some(isBareCombatant);
  return false;
}

/** True when a `Combatant` type reference appears anywhere inside the type node. */
function mentionsCombatant(type: ts.TypeNode): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isTypeReferenceNode(n) && refName(n.typeName) === COMBATANT) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(type);
  return found;
}

/** `x as unknown` / `x as any` — the hop in `x as unknown as Combatant`. */
function isTopTypeHop(e: ts.Expression): boolean {
  const inner = stripParenExpr(e);
  if (!ts.isAsExpression(inner) && !ts.isTypeAssertionExpression(inner)) return false;
  const k = stripParenType(inner.type).kind;
  return k === ts.SyntaxKind.UnknownKeyword || k === ts.SyntaxKind.AnyKeyword;
}

function isPartialCombatantCall(n: ts.CallExpression): boolean {
  const callee = n.expression;
  if (ts.isIdentifier(callee)) return callee.text === "partialCombatant";
  return ts.isPropertyAccessExpression(callee) && callee.name.text === "partialCombatant";
}

/** Classify every assertion and helper call in one source text. Pure; no filesystem. */
export function scanSource(fileName: string, text: string): FileScan {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ false,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const scan: FileScan = { casts: [], ignored: [], partialCalls: 0 };
  const lineOf = (n: ts.Node): number =>
    source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;

  const visit = (node: ts.Node): void => {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      if (isBareCombatant(node.type)) {
        const form: CastForm = isTopTypeHop(node.expression)
          ? "as-unknown"
          : ts.isAsExpression(node)
            ? "as"
            : "angle";
        scan.casts.push({ line: lineOf(node.type), form });
      } else if (mentionsCombatant(node.type)) {
        scan.ignored.push({ line: lineOf(node.type), type: node.type.getText(source) });
      }
    } else if (ts.isCallExpression(node) && isPartialCombatantCall(node)) {
      scan.partialCalls += 1;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return scan;
}

/** Scan every file under the gate's roots; only files with something to report are kept. */
export function scanRepo(): Map<string, FileScan> {
  const out = new Map<string, FileScan>();
  for (const rel of castScannedFiles()) {
    const scan = scanSource(rel, readFileSync(join(REPO_ROOT, rel), "utf8"));
    if (scan.casts.length > 0 || scan.ignored.length > 0 || scan.partialCalls > 0) out.set(rel, scan);
  }
  return out;
}

/** What the verdict is measured against; the default is the real registry. */
export type CastRegistry = {
  allowlist: Record<string, string[]>;
  budget: number;
  budgetExempt: readonly string[];
};

const REGISTRY: CastRegistry = {
  allowlist: CAST_ALLOWLIST,
  budget: PARTIAL_COMBATANT_BUDGET,
  budgetExempt: PARTIAL_COMBATANT_BUDGET_EXEMPT,
};

/** The gate's verdict: one human-readable problem per violation. Empty means clean. */
export function castProblems(
  scans: ReadonlyMap<string, FileScan>,
  { allowlist, budget, budgetExempt }: CastRegistry = REGISTRY,
): string[] {
  const problems: string[] = [];
  const files = [...scans.keys()].sort();
  for (const file of files) {
    const n = scans.get(file)?.casts.length ?? 0;
    if (n === 0) continue;
    const reasons = allowlist[file];
    if (reasons === undefined) {
      problems.push(
        `  ${file}\n      has ${n} bare \`Combatant\` assertion${n === 1 ? "" : "s"} and no allowlist entry.\n` +
          "      Build the complete fixture, use `!` for an indexed read, or `partialCombatant()` for a\n" +
          "      fixture that deliberately omits fields the test never reads.",
      );
    } else if (n > reasons.length) {
      problems.push(`  ${file}\n      has ${n} bare \`Combatant\` assertions; the allowlist justifies ${reasons.length}.`);
    }
  }
  for (const file of Object.keys(allowlist).sort()) {
    const n = scans.get(file)?.casts.length ?? 0;
    if (n < (allowlist[file]?.length ?? 0)) {
      problems.push(
        `  ${file}\n      has ${n} bare \`Combatant\` assertion${n === 1 ? "" : "s"}; the allowlist justifies ${allowlist[file]?.length}.\n` +
          "      STALE — trim or delete the entry.",
      );
    }
  }
  const exempt = new Set(budgetExempt);
  const calls = files.filter((f) => !exempt.has(f)).reduce((s, f) => s + (scans.get(f)?.partialCalls ?? 0), 0);
  if (calls > budget) {
    problems.push(
      `  partialCombatant() is called ${calls} times; the budget is ${budget}.\n` +
        "      It is for fixtures that deliberately omit unread fields, not a general escape hatch —\n" +
        "      see its doc comment in packages/domain/src/testing/partialCombatant.ts.",
    );
  }
  return problems;
}

/** Census bucket for the report: the tree a Phase 3 slice would sweep. */
export function treeOf(file: string): string {
  const [top, second] = file.split("/");
  if (top === "frontend") return second === "src" || second === "e2e" ? `frontend/${second}` : "frontend/other";
  return top ?? file;
}

const isTest = (f: string): boolean =>
  /\.(test|spec|e2e)\.tsx?$/.test(f) || f.startsWith("frontend/e2e/");

function printReport(scans: Map<string, FileScan>): void {
  const rows = [...scans.entries()]
    .filter(([, s]) => s.casts.length > 0)
    .sort(([a, x], [b, y]) => y.casts.length - x.casts.length || a.localeCompare(b));
  const count = (s: FileScan, f: CastForm): number => s.casts.filter((c) => c.form === f).length;

  console.log("total\tas\tunknown\tangle\tfile");
  for (const [file, s] of rows) {
    console.log(`${s.casts.length}\t${count(s, "as")}\t${count(s, "as-unknown")}\t${count(s, "angle")}\t${file}`);
  }

  const trees = new Map<string, { files: number; as: number; unknown: number; angle: number }>();
  for (const [file, s] of rows) {
    const t = trees.get(treeOf(file)) ?? { files: 0, as: 0, unknown: 0, angle: 0 };
    t.files += 1;
    t.as += count(s, "as");
    t.unknown += count(s, "as-unknown");
    t.angle += count(s, "angle");
    trees.set(treeOf(file), t);
  }
  console.log("\nper tree\ttotal\tas\tunknown\tangle\tfiles");
  for (const [tree, t] of [...trees.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`${tree}\t${t.as + t.unknown + t.angle}\t${t.as}\t${t.unknown}\t${t.angle}\t${t.files}`);
  }

  const total = rows.reduce((n, [, s]) => n + s.casts.length, 0);
  const inTests = rows.filter(([f]) => isTest(f)).reduce((n, [, s]) => n + s.casts.length, 0);
  console.log(
    `\n${total} bare \`Combatant\` assertions across ${rows.length} files ` +
      `(${inTests} in test code, ${total - inTests} in non-test code).`,
  );

  const ignored = new Map<string, number>();
  for (const s of scans.values()) for (const i of s.ignored) ignored.set(i.type, (ignored.get(i.type) ?? 0) + 1);
  const ignoredTotal = [...ignored.values()].reduce((a, b) => a + b, 0);
  console.log(`\nignored — mentions Combatant, not bare (${ignoredTotal}):`);
  for (const [type, n] of [...ignored.entries()].sort(([, a], [, b]) => b - a)) console.log(`  ${n}\t${type}`);

  const exempt = new Set(PARTIAL_COMBATANT_BUDGET_EXEMPT);
  const calls = [...scans.entries()].filter(([f]) => !exempt.has(f)).reduce((n, [, s]) => n + s.partialCalls, 0);
  console.log(`\npartialCombatant() calls: ${calls} of a budget of ${PARTIAL_COMBATANT_BUDGET}.`);
}

if (import.meta.main) {
  const scans = scanRepo();
  if (process.argv.includes("--report")) {
    printReport(scans);
    const problems = castProblems(scans);
    console.log(`\ncast-gate: the gate reports ${problems.length} problem${problems.length === 1 ? "" : "s"}.`);
    process.exit(0);
  }
  const problems = castProblems(scans);
  if (problems.length === 0) {
    console.log("cast-gate: OK — no bare `Combatant` assertion outside the allowlist; helper budget held.");
    process.exit(0);
  }
  console.error("cast-gate: FAIL\n");
  console.error(problems.join("\n\n"));
  console.error(`\n${problems.length} problem${problems.length === 1 ? "" : "s"}. Registry + rationale: scripts/cast-allowlist.ts.`);
  process.exit(1);
}
