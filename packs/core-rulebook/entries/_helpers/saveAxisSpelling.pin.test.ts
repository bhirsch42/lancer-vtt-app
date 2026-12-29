/**
 * PIN — every authored `saveAxis` uses the engine's full-word HASE spelling, never a
 * `lancer-data` abbreviation.
 *
 * **Why this exists.** `MineProfile.saveAxis` is a bare `string` with no union anywhere in the
 * chain (`types.ts`'s `MineProfile`, `atoms.ts`'s `DeployMineAtom`, `schema.ts`'s
 * `z.string().optional()`), and `resolveMineDetonation` (`mine.ts`) reads it **as a label only** —
 * once as an `undefined` gate (has-a-save vs. auto-hit) and once copied verbatim into
 * `SaveStep.against`. The roll bonus is always the flat `target.base.save`. So a misspelled axis
 * cannot produce a wrong DC; it produces a wrong *word* in the play-by-play, and **nothing fails**.
 * That is exactly the shape that rots silently: no type error, no schema rejection, no red test.
 *
 * **The trap it guards.** `normalizeSaveAxis` (`spawn/mine.ts`) maps `lancer-data`'s abbreviations
 * (`"eng"` → `"engineering"`) onto the engine's four-word convention — but it runs ONLY on the
 * auto-derive path, `gearDeployableMineProfile`, which serves the bespoke `RequestDeployMine`
 * gear rail. A **hand-authored** overlay clause goes straight through `interpretDeployMine`
 * (`interpret.ts`) with `atom.saveAxis` passed through **unnormalized**. So an author who
 * transcribes an axis off `lancer-data` — which is what `decisions/0122` tells them to do for
 * numbers and tags — copies `"eng"` and it ships as `"eng"`, diverging from the shipped
 * `ms_pattern_b_hex_charges` (`"agility"`) with nothing to catch it.
 *
 * Discovered by `thermite-charge-deploy-path` (2026-08-06) while preparing to author
 * `pg_thermite_charge`, whose `lancer-data` record carries `"save": "eng"`.
 *
 * **The stronger fix is code, and is deliberately NOT taken here:** normalize inside
 * `interpretDeployMine` the way the auto-derive path already does, and a hand-authored
 * abbreviation could not diverge at all. That is a runtime behavior change outside the scope of
 * the project that found this, so it is recorded as a possible follow-up rather than smuggled in.
 * This pin is the cheap half — it cannot fix a bad value, only refuse to ship one.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SIDECAR_OVERLAY_DIR = join(import.meta.dir, "../../sidecar/overlay");

/** The engine's own convention, as stated by `normalizeSaveAxis` (`spawn/mine.ts`). */
const HASE_AXES = ["hull", "agility", "systems", "engineering"] as const;

/** Every `"saveAxis": "..."` literal in a JSON blob, with no schema knowledge needed. */
function saveAxisValues(raw: string): string[] {
  return [...raw.matchAll(/"saveAxis"\s*:\s*"([^"]*)"/g)].map((m) => m[1]!);
}

function scan(dir: string, glob: string): { file: string; value: string }[] {
  const found: { file: string; value: string }[] = [];
  for (const rel of [...new Bun.Glob(glob).scanSync({ cwd: dir })].sort()) {
    for (const value of saveAxisValues(readFileSync(join(dir, rel), "utf8"))) found.push({ file: rel, value });
  }
  return found;
}

describe("authored saveAxis spelling (pin)", () => {
  const authored = scan(SIDECAR_OVERLAY_DIR, "*.json");

  test("the scan actually finds authored saveAxis values (a regex that silently matched nothing would pass vacuously)", () => {
    expect(authored.length).toBeGreaterThan(0);
  });

  test("every authored saveAxis is a full-word HASE axis, never a lancer-data abbreviation like 'eng'", () => {
    const offenders = authored
      .filter((a) => !(HASE_AXES as readonly string[]).includes(a.value))
      .map((a) => `${a.file}: "saveAxis": "${a.value}" (expected one of ${HASE_AXES.join(" | ")})`);
    expect(offenders).toEqual([]);
  });
});
