/**
 * Unit tests for `scripts/cast-gate.ts`'s classifier, plus a pin of `scripts/cast-allowlist.ts`
 * against the repo.
 *
 * Lives in `shared/` for the reason `tryAllowlist.pin.test.ts` does: `scripts/` is in no test
 * shard, and `shared/` is in `bun run test`'s `shared+frontend+packages` shard. The classifier is
 * tested on literal source strings, so the design constraint the gate must honour — `as Combatant`
 * is the defect, `as Combatant[]` and `as Record<string, Combatant>` are not — is pinned by
 * example rather than asserted in a comment.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { type FileScan, castProblems, scanRepo, scanSource, treeOf } from "../../scripts/cast-gate";
import {
  CAST_ALLOWLIST,
  PARTIAL_COMBATANT_BUDGET,
  PARTIAL_COMBATANT_BUDGET_EXEMPT,
  PARTIAL_COMBATANT_HELPER,
  REPO_ROOT,
  castScannedFiles,
} from "../../scripts/cast-allowlist";

const forms = (src: string, file = "x.test.ts") => scanSource(file, src).casts.map((c) => c.form);
const ignoredTypes = (src: string) => scanSource("x.test.ts", src).ignored.map((i) => i.type);

describe("cast-gate classifier — what counts", () => {
  test("`as Combatant` and `as unknown as Combatant` are one site each", () => {
    expect(forms("const a = { id: 'a' } as Combatant;")).toEqual(["as"]);
    expect(forms("const a = { id: 'a' } as unknown as Combatant;")).toEqual(["as-unknown"]);
  });

  test("an `as any` hop and a parenthesized hop are the same suppression", () => {
    expect(forms("const a = x as any as Combatant;")).toEqual(["as-unknown"]);
    expect(forms("const a = (x as unknown) as Combatant;")).toEqual(["as-unknown"]);
  });

  test("the angle-bracket assertion counts in a .ts file", () => {
    expect(forms("const a = <Combatant>x;")).toEqual(["angle"]);
    expect(forms("const a = <Combatant><unknown>x;")).toEqual(["as-unknown"]);
  });

  test("a qualified or parenthesized target type still counts", () => {
    expect(forms("const a = x as D.Combatant;")).toEqual(["as"]);
    expect(forms("const a = x as (Combatant);")).toEqual(["as"]);
  });

  test("the job-2 indexed read counts (Phase 3 swaps it for `!`)", () => {
    expect(forms("const c = state.combatants['c1'] as Combatant;")).toEqual(["as"]);
  });

  test("the line reported is the line of the target type, where `rg` would find it", () => {
    const scan = scanSource("x.test.ts", "const a = {\n  id: 'a',\n} as Combatant;\n");
    expect(scan.casts).toEqual([{ line: 3, form: "as" }]);
  });

  test("a union with only undefined/null counts: it suppresses excess-property checks the same way", () => {
    expect(forms("const a = { id: 'a', save: 10 } as Combatant | undefined;")).toEqual(["as"]);
    expect(forms("const a = x as Combatant | null | undefined;")).toEqual(["as"]);
    expect(forms("const a = x as unknown as (Combatant | undefined);")).toEqual(["as-unknown"]);
  });

  test("an intersection with Combatant as a member counts", () => {
    expect(forms("const a = c as Combatant & { statuses?: unknown };")).toEqual(["as"]);
    expect(forms("const a = x as unknown as Combatant & { base: { allegiance: string } };")).toEqual(["as-unknown"]);
    expect(forms("const a = x as (Combatant & { extra: 1 }) | undefined;")).toEqual(["as"]);
  });

  test("a .tsx file parses (JSX in the same file does not confuse the walk)", () => {
    expect(forms("const el = <div>{(x as Combatant).name}</div>;", "x.test.tsx")).toEqual(["as"]);
  });
});

describe("cast-gate classifier — what deliberately does not count", () => {
  test("collection casts are ignored, not flagged (the stabilize-hud shape)", () => {
    const src = [
      "const a = x as Combatant[];",
      "const b = stack.world.resolveEncounter(E).state.combatants as Record<string, Combatant>;",
      "const c = x as readonly Combatant[];",
      "const d = x as Map<string, Combatant>;",
    ].join("\n");
    expect(forms(src)).toEqual([]);
    expect(ignoredTypes(src)).toEqual([
      "Combatant[]",
      "Record<string, Combatant>",
      "readonly Combatant[]",
      "Map<string, Combatant>",
    ]);
  });

  test("wider unions, indexed access and generics are ignored", () => {
    const src = [
      "const a = x as Combatant | Deployable;",
      "const b = x as Combatant[] | undefined;",
      "const c = x as Combatant['statuses'];",
      "const d = x as Partial<Combatant>;",
      "const e = c as (Combatant['base'] & { save?: unknown }) | undefined;",
    ].join("\n");
    expect(forms(src)).toEqual([]);
    expect(ignoredTypes(src)).toHaveLength(5);
  });

  test("a different identifier is invisible (CombatantBase, ProjectedCombatant)", () => {
    const src = "const a = x as CombatantBase; const b = y as ProjectedCombatant;";
    expect(forms(src)).toEqual([]);
    expect(ignoredTypes(src)).toEqual([]);
  });

  test("prose is invisible — comments, strings and template literals", () => {
    const src = [
      "// never write `as Combatant` here",
      "/** x as unknown as Combatant */",
      "const s = 'y as Combatant';",
      "const t = `z as Combatant`;",
    ].join("\n");
    expect(forms(src)).toEqual([]);
  });

  test("a type annotation or `satisfies` is not an assertion", () => {
    expect(forms("const a: Combatant = make(); const b = make() satisfies Combatant;")).toEqual([]);
  });

  test("the inner `as unknown` hop is not a second site", () => {
    expect(scanSource("x.test.ts", "const a = x as unknown as Combatant;").casts).toHaveLength(1);
  });
});

