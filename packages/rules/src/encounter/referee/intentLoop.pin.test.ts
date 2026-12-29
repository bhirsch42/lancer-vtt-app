/**
 * Guard: every referee entry point holds the intent's event loop and hands it on (`event-engine-cascades`
 * 1.2). Idiom of `./refereeBoundary.pin.test.ts`: a static source sweep over the non-test `.ts` files
 * under `packages/rules/src/encounter`, protecting a rule nothing else checks.
 *
 * **The rule.** One loop per intent (`decisions/0212` item 6). Each referee entry point builds it (or
 * takes its caller's) and passes it, with the overlay, to every cascade it runs and to the track
 * observer, so a content fire lands in the intent's loop rather than in none. A site that drops it
 * still works, which is why it needs a pin: the cascade lands its steps with no event, and nothing
 * goes red until `event-engine-cascades` raises the track events into that missing loop.
 *
 * **What it checks**, after stripping comments (a doc comment that quotes the rule must not satisfy
 * or fail it; the stripper has its own control below):
 *   1. no `loop: undefined` anywhere: a cascade caller handed no loop by name;
 *   2. every `selfCheckContext(...)` call names a `loop` (the self-check's rolls raise into it, and a
 *      cascade reads its loop off the self-check);
 *   3. every `observeTrackChanges(...)` call passes a `ctx` that names a `loop`, and there are ten
 *      of them: one per entry point, two for the move referee (the move and the GM's forced move).
 *
 * Red witness: dropping `loop` from any one site (`{ loop }` → `{}`, or `ctx: { ...ctx, loop }` →
 * `ctx`) fails the matching test by file name.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../../../../..");
const ENCOUNTER = join(REPO_ROOT, "packages/rules/src/encounter");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

/** `src` with `//` and `/* *\/` comments blanked. Strings are left alone: none of the patterns here sit in one. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/\/\/[^\n]*/g, "");
}

/** Every `name(...)` call's argument text, matched to its closing paren. */
function callsOf(src: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\b${name}\\(`, "g");
  for (let m = re.exec(src); m !== null; m = re.exec(src)) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")") depth--;
    }
    out.push(src.slice(m.index + m[0].length, i - 1));
  }
  return out;
}

const SOURCES = walk(ENCOUNTER).map((file) => ({ file: relative(REPO_ROOT, file), src: stripComments(readFileSync(file, "utf8")) }));

describe("every referee entry point hands the intent's loop on (event-engine-cascades 1.2)", () => {
  test("control: the stripper blanks comments, so a quoted rule neither satisfies nor fails a check", () => {
    expect(stripComments("// loop: undefined\nx(); /* selfCheckContext(a, b) */")).not.toMatch(/loop: undefined|selfCheckContext/);
    expect(callsOf("f(a, g(b), { loop })", "f")).toEqual(["a, g(b), { loop }"]);
  });

  test("no cascade caller passes `loop: undefined`", () => {
    expect(SOURCES.filter(({ src }) => /\bloop: undefined\b/.test(src)).map((s) => s.file)).toEqual([]);
  });

  test("every selfCheckContext(...) call names a loop", () => {
    const calls = SOURCES.flatMap(({ file, src }) => callsOf(src, "selfCheckContext").map((args) => ({ file, args })));
    // The definition's own parameter list is not a call.
    const real = calls.filter((c) => !c.args.startsWith("state: EncounterState"));
    expect(real.length).toBeGreaterThan(20);
    expect(real.filter((c) => !/\bloop\b/.test(c.args)).map((c) => `${c.file}: selfCheckContext(${c.args})`)).toEqual([]);
  });

  test("every observeTrackChanges(...) call passes a ctx naming the loop, at the ten entry points", () => {
    const calls = SOURCES.flatMap(({ file, src }) => callsOf(src, "observeTrackChanges").map((args) => ({ file, args }))).filter((c) => !c.args.startsWith("args:"));
    expect(calls.map((c) => c.file.replace("packages/rules/src/encounter/referee/", "")).sort()).toEqual([
      "refereeCommand.ts",
      "refereeDeployAction.ts",
      "refereeEndTurn.ts",
      "refereeForce.ts",
      "refereeGmDamage.ts",
      "refereeIdentityAction.ts",
      "refereeIntent.ts",
      "refereeMove.ts",
      "refereeMove.ts",
      "refereeSharedGateAction.ts",
    ]);
    expect(calls.filter((c) => !/\bctx: \{[^}]*\bloop\b/.test(c.args)).map((c) => `${c.file}: observeTrackChanges(${c.args})`)).toEqual([]);
  });
});
