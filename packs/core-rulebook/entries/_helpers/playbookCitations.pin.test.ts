/**
 * PIN — every `path.ts:NNN` code citation in `AUTHORING-PLAYBOOK.md` resolves: the file exists at
 * that repo-relative path, and the cited line (or both ends of a range) is within the file's length.
 *
 * **Why this exists.** The playbook's encoding-gotchas section is the only factual surface in the
 * document, and it rotted as a whole: by 2026-08-28 all 13 `resolve.ts:NNNN` citations pointed
 * thousands of lines past the end of a 94-line barrel (the file had been split into `resolve/`),
 * `terrain.ts` and `spatialAnswerer.ts` had moved, and four bullets taught the opposite of the code
 * — one of which (`forced_move` "has no directed facet") is how `ms_ferrous_lash` shipped a
 * Stasis-immune target being pulled (`projects/involuntary-movement-atom.md`, `decisions/0128`).
 * Dead citations are the cheapest symptom of that drift to detect, and the event that kills them
 * (a file split, moved or gutted) is the same event that falsifies the prose around them.
 *
 * **What it deliberately does NOT check: what the cited line says.** A line-content check reds on
 * every unrelated edit above the cited line, and a pin that cries wolf on refactors it has nothing
 * to do with gets deleted the first time it does. Files rarely shrink past a cited line, so the
 * range check fires on a split or a move and stays quiet otherwise. A green pin does not mean the
 * prose is still true; the playbook says so next to the section heading.
 *
 * **Format it enforces.** A citation is a backticked full repo-relative path plus a line or range,
 * e.g. `` `packages/rules/src/encounter/resolve/attack.ts:451` `` or `` `...:254-273` ``. A bare
 * basename or a bare `` `:NNN` `` continuation can't be resolved on its own, so either one fails.
 *
 * Scoped to the playbook only. `GLOSSARY.md`, `ARCHITECTURE.md` and `CAPABILITIES.md` carry the
 * same rot; widening is a recorded follow-up, not done here.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../../../..");
const PLAYBOOK = join(REPO_ROOT, "packs/core-rulebook/AUTHORING-PLAYBOOK.md");

const FIX_RECIPE =
  "AUTHORING-PLAYBOOK.md has drifted from the code. Re-anchor each citation below to where the code now lives, " +
  "and re-read the bullet around it: the event that moved the code may have made its claim false too.";

type Citation = { raw: string; path: string; from: number; to: number };

/** Backticked `some/path.ext:N` or `some/path.ext:N-M` (hyphen or en dash). */
const CITATION = /`([A-Za-z0-9_./-]+\.[A-Za-z]+):(\d+)(?:[-–](\d+))?`/g;
/** A backticked line reference with no file, which a reader (or this pin) can't resolve alone. */
const BARE_LINE = /`:\d+(?:[-–]\d+)?`/g;

function citationsIn(text: string): Citation[] {
  return [...text.matchAll(CITATION)].map((m) => ({ raw: m[0], path: m[1]!, from: Number(m[2]), to: Number(m[3] ?? m[2]) }));
}

/** Why a citation doesn't resolve, or `null` when it does. */
function unresolved(c: Citation, root: string): string | null {
  const abs = join(root, c.path);
  if (!existsSync(abs)) return `${c.raw}: no file at ${c.path} (a citation must be a full repo-relative path)`;
  const lines = readFileSync(abs, "utf8").split("\n").length;
  if (c.to < c.from) return `${c.raw}: range runs backwards`;
  if (c.to > lines) return `${c.raw}: line ${c.to} is past the end of ${c.path} (${lines} lines)`;
  return null;
}

describe("AUTHORING-PLAYBOOK.md code citations resolve (file exists, line in range)", () => {
  const text = readFileSync(PLAYBOOK, "utf8");
  const citations = citationsIn(text);

  test("the playbook still carries citations (a regex that matches nothing would pass vacuously)", () => {
    expect(citations.length).toBeGreaterThan(20);
  });

  test("every citation resolves", () => {
    const dead = citations.map((c) => unresolved(c, REPO_ROOT)).filter((r): r is string => r !== null);
    if (dead.length > 0) throw new Error(`${FIX_RECIPE}\n\n${dead.join("\n")}`);
  });

  test("no bare `:NNN` line reference without its file", () => {
    const bare = [...text.matchAll(BARE_LINE)].map((m) => m[0]);
    if (bare.length > 0) throw new Error(`${FIX_RECIPE}\n\nWrite the full path on each of these: ${bare.join(", ")}`);
  });
});
