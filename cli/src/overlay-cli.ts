/**
 * The `lvtt overlay <verb>` command family: a **local** driver over the effect overlay and the
 * sidecar pack format. Unlike `encounter` (a server-authoritative ws room) this is pure local
 * work — no websocket, no game state. Authoring is not here: a pack's sidecar is built from its
 * entry sources by `lvtt pack build` (`pack-cli.ts`).
 *
 * Verbs:
 *   - **`coverage`** — the two-column gap report: classifies each authored clause into a
 *     coverage tier and lists the gaps (unmet atoms vs unmet steps). Also prints the
 *     hand-curated **built-ins ledger** and the **INERT** bucket — engine-owned rules the overlay
 *     is blind to, and authored effects bound to a trigger point that never fires, reported
 *     distinctly so neither is mistaken for coverage.
 *     Defaults to `SEED_ENTRIES` alone (engine intrinsics); `--pack <dir>` widens it to
 *     `SEED_ENTRIES ∪` that sidecar's own entries — the same union `WorldRooms.boot` composes for
 *     a live world, so `--pack packs/core-rulebook/sidecar` reports what's actually resolvable in
 *     play, not just the intrinsic-only default.
 *   - **`gaps`** — the compendium → overlay census: classifies every compendium entity the editor
 *     offers through `mechanizationDetail` and lists the unmechanized ones.
 *   - **`export`** — write the seed overlay corpus out as a **deterministic sidecar pack**: a
 *     `manifest.json` + one `overlay/<slug>.json` per entity. Re-exporting unchanged input is
 *     byte-identical.
 *   - **`validate`** — run the **overlay-layer missing-content gate** over a sidecar against
 *     the loaded compendium: an entry id no pack provides (and not engine-intrinsic) is reported
 *     loudly. Exit 1 when any id is missing.
 *   - **`lint`** — run the v1 local lint rules over ONE bare `{ id, effects }` entry file (a
 *     compiled `sidecar/overlay/<slug>.json`), print the findings + the honesty line (which global
 *     rules did NOT run), and exit non-zero on any error-severity finding. `lvtt pack build` runs
 *     the whole lint over the whole pack; this is the one-file front.
 */

import { readFile } from "node:fs/promises";
import type { Compendium } from "@lancer-vtt/compendium";
import {
  SEED_ENTRIES,
  SEED_OVERLAY,
  coverageReport,
  renderCoverage,
  exportSidecar,
  parseSidecar,
  loadSidecarChain,
  mergeOverlays,
  validateSidecarContent,
  BUILTINS_LEDGER,
  renderBuiltinsLedger,
  inertTriggeredClauses,
  renderInertTriggers,
  FIRED_TRIGGER_POINTS,
  REGISTRY_CONSUMED_TRIGGER_POINTS,
  parseOverlayEntry,
  lintEntryLocal,
  mechanizationDetail,
  type OverlayEntry,
  type LintFinding,
  type LoadedOverlay,
  type MechanizationVerdict,
} from "@lancer-vtt/rules";
import { hasFlag, optionValue } from "./args";
import type { ParsedArgs } from "./args";
import { EXIT, makeReporter } from "./report";
import { readSidecarDir, writeSidecarDir } from "./sidecar";
import { buildCompendium, loadWorldPacks, resolvePacksDir } from "./roster";
import { errorMessage } from "@lancer-vtt/shared";

type OverlayCtx = {
  parsed: ParsedArgs;
  json: boolean;
  env: Record<string, string | undefined>;
};

