/**
 * Guard: the ONLY way a bash script (the smoke tier in `cli/scripts/`, the map staging scripts in
 * `cli/maps/`) may stage `packs/core-rulebook/sidecar` into a world is `world_seed_core_rulebook_sidecar` (`cli/scripts/_world-harness.sh`) — never a
 * hand-rolled `cp` of the sidecar directory (directly, or via an intermediate `src`/`SIDECAR`
 * variable it was assigned from).
 *
 * **Why this exists.** `npc-features-fielded-roster` Phase 3.5 folded `npcf_*`-keyed entries
 * into `packs/core-rulebook/sidecar`. A world that stages the sidecar WITHOUT the purchased NPC
 * `.lcp` those ids live in cannot resolve them, and proof worlds boot with
 * `LVTT_ALLOW_SIDECARLESS=1` (see `_world-harness.sh`'s header for why that flag can't just be
 * dropped), so nothing shouts. 31 of the 34 scripts that staged the sidecar inline broke this way
 * at once, measured 2026-09-03: a real regression every existing gate (typecheck, lint, the
 * scripts' own `set -euo pipefail`) missed, because each hand-rolled `cp` was individually
 * correct shell — the missing `.lcp` was the defect, not the copy syntax.
 *
 * **The blast radius shrank, the pin did not.** At the time, one unresolvable id made
 * `requireSidecarContent` throw pack-level and silently drop the ENTIRE sidecar. Since
 * `decisions/0135`'s 2026-09-03 amendment the loader skips each unresolvable entry BY ITSELF and
 * reports it (`sidecarLoadReport`, `lvtt world sidecars`), so the same mistake now costs only the
 * `npcf_*` entries. That makes the failure narrower and far louder — but a proof asserting on NPC
 * content still fails, now on a missing assertion rather than a blank corpus, so routing every
 * staging through `world_seed_core_rulebook_sidecar` (which stages the pack WITH the sidecar) is
 * still the rule this pin enforces.
 *
 * `world_seed_core_rulebook_sidecar` stages BOTH halves in one call, so it structurally cannot
 * repeat that split. This pin is what makes "structurally cannot" durable: it fails the moment a
 * NEW script (or a reverted one) reaches for a raw `cp` of the sidecar instead of the helper,
 * rather than waiting for a staged world to fail at runtime.
 *
 * **What this deliberately does NOT flag**: a script that reads the real sidecar path directly
 * for a pure LOCAL, serverless `lvtt overlay` verb (`cli/proofs/overlay-gaps.test.ts`'s `--pack`, `sidecar-
 * roundtrip.sh`'s `overlay validate`) — neither boots a server, seeds a
 * `<world>/sidecars/` dir, or triggers `requireSidecarContent`, so the fold's defect class cannot
 * reach them. The check below is scoped to actual `cp` invocations, not every mention of the path
 * string, precisely so it does not demand touching those two.
 *
 * Cheap by construction: reads `cli/scripts/*.sh` + `cli/maps/*.sh` off disk and regex-scans them.
 * No server, no `bun run proofs`. Runs in the ordinary `bun run test` cli shard in milliseconds.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PROOF_DIR } from "../../scripts/proof-scripts";

const MAPS_DIR = join(PROOF_DIR, "..", "maps");

/** Every `.sh` file in a directory, by absolute path. Missing dir → empty (maps/ is optional). */
function shFilesIn(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((f) => f.endsWith(".sh")).map((f) => join(dir, f));
}

// The harness file itself is the one sanctioned place the real `cp` lives — everything else is
// swept, `_world-harness.sh` is excluded by name.
const candidateFiles = [...shFilesIn(PROOF_DIR), ...shFilesIn(MAPS_DIR)].filter(
  (path) => !path.endsWith("/_world-harness.sh"),
);

/** A `cp` command line whose source is (or plausibly resolves to) `core-rulebook/sidecar`. */
const DIRECT_CP_OF_SIDECAR = /\bcp\b[^\n]*core-rulebook\/sidecar/;

/** `VAR="...core-rulebook/sidecar"` (with or without a `local`/quoting) — the pattern-C shape. */
const SIDECAR_PATH_ASSIGNMENT = /^\s*(?:local\s+)?(\w+)=.*core-rulebook\/sidecar/;

/**
 * A `cp` line elsewhere in the file referencing `$VAR` or `"$VAR"` for one of the variable names
 * assigned from a sidecar path above — the intermediate-variable dodge (`local src="…/sidecar"`
 * then `cp "$src/manifest.json" …`) that a same-line regex alone would miss.
 */
function copiesViaSidecarVariable(content: string): boolean {
  const assignedNames = new Set<string>();
  for (const line of content.split("\n")) {
    const m = SIDECAR_PATH_ASSIGNMENT.exec(line);
    if (m?.[1] !== undefined) assignedNames.add(m[1]);
  }
  if (assignedNames.size === 0) return false;
  return content
    .split("\n")
    .some(
      (line) =>
        /\bcp\b/.test(line) &&
        [...assignedNames].some((name) => line.includes(`$${name}`) || line.includes(`\${${name}}`)),
    );
}

describe("Proof sidecar staging pin — the helper is the only way to copy packs/core-rulebook/sidecar", () => {
  test("something is actually being scanned (a broken glob would pass this vacuously)", () => {
expect(candidateFiles.length).toBeGreaterThan(0);
  });

  test("no proof script (or map setup script) copies core-rulebook/sidecar directly on one line", () => {
    const offenders = candidateFiles
      .filter((path) => DIRECT_CP_OF_SIDECAR.test(readFileSync(path, "utf8")))
      .map((path) => path.slice(PROOF_DIR.length - "cli/scripts".length));
    expect(offenders).toEqual([]);
  });

  test("no proof script copies core-rulebook/sidecar via an intermediate path variable", () => {
    const offenders = candidateFiles
      .filter((path) => copiesViaSidecarVariable(readFileSync(path, "utf8")))
      .map((path) => path.slice(PROOF_DIR.length - "cli/scripts".length));
    expect(offenders).toEqual([]);
  });
});
