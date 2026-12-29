/**
 * The `lvtt pack <verb>` command family: compile a content pack's TypeScript source into its
 * sidecar (`decisions/0181`). Local work only, no server.
 *
 * `pack build <packdir>` imports `<packdir>/pack.ts` (a {@link PackDefinition}) and gates its
 * entries: duplicate ids, the overlay schema, the lint error rules, and inert trigger points.
 * Any finding fails the build and nothing is written. On success it writes `<packdir>/sidecar/`
 * through `exportSidecar` (canonical JSON) and prunes overlay files it no longer produces.
 *
 * The sidecar is generated and tracked. `packBuild.pin.test.ts` rebuilds every pack in memory
 * and fails when the committed sidecar differs, so a forgotten build turns the suite red.
 */

import { readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  SEED_ENTRIES,
  FIRED_TRIGGER_POINTS,
  REGISTRY_CONSUMED_TRIGGER_POINTS,
  OVERLAY_DIR,
  exportSidecar,
  parseOverlayEntry,
  describeZodError,
  lintCorpusLocal,
  lintCorpusGlobal,
  inertTriggeredClauses,
  type LintFinding,
  type OverlayEntry,
  type PackDefinition,
  type SidecarFiles,
} from "@lancer-vtt/rules";
import type { ParsedArgs } from "./args";
import { EXIT, makeReporter } from "./report";
import { writeSidecarDir } from "./sidecar";

/** The generated sidecar, relative to the pack dir. */
export const SIDECAR_DIR = "sidecar";

export type PackBuildResult = {
  /** The sidecar bytes, keyed by path relative to the sidecar dir. Empty when `errors` is non-empty. */
  files: SidecarFiles;
  /** Every reason the build refused, one line each. */
  errors: string[];
  /** Lint warnings: printed, never fatal. */
  warnings: LintFinding[];
  entryCount: number;
};

/** Build a pack in memory: source → gates → sidecar bytes. Writes nothing. */
export async function buildPack(packDir: string): Promise<PackBuildResult> {
  const abs = resolve(packDir);
  const mod = (await import(join(abs, "pack.ts"))) as { default?: PackDefinition };
  const def = mod.default;
  if (def === undefined || !Array.isArray(def.entries)) {
    return { files: {}, errors: [`${packDir}/pack.ts must default-export definePack(...)`], warnings: [], entryCount: 0 };
  }

  const entries: readonly OverlayEntry[] = def.entries;
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) errors.push(`duplicate entry id "${entry.id}"`);
    seen.add(entry.id);

    const gate = parseOverlayEntry(entry);
    if (!gate.success) errors.push(`${entry.id}: schema: ${describeZodError(gate.error)}`);
  }
  if (errors.length > 0) return { files: {}, errors, warnings: [], entryCount: entries.length };

  // The global dead-status-read rule sees the engine intrinsics too: a pack may read a status
  // only the seed defines. Findings are reported only for this pack's own entries.
  const own = new Set(entries.map((e) => e.id));
  const findings = [...lintCorpusLocal(entries), ...lintCorpusGlobal([...SEED_ENTRIES, ...entries]).filter((f) => own.has(f.entry))];
  for (const f of findings.filter((f) => f.severity === "error")) {
    errors.push(`${f.entry} [${f.rule}] clause #${f.clause} @ ${f.locator}: ${f.message}`);
  }
  for (const t of inertTriggeredClauses(entries, FIRED_TRIGGER_POINTS, REGISTRY_CONSUMED_TRIGGER_POINTS)) {
    errors.push(`${t.entry}: clause #${t.clause} is triggered on "${t.trigger}", which never fires (inert)`);
  }
  const warnings = findings.filter((f) => f.severity === "warn");
  if (errors.length > 0) return { files: {}, errors, warnings, entryCount: entries.length };

  const files = exportSidecar(entries, def.meta);
  return { files, errors, warnings, entryCount: entries.length };
}

/** Write a built sidecar into `<packDir>/sidecar/`, deleting overlay files the build no longer produces. */
export async function writeBuiltSidecar(packDir: string, files: SidecarFiles): Promise<string[]> {
  const out = join(packDir, SIDECAR_DIR);
  await writeSidecarDir(out, files);
  const pruned: string[] = [];
  for (const name of await readdir(join(out, OVERLAY_DIR))) {
    const rel = `${OVERLAY_DIR}/${name}`;
    if (!(rel in files)) {
      await rm(join(out, rel));
      pruned.push(rel);
    }
  }
  return pruned;
}

async function vBuild(parsed: ParsedArgs, json: boolean): Promise<number> {
  const r = makeReporter(json, "pack");
  const packDir = parsed.positionals[2];
  if (packDir === undefined) return r.fail("build needs a <packdir>", EXIT.usage);
  const result = await buildPack(packDir);
  if (result.errors.length > 0) {
    return r.fail(`${packDir}: build refused (${result.errors.length}):\n  ${result.errors.join("\n  ")}`, EXIT.failed, {
      errors: result.errors,
    });
  }
  const pruned = await writeBuiltSidecar(packDir, result.files);
  r.out(
    () => {
      console.log(`lvtt pack: built ${result.entryCount} entries → ${join(packDir, SIDECAR_DIR)}`);
      for (const p of pruned) console.log(`  pruned ${p}`);
      for (const w of result.warnings) console.log(`  warn ${w.entry} [${w.rule}] clause #${w.clause} @ ${w.locator}: ${w.message}`);
    },
    { ok: true, dir: join(packDir, SIDECAR_DIR), entries: result.entryCount, pruned, warnings: result.warnings },
  );
  return EXIT.ok;
}

export const PACK_HELP = `lvtt pack — compile a content pack's TypeScript source into its sidecar (local)

  pack build <packdir> [--json]    Build <packdir>/sidecar from <packdir>/pack.ts

build imports <packdir>/pack.ts (default export: definePack(...) from @lancer-vtt/rules), which
lists every entry module under entries/. It refuses, writing nothing,
on a duplicate id, a schema rejection, a lint error, or a triggered clause on a point that never
fires. Otherwise it writes manifest.json + overlay/*.json in canonical form and deletes overlay
files it no longer produces. Lint warnings print but don't fail.

The sidecar is generated: never hand-edit it. A test rebuilds every pack and fails when the
committed sidecar is stale.

Exit codes: 0 built, 1 refused, 2 usage.`;

/** Dispatch `lvtt pack <verb>`. An escaped error becomes exit 1 in `index.ts`'s subsystem loop. */
export async function runPack(parsed: ParsedArgs, json: boolean): Promise<number> {
  const r = makeReporter(json, "pack");
  const verb = parsed.positionals[1];
  if (verb !== "build") return r.fail(`unknown pack verb "${verb ?? ""}" — run \`lvtt pack --help\``, EXIT.usage);
  return vBuild(parsed, json);
}