/**
 * `lvtt overlay coverage [--pack <dir>]` — build + render the coverage report over the intrinsic
 * seed overlay, alongside the hand-curated **built-ins ledger** and the **INERT** bucket.
 * Static analysis, so no game/ws (a `--pack` read is local disk, not a compendium/ws call).
 * `--json` → the typed structs; otherwise the human summary: the two-column gap report, then the
 * built-ins ledger, then INERT — its own labeled section so an authored `triggered` effect bound
 * to a never-firing trigger point can't be mistaken for one of the mechanized/advisory/manual
 * tiers above it.
 *
 * `--pack <dir>` widens the analysis from `SEED_ENTRIES` alone (engine intrinsics only) to
 * `SEED_ENTRIES ∪ <the sidecar's own entries>` — the same union the live boot path composes
 * (`WorldRooms.boot`'s `mergeOverlays(SEED_OVERLAY, loadSidecarChain(...))`), so the report
 * reflects what a booted world with that sidecar installed actually resolves. Omitted, the report
 * stays intrinsics-only.
 * `<dir>` must be a **compiled sidecar** (produced by `lvtt pack build` or `export`, e.g.
 * `packs/core-rulebook/sidecar`) — NOT the pack's `entries/` source dir, which `readSidecarDir`
 * does not read; pointing coverage at `entries/` silently reports intrinsics-only.
 */
async function vCoverage(ctx: OverlayCtx): Promise<number> {
  const packDir = optionValue(ctx.parsed, "pack");
  let entries: readonly OverlayEntry[] = SEED_ENTRIES;
  if (packDir !== undefined) {
    const { entries: sidecarEntries, rejected } = parseSidecar(await readSidecarDir(packDir));
    // `coverage` is a READ-only analysis report over an already-shipped pack, not the build
    // path — so a schema rejection here is surfaced as a visible warning (the coverage
    // numbers below silently exclude the rejected entry either way) rather than failing the
    // command; `lvtt overlay validate` is the fatal gate for this.
    for (const rj of rejected) {
      console.error(`lvtt overlay: WARNING — "${packDir}" entry "${rj.id}" failed the schema gate and is excluded from this report: ${rj.reason}`);
    }
    entries = [...SEED_ENTRIES, ...sidecarEntries];
  }
  const report = coverageReport(entries);
  const inert = inertTriggeredClauses(entries, FIRED_TRIGGER_POINTS, REGISTRY_CONSUMED_TRIGGER_POINTS);
  if (ctx.json) {
    console.log(JSON.stringify({ ok: true, report, builtinsLedger: BUILTINS_LEDGER, inert, pack: packDir ?? null }));
  } else {
    if (packDir !== undefined) console.log(`lvtt overlay: coverage over SEED_ENTRIES ∪ ${packDir} (${SEED_ENTRIES.length} intrinsic + ${entries.length - SEED_ENTRIES.length} pack)`);
    console.log(renderCoverage(report, { verbose: hasFlag(ctx.parsed, "verbose") }));
    console.log("");
    console.log(renderBuiltinsLedger(BUILTINS_LEDGER));
    console.log("");
    console.log(renderInertTriggers(inert));
  }
  return EXIT.ok;
}

/**
 * `lvtt overlay export --out <dir> [--id <id>] [--enriches <lcpId>]` — write the seed corpus as
 * a deterministic sidecar pack. The export is byte-identical across runs, so a regenerate is a
 * clean no-op diff.
 */
async function vExport(ctx: OverlayCtx): Promise<number> {
  const r = makeReporter(ctx.json, "overlay");
  const out = optionValue(ctx.parsed, "out");
  if (out === undefined) return r.fail("export needs --out <dir>", EXIT.usage);
  const id = optionValue(ctx.parsed, "id") ?? "seed";
  const enriches = optionValue(ctx.parsed, "enriches") ?? "core";
  const files = exportSidecar(SEED_ENTRIES, { id, enriches });
  await writeSidecarDir(out, files);
  const entryCount = Object.keys(files).length - 1; // minus manifest.json
  r.out(
    () => console.log(`lvtt overlay: exported ${entryCount} overlay entries → ${out} (id=${id}, enriches=${enriches})`),
    { ok: true, dir: out, id, enriches, entries: entryCount },
  );
  return EXIT.ok;
}

