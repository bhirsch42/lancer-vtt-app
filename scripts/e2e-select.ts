// Turns a diff into the e2e flows worth running mid-build (`bun run e2e --changed`,
// `decisions/0199`). Selection is the union of three sources:
//
//   - the area table (`./e2e-areas`): a changed path matching an area's globs selects its flows;
//   - changed flow files: `frontend/e2e/<name>.e2e.ts` selects `<name>`;
//   - first-hop imports: a flow whose own relative `import` lines resolve to a changed file.
//
// PRECEDENCE: a unit test (`*.test.ts(x)`) or a doc (`*.md`) selects nothing. Otherwise a path
// matching the FULL list sends the diff to the full suite, whatever else it matches. IGNORE applies
// only to a path nothing else claims. A path matched by nothing is unclassified, and it also sends
// the diff to the full suite, named, so a gap in the table costs a slower run, not a silent miss.
//
// `selectFlows` is pure: `scripts/e2e.ts` reads the diff and hands it in, with the flow imports
// from `readFlowImports` (the one filesystem read here). Unit-tested at
// `frontend/e2e/e2eSelect.pin.test.ts`.

import { readFileSync } from "node:fs";
import { join, posix } from "node:path";

/** A `fallback` area claims a path only when no other area and no first-hop import does. */
export type Area = { paths: string[]; flows: string[]; fallback?: boolean };

export type SelectOptions = {
  areas: Record<string, Area>;
  full: string[];
  ignore: string[];
  /** The registry (`FLOWS`); anything selected outside it is dropped. */
  flows: readonly string[];
  /** Flow name → the repo-relative files its own relative imports resolve to. */
  flowImports: Record<string, string[]>;
};

export type Selection = {
  full: { rule: "FULL list" | "unclassified"; path: string } | null;
  flows: { name: string; reasons: string[] }[];
  unclassified: string[];
};

const FLOW_FILE = /^frontend\/e2e\/([^/]+)\.e2e\.ts$/;
/** Unit tests and docs run in no flow, so they select nothing, even under a FULL or area glob. */
const INERT = /\.(test\.tsx?|md)$/;

const globCache = new Map<string, Bun.Glob>();
export function matchesAny(path: string, globs: readonly string[]): string | undefined {
  return globs.find((g) => {
    let glob = globCache.get(g);
    if (!glob) globCache.set(g, (glob = new Bun.Glob(g)));
    return glob.match(path);
  });
}

/** How the table sees one path. */
export function classify(path: string, opts: Omit<SelectOptions, "flows">): "full" | "flow" | "area" | "import" | "ignore" | "unclassified" {
  if (INERT.test(path)) return "ignore";
  if (matchesAny(path, opts.full)) return "full";
  if (FLOW_FILE.test(path)) return "flow";
  if (Object.values(opts.areas).some((a) => matchesAny(path, a.paths))) return "area";
  if (Object.values(opts.flowImports).some((files) => files.includes(path))) return "import";
  if (matchesAny(path, opts.ignore)) return "ignore";
  return "unclassified";
}

export function selectFlows(changedPaths: readonly string[], opts: SelectOptions): Selection {
  const registered = new Set(opts.flows);
  const reasons = new Map<string, string[]>();
  const add = (name: string, reason: string) => {
    if (!registered.has(name)) return;
    const list = reasons.get(name) ?? [];
    list.push(reason);
    reasons.set(name, list);
  };
  const importers = new Map<string, string[]>();
  for (const [flow, files] of Object.entries(opts.flowImports)) {
    for (const file of files) importers.set(file, [...(importers.get(file) ?? []), flow]);
  }

  let full: Selection["full"] = null;
  const unclassified: string[] = [];
  for (const path of changedPaths) {
    if (INERT.test(path)) continue;
    if (matchesAny(path, opts.full)) {
      full ??= { rule: "FULL list", path };
      continue;
    }
    let claimed = false;
    const flowFile = FLOW_FILE.exec(path);
    if (flowFile) {
      add(flowFile[1]!, `changed flow ← ${path}`);
      claimed = true;
    }
    const claimBy = (fallback: boolean) => {
      for (const [area, a] of Object.entries(opts.areas)) {
        if (!!a.fallback !== fallback || !matchesAny(path, a.paths)) continue;
        for (const flow of a.flows) add(flow, `area ${area} ← ${path}`);
        claimed = true;
      }
    };
    claimBy(false);
    for (const flow of importers.get(path) ?? []) {
      add(flow, `imports ${path}`);
      claimed = true;
    }
    if (!claimed) claimBy(true);
    if (!claimed && !matchesAny(path, opts.ignore)) unclassified.push(path);
  }
  if (!full && unclassified.length > 0) full = { rule: "unclassified", path: unclassified[0]! };

  return {
    full,
    flows: opts.flows.filter((name) => reasons.has(name)).map((name) => ({ name, reasons: reasons.get(name)! })),
    unclassified,
  };
}

/** The specifiers of a source file's own relative imports and re-exports (`./x`, `../y`). */
export function parseRelativeImports(source: string): string[] {
  const specs = new Set<string>();
  for (const m of source.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["'](\.{1,2}\/[^"']+)["']|^\s*import\s*["'](\.{1,2}\/[^"']+)["']/gm)) {
    specs.add((m[1] ?? m[2])!);
  }
  return [...specs];
}

const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];
/** A package barrel: a first hop through one would reach every flow, so it is never followed. */
const BARREL = /^packages\/[^/]+\/src\/index\.tsx?$/;

/**
 * Resolve one flow's relative import specifiers to repo-relative files. `fromFile` is the flow's
 * repo-relative path; `exists` answers for repo-relative paths. Unresolvable specifiers and
 * package barrels are dropped.
 */
export function resolveImports(fromFile: string, specs: readonly string[], exists: (path: string) => boolean): string[] {
  const out: string[] = [];
  for (const spec of specs) {
    const base = posix.normalize(posix.join(posix.dirname(fromFile), spec));
    const hit = EXTENSIONS.map((ext) => base + ext).find((p) => exists(p));
    if (hit && !BARREL.test(hit)) out.push(hit);
  }
  return out;
}

/** Each flow's first-hop imports, read from `frontend/e2e/<flow>.e2e.ts`. `tracked` is `git ls-files`. */
export function readFlowImports(repoRoot: string, flows: readonly string[], tracked: ReadonlySet<string>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const flow of flows) {
    const file = `frontend/e2e/${flow}.e2e.ts`;
    if (!tracked.has(file)) continue; // `flowRegistry.pin.test.ts` owns the missing-file failure
    out[flow] = resolveImports(file, parseRelativeImports(readFileSync(join(repoRoot, file), "utf8")), (p) => tracked.has(p));
  }
  return out;
}
