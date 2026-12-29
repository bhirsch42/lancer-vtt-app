/**
 * **No dynamic `import()` in production client source.** The client loads and warms everything it
 * needs *before* play starts, so nothing under `frontend/src` may defer a module to first use.
 *
 * Code splitting trades a marginally faster first load for a slower first *use*, which is the wrong
 * trade for a virtual tabletop. A known group opens the app once and then plays for four hours, and
 * `/assets/*` is served `immutable` behind a loading screen that already exists — so a bigger bundle
 * is paid once per player per deploy, while a lazy chunk's fetch + parse + eval lands mid-encounter,
 * on the main thread, in the click path of someone's turn. The shape that bit: `DiceOverlay`
 * dynamically importing a 600KB three.js chunk at the moment a player clicked a combat action, so
 * the client froze before the dice appeared.
 *
 * A dynamic import also carries a failure mode a static one cannot have. A chunk fetch that 404s
 * (the likely trigger being a redeploy while a tab sat open, since the loaded page holds old
 * content-hashed chunk names) rejects a promise nobody catches — the awaiting feature stays dead
 * for the rest of the session, with only an unhandled rejection in the console.
 *
 * **Test files are exempt, by path.** They legitimately need `await import()` to sequence module
 * evaluation after `GlobalRegistrator.register()` — happy-DOM has to install its globals before
 * React (or anything touching `document`) is evaluated, and a static import would hoist above the
 * registration. That's a test-harness constraint, not code splitting. The exemption is therefore
 * keyed on **which file** the import lives in ({@link isExemptPath}), never on what the import
 * looks like — a pattern-based carve-out would let a production dynamic import wearing the right
 * shape straight through.
 *
 * **Why an AST walk and not a grep.** `import(` appears throughout the repo inside JSDoc
 * `{@link import("./types").Foo}` references, and again in TypeScript `import("pkg").Type` *type*
 * positions (e.g. `import("@lancer-vtt/domain").RosterCommand`). Neither is a dynamic import, and both
 * are invisible to a text match — so this parses each file and looks for the one node that
 * actually is one: a `CallExpression` whose callee is the `import` keyword. Comments and type
 * nodes never produce that, so there is nothing to special-case.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/** `frontend/src` — this file's own directory. */
const SRC_ROOT = import.meta.dir;

/**
 * Files allowed to contain a dynamic `import()`, decided purely from the path.
 *
 * Anything bun's runner treats as a test (`*.test.ts`/`*.test.tsx`/`*.spec.*`) is exempt: those
 * never ship to a browser, and the happy-DOM ordering constraint above is real. Everything else
 * under `frontend/src` is production client source.
 */
function isExemptPath(relPath: string): boolean {
  return /\.(test|spec)\.tsx?$/.test(relPath);
}

/** Every `.ts`/`.tsx` file under `frontend/src`, as paths relative to it. */
function sourceFiles(dir: string = SRC_ROOT): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(relative(SRC_ROOT, full));
    }
  }
  return out.sort();
}

/** Line numbers of every genuine dynamic `import(...)` call in one file's source text. */
function dynamicImportLines(relPath: string, text: string): number[] {
  const sourceFile = ts.createSourceFile(
    relPath,
    text,
    ts.ScriptTarget.ESNext,
    /* setParentNodes */ false,
    relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    // `import(...)` as an *expression*. An `ImportTypeNode` (`import("x").Foo` in a type
    // position) is a different node kind and never matches, which is what we want.
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      lines.push(sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sourceFile, visit);
  return lines;
}

describe("production client source ships as one chunk", () => {
  test("no file under frontend/src (tests excepted) contains a dynamic import()", () => {
    const offenders: string[] = [];
    for (const relPath of sourceFiles()) {
      if (isExemptPath(relPath)) continue;
      const text = readFileSync(join(SRC_ROOT, relPath), "utf8");
      for (const line of dynamicImportLines(relPath, text)) {
        offenders.push(`${relPath}:${line}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  /**
   * The pin above is an absence assertion, so on its own it would stay green if the walk silently
   * stopped finding files or the detector stopped detecting. These two controls establish that it
   * can actually fail: the walk reaches a real, known population, and the detector fires on a
   * dynamic import while staying quiet on the JSDoc/type-position lookalikes that motivated the
   * AST approach in the first place.
   */
  test("the walk and the detector are both live — controls", () => {
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain("lib/dice/DiceOverlay.tsx");

    // Fires on the real thing…
    expect(dynamicImportLines("probe.ts", `void import("./DiceStage").then(() => {});\n`)).toEqual([1]);
    // …and on an awaited one, the shape the exempt test files use.
    expect(dynamicImportLines("probe.ts", `const { act } = await import("react");\n`)).toEqual([1]);
    // …but not on a JSDoc {@link import(...)} reference…
    expect(dynamicImportLines("probe.ts", `/** {@link import("./types").Combatant} */\nexport const x = 1;\n`)).toEqual([]);
    // …nor on an `import("pkg").Type` type position, which is a node kind of its own.
    expect(dynamicImportLines("probe.ts", `export type D = (c: import("@lancer-vtt/domain").RosterCommand) => void;\n`)).toEqual([]);
  });

  /**
   * The exemption is by path, and that has to be verifiable rather than asserted — a carve-out
   * that quietly matched everything would make the pin above vacuous.
   */
  test("the test-file exemption is keyed on the path, and is narrow", () => {
    expect(isExemptPath("routes/home/CheatsheetApp.flow.test.tsx")).toBe(true);
    expect(isExemptPath("lib/dice/dicePlayback.test.ts")).toBe(true);
    expect(isExemptPath("lib/dice/DiceOverlay.tsx")).toBe(false);
    expect(isExemptPath("lib/dice/DiceStage.ts")).toBe(false);
    // Not fooled by a production file that merely has "test" in its name.
    expect(isExemptPath("lib/dice/testHarness.ts")).toBe(false);
    expect(isExemptPath("routes/home/LatestNews.tsx")).toBe(false);
  });
});