/**
 * `lvtt overlay validate <dir> [--packs <dir>]` — run the overlay-layer missing-content gate over
 * a sidecar against the loaded compendium (core + world packs). Reports each entry id that no
 * pack provides (and is not an engine-intrinsic status/action/talent-rank). Exit 1 when any id is
 * missing — the loud gate.
 *
 * **Also reports any per-entry SCHEMA rejection** (`ParsedSidecar.rejected`) as an equally-fatal
 * finding. This is `validate`'s whole job — "is this pack safe to ship" — so it would be a real
 * gap for it to say ✓ over a pack that boot would silently drop an entry from. Unlike boot/the
 * browser (which log-and-carry-on, because they're loading an ALREADY-shipped pack), `validate`
 * is a pre-ship gate: it reports every rejected id + reason and fails loudly, same posture as the
 * missing-content list below.
 *
 * ── STRICT HERE, PER-ENTRY AT BOOT — AND THAT ASYMMETRY IS DELIBERATE (D7) ──
 *
 * `decisions/0135`'s 2026-09-03 amendment made an unresolvable id a **per-entry skip at boot**:
 * the server logs it, drops that one entry, loads its siblings, and reports the whole outcome on
 * `WorldRooms.sidecarLoadReport` / `lvtt world sidecars`. **This verb did NOT follow it, and must
 * not.** The two answer different questions:
 *
 *   - `validate` asks **"is this PACK safe to ship?"** An unresolvable id here means the pack
 *     references content the compendium it will ship against does not have — a shipping mistake,
 *     caught before it leaves. Exit 1.
 *   - Boot asks **"can this WORLD come up?"** An unresolvable id there usually means the operator
 *     has not bought that `.lcp`, which is a legitimate configuration, not a defect in anything.
 *     Refusing to boot over it would take the other 146 entries down with it — the incident the
 *     amendment exists to fix.
 *
 * **A world is not a pack.** Keep this gate strict; if a caller wants the tolerant reading, they
 * want the boot-time report, not a looser `validate`. The one thing to watch is the DEFAULT
 * compendium: `resolvePacksDir(undefined, env)` falls back to core + Long Rim only, so validating
 * a sidecar that keys a purchased pack's ids needs `--packs <dir>` pointed at a dir holding it
 * (`scripts/deploy.sh` passes `packages/compendium/test/fixtures` for exactly this reason). A
 * failure there is this gate working — the fix is to supply the pack, never to loosen the gate.
 */
async function vValidate(ctx: OverlayCtx): Promise<number> {
  const r = makeReporter(ctx.json, "overlay");
  const dir = ctx.parsed.positionals[2];
  if (dir === undefined) return r.fail("validate needs a positional <dir> (the sidecar dir) — e.g. lvtt overlay validate packs/core-rulebook/sidecar; --pack is not read by validate", EXIT.usage);
  const files = await readSidecarDir(dir);
  const { entries, rejected } = parseSidecar(files);
  const packsDir = resolvePacksDir(optionValue(ctx.parsed, "packs"), ctx.env);
  const compendium = buildCompendium(await loadWorldPacks(packsDir));
  const missing = validateSidecarContent(entries, compendium);
  if (missing.length === 0 && rejected.length === 0) {
    r.out(
      () => console.log(`lvtt overlay: all ${entries.length} entries resolve against the compendium ✓`),
      { ok: true, entries: entries.length, missing: [], rejected: [] },
    );
    return EXIT.ok;
  }
  const messages: string[] = [];
  if (rejected.length > 0) {
    messages.push(
      `${rejected.length} entr${rejected.length === 1 ? "y" : "ies"} failed the schema gate (would be silently dropped at boot):\n` +
        rejected.map((rj) => `  - "${rj.id}": ${rj.reason}`).join("\n"),
    );
  }
  if (missing.length > 0) {
    messages.push(
      `${missing.length} of ${entries.length} entries reference content no loaded pack provides:\n` +
        missing.map((m) => `  - "${m.id}": ${m.reason}`).join("\n"),
    );
  }
  return r.fail(messages.join("\n\n"), EXIT.failed, { missing, rejected });
}

