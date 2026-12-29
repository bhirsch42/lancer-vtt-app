import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * RELINK NOW must stay visible on hover. A hover rule that sets `color` AND paints
 * `background: currentColor` resolves currentColor to the new colour, so text and fill match and
 * the button vanishes (developer, 2026-10-04). Pin: the hover rule never changes `color` while
 * painting with currentColor.
 */
export function hoverRuleHides(css: string): boolean {
  const m = css.match(/\.lvtt-relink-btn:hover\s*\{([^}]*)\}/);
  if (!m) return false;
  const body = (m[1] ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
  const setsColor = /(^|[;\s])color\s*:/.test(body);
  const paintsCurrent = /background(-color)?\s*:\s*currentColor\s*;/i.test(body);
  return setsColor && paintsCurrent;
}

describe("RELINK NOW hover", () => {
  test("the hover rule keeps the button visible", () => {
    const css = readFileSync(join(import.meta.dir, "link-pill.css"), "utf8");
    expect(css).toContain(".lvtt-relink-btn:hover");
    expect(hoverRuleHides(css)).toBe(false);
  });

  test("the matcher catches the old vanishing rule", () => {
    const old = ".lvtt-relink-btn:hover {\n  background: currentColor;\n  color: #0d0d0f;\n}";
    expect(hoverRuleHides(old)).toBe(true);
  });
});