describe("cast-gate classifier — partialCombatant() calls", () => {
  test("calls are counted; the definition and an import are not", () => {
    const src = [
      "import { partialCombatant } from '@lancer-vtt/domain/testing';",
      "export function partialCombatant(f: unknown) { return f; }",
      "const a = partialCombatant({ id: 'a' });",
      "const b = testing.partialCombatant({ id: 'b' });",
      "const c = partialCombatantish({ id: 'c' });",
    ].join("\n");
    expect(scanSource("x.test.ts", src).partialCalls).toBe(2);
  });
});

describe("cast-gate verdict — castProblems", () => {
  const scan = (casts: number, partialCalls = 0): FileScan => ({
    casts: Array.from({ length: casts }, (_, i) => ({ line: i + 1, form: "as" as const })),
    ignored: [],
    partialCalls,
  });

  test("an allowlisted cast whose count matches is clean", () => {
    expect(castProblems(new Map([["h.ts", scan(1)]]), { allowlist: { "h.ts": ["reason"] }, budget: 8, budgetExempt: [] })).toEqual([]);
  });

  test("an unlisted file with a cast is a problem", () => {
    const p = castProblems(new Map([["f.test.ts", scan(2)]]), { allowlist: {}, budget: 8, budgetExempt: [] });
    expect(p).toHaveLength(1);
    expect(p[0]).toContain("f.test.ts");
    expect(p[0]).toContain("no allowlist entry");
  });

  test("more casts than reasons is a problem", () => {
    expect(castProblems(new Map([["h.ts", scan(2)]]), { allowlist: { "h.ts": ["one"] }, budget: 8, budgetExempt: [] })).toHaveLength(1);
  });

  test("a stale entry — the helper's cast deleted, the reason left behind — is a problem", () => {
    const p = castProblems(new Map(), { allowlist: { "h.ts": ["one"] }, budget: 8, budgetExempt: [] });
    expect(p).toHaveLength(1);
    expect(p[0]).toContain("STALE");
  });

  test("a file with only ignored collection casts is clean", () => {
    const only: FileScan = { casts: [], ignored: [{ line: 1, type: "Combatant[]" }], partialCalls: 0 };
    expect(castProblems(new Map([["f.test.ts", only]]), { allowlist: {}, budget: 8, budgetExempt: [] })).toEqual([]);
  });

  test("the budget: at the ceiling is clean, one past it is a problem, exempt files do not spend it", () => {
    const at = new Map([["a.test.ts", scan(0, 5)], ["b.test.ts", scan(0, 3)]]);
    expect(castProblems(at, { allowlist: {}, budget: 8, budgetExempt: [] })).toEqual([]);
    const over = new Map([...at, ["c.test.ts", scan(0, 1)]]);
    expect(castProblems(over, { allowlist: {}, budget: 8, budgetExempt: [] })).toHaveLength(1);
    expect(castProblems(over, { allowlist: {}, budget: 8, budgetExempt: ["c.test.ts"] })).toEqual([]);
  });

  test("treeOf buckets by the tree a Phase 3 slice sweeps", () => {
    expect(treeOf("frontend/e2e/a.e2e.ts")).toBe("frontend/e2e");
    expect(treeOf("frontend/src/lib/a.test.ts")).toBe("frontend/src");
    expect(treeOf("packages/domain/src/a.test.ts")).toBe("packages");
    expect(treeOf("backend/src/a.test.ts")).toBe("backend");
  });
});

