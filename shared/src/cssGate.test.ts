/**
 * Unit tests for `scripts/css-gate.ts`, plus a pin that the repo's stylesheets pass it.
 *
 * Lives in `shared/` for the reason `castGate.test.ts` does: `scripts/` is in no test shard.
 */
import { describe, expect, test } from "bun:test";
import { checkCss, scanRepo } from "../../scripts/css-gate";

const at = (css: string) => checkCss("x.css", css).map((p) => [p.line, p.column]);

describe("css-gate", () => {
  test("a well-formed stylesheet has no problems", () => {
    const css = `/* a comment */\n.a { color: red; }\n@layer ui { .b { inset: 0; } }\n.c::after { content: "/* not a comment"; }\n`;
    expect(checkCss("x.css", css)).toEqual([]);
  });

  test("stray text after a closing */ fails at the stray */ (the gms-desktop.css incident)", () => {
    const css = `.a { color: red; }\n/* note */ stray words */\n.next { color: blue; }\n`;
    expect(at(css)).toEqual([[2, 25]]);
  });

  test("an unclosed comment fails at its opening /*", () => {
    const css = `.a { color: red; }\n  /* never closed\n.b { color: blue; }\n`;
    const problems = checkCss("x.css", css);
    expect(problems.map((p) => [p.line, p.column])).toEqual([[2, 3]]);
    expect(problems[0]?.message).toContain("unclosed comment");
  });

  test("every frontend stylesheet parses clean", () => {
    const { files, problems } = scanRepo();
    expect(files).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });
});