/**
 * The compendium-entity id surface `gaps` classifies — **seven categories**: talent ranks, mech
 * systems, mech weapons, weapon tags, pilot gear, core bonuses, and mods. Talent ranks are
 * `t_<slug>:<rank>`, one id per rank the talent's `ranks[]` array DEFINES (rank 1..N), not just
 * the ranks a pilot happens to hold — `gaps` is a corpus-wide census, not a per-pilot view
 * (that's `roster show --pack`). **Mods (`wm_*`) are walked deliberately even though {@link
 * reachabilityKindOf} can't classify them** — that's the `unclassified-kind` basis, which exists
 * so this bucket is counted and named rather than silently absorbed into `nothing-to-mechanize`.
 * **Frame ids are NOT walked** — they sit outside the "entities the editor actually offers as
 * buildable content" corpus (a frame is the base chassis, picked once, not a
 * talent/system/weapon/gear/bonus/mod an authoring gap could hide inside); frame-id
 * classification is covered at the unit tier by `mechanizationCensus.pin.test.ts`.
 */
function compendiumGapSurface(compendium: Compendium): string[] {
  const ids: string[] = [];
  for (const s of compendium.list("system")) ids.push(s.id);
  for (const w of compendium.list("weapon")) ids.push(w.id);
  for (const t of compendium.list("tag")) ids.push(t.id);
  for (const cb of compendium.list("core_bonus")) ids.push(cb.id);
  for (const pg of compendium.list("pilot_gear")) ids.push(pg.id);
  for (const m of compendium.list("mod")) ids.push(m.id);
  for (const t of compendium.list("talent")) {
    t.ranks.forEach((_, i) => ids.push(`${t.id}:${i + 1}`));
  }
  return ids;
}

/**
 * `lvtt overlay gaps [--pack <sidecar>] [--packs <dir>]` — the **compendium → overlay**
 * diagnostic: the exact mirror image of `validate` (which walks overlay → compendium — "an entry
 * id no pack provides"). This walks the OTHER direction over {@link compendiumGapSurface} —
 * every compendium entity the editor actually offers — classifying each through {@link
 * mechanizationDetail}, the classifier this verb ONLY exposes and never re-derives (see
 * `mechanization.ts`'s module doc for the four-verdict derivation this prints).
 *
 * **The `unclassified-kind` basis is reported as its OWN census line, never folded into
 * `nothing-to-mechanize`'s count** (also carried in `mechanization.ts`'s `MechanizationBasis`
 * doc): a `wm_*` weapon mod (and any other id {@link reachabilityKindOf} can't classify) lands
 * the verdict `nothing-to-mechanize` for the CONSERVATIVE-default reason ("nobody classified
 * this"), not the positive reason ("provably nothing to author") — counting it alongside the
 * genuinely-cleared entities would misreport it as checked-and-clean.
 *
 * `--pack <sidecar>` widens the overlay from `SEED_OVERLAY` alone to `SEED_OVERLAY ∪` that
 * sidecar's own entries — the same union `WorldRooms.boot`/the frontend compose for a live
 * world (`vCoverage`'s own `--pack` doc). **Omitted, the census runs intrinsics-only**, which
 * reports nearly the entire corpus as `unmechanized` — unlike `coverage`'s intrinsics-only
 * default (a meaningful reading on its own), this verb's whole point is measuring against a
 * real shipped pack, so the human output says so explicitly when `--pack` is absent.
 * `--packs <dir>` is the SEPARATE GM world-packs dir (`vValidate`'s own flag, `resolvePacksDir`'s
 * convention) the COMPENDIUM itself builds from — omitted, core + Long Rim only.
 */