describe("cast-gate registry pin — scripts/cast-allowlist.ts ↔ the repo", () => {
  // Collected once, here, not inside a test. Parsing every scanned file costs ~1.5s on an idle
  // box, and bun's 5s per-test timeout covers a test body but not describe-time collection: two
  // tests that each called scanRepo() timed out in full runs at load ~30-60 and passed alone.
  const files = castScannedFiles();
  const scanned = new Set(files);
  const scans = scanRepo();

  test("the discovery has something to find, tests and frontend/e2e included", () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(files.some((f) => f.startsWith("frontend/e2e/"))).toBe(true);
    expect(files.some((f) => f.endsWith(".test.ts"))).toBe(true);
  });

  test("every allowlisted file exists and is scanned", () => {
    const bad = Object.keys(CAST_ALLOWLIST).filter((f) => !existsSync(join(REPO_ROOT, f)) || !scanned.has(f));
    expect(bad).toEqual([]);
  });

  test("the helper is allowlisted for exactly its one cast, and carries it", () => {
    expect(CAST_ALLOWLIST[PARTIAL_COMBATANT_HELPER]).toHaveLength(1);
    const scan = scans.get(PARTIAL_COMBATANT_HELPER);
    expect(scan?.casts.map((c) => c.form)).toEqual(["as-unknown"]);
  });

  test("every reason is a sentence, not a label", () => {
    const thin = Object.entries(CAST_ALLOWLIST).flatMap(([f, rs]) =>
      rs.filter((r) => r.trim().length < 60).map(() => f),
    );
    expect(thin).toEqual([]);
  });

  test("no test file is allowlisted — fixtures route through partialCombatant() instead", () => {
    const tests = Object.keys(CAST_ALLOWLIST).filter((f) => /\.(test|spec|e2e)\.tsx?$/.test(f) || f.startsWith("frontend/e2e/"));
    expect(tests).toEqual([]);
  });

  test("the budget equals the landed call count, so it drains when a call is converted away", () => {
    const exempt = new Set(PARTIAL_COMBATANT_BUDGET_EXEMPT);
    const calls = [...scans.entries()].filter(([f]) => !exempt.has(f)).reduce((n, [, s]) => n + s.partialCalls, 0);
    expect(calls).toBe(PARTIAL_COMBATANT_BUDGET);
  });
});
