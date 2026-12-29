/**
 * The contrast sweep's guard — Phase 8a, plan.md §6 Phase 8. Reads the codex's own stylesheets
 * as TEXT and asserts the two retired greys never reappear in a `color:` declaration:
 * `#96938a` (below the 4.5:1 prose floor) and `#b0aca1` (even lighter). Phase 4–6 already
 * removed every occurrence as they rewrote the rules that carried them — Phase 5's own
 * handoff traced the last one out of `rolodex.css`'s `.rlx-field dt` — so this should (and
 * does) pass on arrival; it exists to keep it that way.
 *
 * **A deliberate, named exception to "don't write CSS assertions"** (plan.md §6 Phase 8's own
 * instruction) — this reads CSS *text*, not computed layout, which is the distinction that
 * makes it acceptable where a computed-style assertion wouldn't be.
 *
 * Scoped to `color:` specifically (not `fill:`/`stroke:`/`background-color:`/`border-color:`)
 * — the CSS *property* named `color`, matching plan.md §6 Phase 8's own wording exactly. An
 * SVG mark's `fill`/`stroke` is decorative geometry, not prose a reader must read; this guard
 * is about text colour, the axis `decisions/0144`'s neighbour contrast rule actually bites on.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The two retired greys — see the file doc above for why each was dropped. */
const BANNED_TOKENS = ["#96938a", "#b0aca1"] as const;

const SWEPT_FILES = [
  { label: "rolodex/rolodex.css", path: join(import.meta.dir, "rolodex/rolodex.css") },
] as const;

/**
 * Every `color: <value>;` declaration's value, off the raw CSS text. The lookbehind excludes
 * `background-color:`/`border-color:`/any other `*-color:` property — only the bare `color`
 * property counts, per this file's own doc comment.
 */
function colorDeclarationValues(css: string): string[] {
  const pattern = /(?<![a-zA-Z-])color\s*:\s*([^;]+);/g;
  const values: string[] = [];
  for (const match of css.matchAll(pattern)) values.push(match[1]!.trim());
  return values;
}

describe("codex stylesheets — the contrast sweep guard (plan.md §6 Phase 8)", () => {
  for (const file of SWEPT_FILES) {
    describe(file.label, () => {
      const css = readFileSync(file.path, "utf8");
      const declarations = colorDeclarationValues(css);

      for (const token of BANNED_TOKENS) {
        test(`no color: declaration carries ${token}`, () => {
          expect(declarations.some((value) => value.includes(token))).toBe(false);
        });
      }
    });
  }
});