async function vGaps(ctx: OverlayCtx): Promise<number> {
  const r = makeReporter(ctx.json, "overlay");
  const packDir = optionValue(ctx.parsed, "pack");
  const packsDir = resolvePacksDir(optionValue(ctx.parsed, "packs"), ctx.env);
  const compendium = buildCompendium(await loadWorldPacks(packsDir));

  let overlay: LoadedOverlay = SEED_OVERLAY;
  if (packDir !== undefined) {
    const parsedSidecar = parseSidecar(await readSidecarDir(packDir));
    // Read-only analysis over an already-shipped pack (`vCoverage`'s own posture) — a schema
    // rejection is a visible warning, not a fatal gate; `validate` is the fatal gate for this pack.
    for (const rj of parsedSidecar.rejected) {
      console.error(`lvtt overlay: WARNING — "${packDir}" entry "${rj.id}" failed the schema gate and is excluded from this census: ${rj.reason}`);
    }
    overlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsedSidecar]));
  }

  const ids = compendiumGapSurface(compendium);
  const details = ids.map((entryId) => ({ entryId, ...mechanizationDetail({ entryId, compendium, overlay }) }));

  const counts: Record<MechanizationVerdict, number> = {
    mechanized: 0,
    "nothing-to-mechanize": 0,
    "ruled-narrative": 0,
    unmechanized: 0,
  };
  let unclassifiedKind = 0;
  const unmechanized: string[] = [];
  for (const d of details) {
    counts[d.verdict]++;
    if (d.basis === "unclassified-kind") unclassifiedKind++;
    if (d.verdict === "unmechanized") unmechanized.push(d.entryId);
  }
  unmechanized.sort();

  r.out(
    () => {
      console.log(
        `lvtt overlay: gaps census over ${details.length} compendium entities ` +
          `(talent ranks, mech systems, mech weapons, weapon tags, pilot gear, core bonuses, mods) ` +
          `against ${packDir !== undefined ? `SEED_OVERLAY ∪ ${packDir}` : "SEED_OVERLAY alone — intrinsics only; pass --pack <sidecar> for a real reading"}`,
      );
      console.log(`  mechanized:            ${counts.mechanized}`);
      console.log(
        `  nothing-to-mechanize:  ${counts["nothing-to-mechanize"]}  ` +
          `(of which ${unclassifiedKind} unclassified-kind — NOT classified by reachabilityKindOf, not a "nothing to author" finding)`,
      );
      console.log(`  ruled-narrative:       ${counts["ruled-narrative"]}`);
      console.log(`  unmechanized:          ${counts.unmechanized}   <- the reported gap`);
      console.log("");
      if (unmechanized.length === 0) {
        console.log("  unmechanized (0): none.");
      } else {
        console.log(`  unmechanized (${unmechanized.length}):`);
        for (const id of unmechanized) console.log(`    - ${id}`);
      }
    },
    {
      ok: true,
      pack: packDir ?? null,
      packs: packsDir ?? null,
      entries: details.length,
      counts,
      unclassifiedKind,
      unmechanized,
    },
  );
  return EXIT.ok;
}

/**
 * The v1 local-rule catalog's size (`packages/rules/src/encounter/effects/lint.ts`'s
 * `lintClauseLocal` rules 1–7+9, plus rule 8 run once per entry). A hand-maintained fact about
 * the lint ENGINE, not a per-run count — same maintenance class as `FAMILY_BOUND_ROLES`: a new
 * local rule must bump this. `overlay-cli.test.ts`'s honesty-line describe block fails loudly if
 * this drifts from the real catalog (it counts the table's rows independently).
 */
const LOCAL_RULE_COUNT = 9;

/**
 * The global rule(s) the one-file mode SKIPS — they need the whole corpus, so they run in
 * `lvtt pack build` only. **Named**, not just counted, so a passing local run says which checks
 * did NOT run. Extend this list, not a bare counter, when another global rule lands.
 */
const GLOBAL_RULES_SKIPPED = [
  'dead-status-read (a status named in has_status/remove_status that is not intrinsic, not defined by any pack entry, and never add_status\'d anywhere — needs the whole corpus to check "never add_status\'d"; runs in `lvtt pack build`)',
];

/**
 * The honesty line — one-file mode must declare its own incompleteness, naming the skipped
 * classes, so a local pass isn't read as a promise that `pack build` will pass. The CLI test
 * asserts both halves (the count AND the named class) are present.
 */
function renderLintHonestyLine(): string {
  const m = GLOBAL_RULES_SKIPPED.length;
  return `${LOCAL_RULE_COUNT} local rules run · ${m} global rule${m === 1 ? "" : "s"} SKIPPED (need the full corpus — they run in \`lvtt pack build\`): ${GLOBAL_RULES_SKIPPED.join("; ")}`;
}

