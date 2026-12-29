/**
 * Pins the real area table (`scripts/e2e-areas.ts`) that `bun run e2e --changed` selects from
 * (`decisions/0199`) against the flow registry and the tracked tree:
 *
 *   - every registered flow is in at least one area, so every flow is reachable by some diff;
 *   - areas name only registered flows, and every area has one;
 *   - every glob, and every alternative inside a `{a,b}` brace, matches a tracked file, so a
 *     rename cannot leave a dead rule behind;
 *   - every tracked file is classified (an area, a first-hop import, FULL or IGNORE), so a new source file must be
 *     placed in the table in the same change that adds it. At runtime an unclassified path falls
 *     back to the full suite; this makes that fallback a red test instead of a slower run.
 *
 * Reads `git ls-files` once; no browser, no backend.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AREAS, FULL, IGNORE } from "../../scripts/e2e-areas";
import { FLOWS } from "../../scripts/e2e-flows";
import { classify, matchesAny, readFlowImports } from "../../scripts/e2e-select";

const repoRoot = resolve(import.meta.dir, "../..");
const tracked = Bun.spawnSync(["git", "ls-files"], { cwd: repoRoot }).stdout.toString().split("\n").filter(Boolean);
const flowImports = readFlowImports(repoRoot, FLOWS, new Set(tracked));

/** `a/{b,c}.ts` → `a/b.ts`, `a/c.ts`, so one dead name inside a brace is caught on its own. */
function expandBraces(glob: string): string[] {
  const m = /\{([^{}]*)\}/.exec(glob);
  if (!m) return [glob];
  return m[1]!.split(",").flatMap((alt) => expandBraces(glob.slice(0, m.index) + alt + glob.slice(m.index + m[0].length)));
}

describe("E2E area table pin — scripts/e2e-areas.ts", () => {
  test("the pin has something to guard (an empty ls-files would pass vacuously)", () => {
    expect(tracked.length).toBeGreaterThan(500);
  });

  test("every registered flow is in at least one area", () => {
    const inArea = new Set(Object.values(AREAS).flatMap((a) => a.flows));
    expect(FLOWS.filter((name) => !inArea.has(name))).toEqual([]);
  });

  test("areas name only registered flows", () => {
    const registered = new Set<string>(FLOWS);
    const stray = Object.entries(AREAS).flatMap(([area, a]) => a.flows.filter((f) => !registered.has(f)).map((f) => `${area}: ${f}`));
    expect(stray).toEqual([]);
  });

  test("every area has a flow", () => {
    expect(Object.entries(AREAS).filter(([, a]) => a.flows.length === 0).map(([area]) => area)).toEqual([]);
  });

  test("every glob alternative in AREAS, FULL and IGNORE matches a tracked file", () => {
    const globs = [...Object.entries(AREAS).flatMap(([area, a]) => a.paths.map((g) => [area, g])), ...FULL.map((g) => ["FULL", g]), ...IGNORE.map((g) => ["IGNORE", g])];
    const alternatives = globs.flatMap(([where, g]) => expandBraces(g!).map((alt) => [where, alt]));
    const dead = alternatives.filter(([, g]) => !tracked.some((path) => matchesAny(path, [g!]))).map(([where, g]) => `${where}: ${g}`);
    expect(dead).toEqual([]);
  });

  test("every tracked file is classified by an area, a flow's first-hop import, FULL or IGNORE", () => {
    const unclassified = tracked.filter((path) => classify(path, { areas: AREAS, full: FULL, ignore: IGNORE, flowImports }) === "unclassified");
    expect(unclassified).toEqual([]);
  });
});