/**
 * `lvtt overlay lint <entry-file>` — run the v1 **local** lint rules ({@link lintEntryLocal},
 * `packages/rules/src/encounter/effects/lint.ts`) over ONE bare `{ id, effects }` entry file,
 * such as a compiled `sidecar/overlay/<slug>.json`. A thin front over the pure function, exactly
 * like `vCoverage`: it reads the file, gates it through the overlay schema, and prints.
 *
 * **Deliberately NOT an extension of `validate`**: `validate` has a narrow, fixed contract (the
 * missing-content gate) other callers depend on; `lint` takes a single entry file, not a
 * sidecar dir.
 *
 * **The honesty line.** Every run prints {@link renderLintHonestyLine}'s line: how many local
 * rules ran, and the NAMED global rule(s) it skipped. Passing here is not a promise that
 * `lvtt pack build` passes.
 *
 * **Exit:** `EXIT.usage` (2) with no `<entry-file>`; `EXIT.failed` (1) when the file fails the
 * schema gate OR carries at least one **error**-severity finding (warnings alone do not fail the
 * exit); `EXIT.ok` (0) otherwise.
 */
async function vLint(ctx: OverlayCtx): Promise<number> {
  const r = makeReporter(ctx.json, "overlay");
  const filePath = ctx.parsed.positionals[2];
  if (filePath === undefined) return r.fail("lint needs an <entry-file>", EXIT.usage);
  const raw: unknown = JSON.parse(await readFile(filePath, "utf8"));
  const gate = parseOverlayEntry(raw);
  if (!gate.success) {
    return r.fail(
      `"${filePath}" failed the schema gate: ${gate.error.issues[0]?.message ?? "invalid"}`,
      EXIT.failed,
      { file: filePath, issues: gate.error.issues },
    );
  }
  const entry = gate.data;
  const findings: LintFinding[] = lintEntryLocal(entry);
  const errors = findings.filter((f) => f.severity === "error");
  const warnings = findings.filter((f) => f.severity === "warn");
  const honesty = renderLintHonestyLine();
  const failed = errors.length > 0;

  r.out(
    () => {
      console.log(`lvtt overlay lint: "${entry.id}" (${filePath})`);
      if (findings.length === 0) {
        console.log("  no findings.");
      } else {
        for (const f of [...errors, ...warnings]) {
          console.log(`  [${f.severity.toUpperCase()}] ${f.rule} — clause #${f.clause} @ ${f.locator}`);
          console.log(`    ${f.message}`);
        }
      }
      console.log(`  ${errors.length} error${errors.length === 1 ? "" : "s"}, ${warnings.length} warning${warnings.length === 1 ? "" : "s"}.`);
      console.log(`  ${honesty}`);
    },
    {
      ok: !failed,
      file: filePath,
      entry: entry.id,
      findings,
      errors: errors.length,
      warnings: warnings.length,
      localRulesRun: LOCAL_RULE_COUNT,
      globalRulesSkipped: GLOBAL_RULES_SKIPPED,
    },
  );
  return failed ? EXIT.failed : EXIT.ok;
}

type OverlayHandler = (ctx: OverlayCtx) => number | Promise<number>;

export const OVERLAY_VERBS: Record<string, OverlayHandler> = {
  coverage: vCoverage,
  export: vExport,
  validate: vValidate,
  gaps: vGaps,
  lint: vLint,
};

/**
 * Dispatch `lvtt overlay <verb> ...`. A local family (no ws). `coverage` is synchronous; the
 * sidecar verbs (`export`/`validate`/`gaps`/`lint`) are async (disk + compendium). Unknown verbs are
 * usage errors with the stable exit codes.
 */
export async function runOverlay(
  parsed: ParsedArgs,
  json: boolean,
  env: Record<string, string | undefined> = {},
): Promise<number> {
  const r = makeReporter(json, "overlay");
  const verb = parsed.positionals[1];
  if (verb === undefined) {
    return r.fail("overlay needs a verb — run `lvtt overlay --help`", EXIT.usage);
  }
  const handler = OVERLAY_VERBS[verb];
  if (!handler) {
    return r.fail(`unknown overlay verb "${verb}" — run \`lvtt overlay --help\``, EXIT.usage);
  }
  try {
    return await handler({ parsed, json, env });
  } catch (err) {
    return r.fail(errorMessage(err), EXIT.failed);
  }
}
