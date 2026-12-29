/**
 * Guard: unit-tests `classifyFlow` (`../../scripts/e2e-classify.ts`) — the pure verdict logic
 * behind the e2e roll-up's PASS / FAIL / XFAIL / XPASS model — over CAPTURED REAL `bun test`
 * output strings, at zero browser cost.
 *
 * **Why captured, not hand-typed.** `scripts/e2e.ts` parses real `bun test` stdout/stderr through
 * `parseCounts`/`parseFailingNames` (`../../scripts/bunTestOutput.ts`); a hand-typed fixture that
 * merely *resembles* that format can silently drift from what bun actually prints (nested
 * `describe` flattening, the exact `(fail) <name> [<duration>]` shape, a module-load throw
 * producing a `fail` count with NO individual `(fail)` line). The three blocks below are text
 * bun really printed, captured with `bun test <scratch-file>.test.ts` against small throwaway
 * fixtures (two passing/one failing case under a nested `describe`; a single passing case; a
 * module-scope `throw` before any test runs) and pasted in verbatim.
 *
 * **Why plain `.test.ts`, not `.e2e.ts`.** No browser, no backend — this is pure data in, pure
 * verdict out. `frontend/e2e/` is the proven-running home for this shape of guard
 * (`flowRegistry.pin.test.ts` already lives here on the same rationale), so it runs in the
 * ordinary `bun run test` frontend shard and never in the browser tier.
 *
 * **Literal expected verdicts, not a re-derivation.** Every `expect(...).toBe(...)` below compares
 * against a hardcoded verdict string, never against a second call to the classifier or to the
 * formula it implements — a test that re-derives the expectation from the same logic under test
 * is a false green (it can only ever agree with itself).
 */
import { describe, expect, test } from "bun:test";
import type { ExpectedRed } from "../../scripts/e2e-flows";
import { classifyFlow } from "../../scripts/e2e-classify";
import { parseCounts, parseFailingNames } from "../../scripts/bunTestOutput";

// --- captured real `bun test` output, verbatim ---------------------------------------------

/** `bun test` against a fixture with a nested `describe` holding 2 passing + 1 failing case.
 * Demonstrates bun's flattened `describe > describe > test` naming on the `(fail)` line. */
const CAPTURED_MIXED = `bun test v1.3.11 (af24e281)

../scratch/capture.test.ts:
4 |   describe("inner describe", () => {
5 |     test("case one passes", () => {
6 |       expect(1).toBe(1);
7 |     });
8 |     test("case two fails", () => {
9 |       expect(1).toBe(2);
                    ^
error: expect(received).toBe(expected)

Expected: 2
Received: 1

      at <anonymous> (../scratch/capture.test.ts:9:17)
(fail) outer describe (capture) > inner describe > case two fails

 2 pass
 1 fail
 3 expect() calls
Ran 3 tests across 1 file. [5.00ms]
`;

/** `bun test` against a fixture with a single passing case. */
const CAPTURED_ALL_PASS = `bun test v1.3.11 (af24e281)

 1 pass
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [4.00ms]
`;

/** A genuine whole-flow death, captured verbatim from a real `bun run e2e` sweep: a module-scope
 * loader throws when a status-marker entry fails `parseOverlayEntry`'s schema gate. The giant
 * Zod `unionErrors` dump is trimmed to one representative issue (real logs run to dozens of lines);
 * the structural shape that matters is preserved verbatim: the `# Unhandled error between tests`
 * block, NO `(fail)` line, and the ` 0 pass` / ` 1 fail` / ` 1 error` summary. A fixture built from
 * a SIMULATED throw proves nothing about whether real parser output round-trips through
 * `parseFailingNames` — this one does. */
const CAPTURED_WHOLE_FLOW_DEATH = `bun test v1.3.11 (af24e281)

frontend/e2e/resolver-warnings.e2e.ts:

# Unhandled error between tests
-------------------------------
53 | /** Load the REAL Stay of Execution status-marker candidate entry (the damage-scope Immunity), never a hand-rolled mirror — mirrors \`ammo-preselect.e2e.ts\`'s \`loadWalkingArmory\`. */
54 | function loadStayOfExecution(): OverlayEntry {
55 |   const path = join(import.meta.dir, \`../../packs/core-rulebook/entries/statuses/\${STAY_OF_EXECUTION}/candidate.json\`);
56 |   const raw = JSON.parse(readFileSync(path, "utf8")) as { candidate: { id: string; effects: unknown[] } };
57 |   const gated = parseOverlayEntry(raw.candidate);
58 |   if (!gated.success) throw new Error(\`Stay of Execution candidate failed the schema gate: \${gated.error}\`);
                                     ^
error: Stay of Execution candidate failed the schema gate: [
  {
    "code": "invalid_union",
    "unionErrors": [
      {
        "issues": [
          {
            "received": "triggered",
            "code": "invalid_literal",
            "expected": "modifier",
            "path": [
              "effects",
              1,
              "kind"
            ],
            "message": "Invalid literal value, expected \\"modifier\\""
          }
        ],
        "name": "ZodError"
      },
      {
        "issues": [
          {
            "code": "invalid_type",
            "expected": "object",
            "received": "string",
            "path": [
              "effects",
              1,
              "effect",
              0,
              "until"
            ],
            "message": "Expected object, received string"
          }
        ],
        "name": "ZodError"
      }
    ],
    "path": [
      "effects",
      1
    ],
    "message": "Invalid input"
  }
]
      at loadStayOfExecution (/home/dev/repos/lancer-vtt/worktrees/main-e2e-standing-reds/frontend/e2e/resolver-warnings.e2e.ts:58:33)
      at /home/dev/repos/lancer-vtt/worktrees/main-e2e-standing-reds/frontend/e2e/resolver-warnings.e2e.ts:63:42
      at loadAndEvaluateModule (2:1)
-------------------------------


 0 pass
 1 fail
 1 error
Ran 1 test across 1 file. [126.00ms]
`;

const THE_FAILING_CASE = "outer describe (capture) > inner describe > case two fails";

describe("classifyFlow — verdict table over captured real bun test output", () => {
  test("PASS — unannotated, exit 0", () => {
    const counts = parseCounts(CAPTURED_ALL_PASS);
    const failingNames = parseFailingNames(CAPTURED_ALL_PASS);
    expect(failingNames).toEqual([]);
    const result = classifyFlow({ name: "some-flow", code: 0, counts, failingNames }, {});
    expect(result.verdict).toBe("PASS");
  });

  test("FAIL — unannotated, exit != 0", () => {
    const counts = parseCounts(CAPTURED_MIXED);
    const failingNames = parseFailingNames(CAPTURED_MIXED);
    expect(failingNames).toEqual([THE_FAILING_CASE]);
    const result = classifyFlow({ name: "some-flow", code: 1, counts, failingNames }, {});
    expect(result.verdict).toBe("FAIL");
  });

  test("XFAIL — annotated; failing-case set equals the annotated set exactly", () => {
    const counts = parseCounts(CAPTURED_MIXED);
    const failingNames = parseFailingNames(CAPTURED_MIXED);
    const registry: Record<string, ExpectedRed> = {
      "some-flow": { reason: "untriaged 2026-08-05", cases: [THE_FAILING_CASE] },
    };
    const result = classifyFlow({ name: "some-flow", code: 1, counts, failingNames }, registry);
    expect(result.verdict).toBe("XFAIL");
    expect(result.note).toContain("untriaged 2026-08-05");
  });

  test("XPASS — annotated, but exit 0 (unexpectedly green)", () => {
    const counts = parseCounts(CAPTURED_ALL_PASS);
    const failingNames = parseFailingNames(CAPTURED_ALL_PASS);
    const registry: Record<string, ExpectedRed> = {
      "some-flow": { reason: "untriaged 2026-08-05", cases: [THE_FAILING_CASE] },
    };
    const result = classifyFlow({ name: "some-flow", code: 0, counts, failingNames }, registry);
    expect(result.verdict).toBe("XPASS");
    expect(result.note).toContain("remove the annotation");
  });

  test("FAIL (shape change) — annotated, but the failing set is a DIFFERENT case", () => {
    const counts = parseCounts(CAPTURED_MIXED);
    const failingNames = parseFailingNames(CAPTURED_MIXED);
    const registry: Record<string, ExpectedRed> = {
      "some-flow": { reason: "untriaged 2026-08-05", cases: ["a totally different case name"] },
    };
    const result = classifyFlow({ name: "some-flow", code: 1, counts, failingNames }, registry);
    expect(result.verdict).toBe("FAIL");
    expect(result.note).toContain("but got");
  });

  test('XFAIL — "whole-flow": dies before any case runs (no (fail) lines, nonzero exit)', () => {
    const counts = parseCounts(CAPTURED_WHOLE_FLOW_DEATH);
    const failingNames = parseFailingNames(CAPTURED_WHOLE_FLOW_DEATH);
    expect(failingNames).toEqual([]); // the load-bearing shape: a fail COUNT with no fail NAME
    expect(counts?.fail).toBe(1);
    const registry: Record<string, ExpectedRed> = {
      "resolver-warnings": { reason: "module-load throw", cases: "whole-flow" },
    };
    const result = classifyFlow(
      { name: "resolver-warnings", code: 1, counts, failingNames },
      registry,
    );
    expect(result.verdict).toBe("XFAIL");
  });

  test('FAIL (shape change) — "whole-flow" annotation, but the flow actually ran and failed a case', () => {
    const counts = parseCounts(CAPTURED_MIXED);
    const failingNames = parseFailingNames(CAPTURED_MIXED);
    const registry: Record<string, ExpectedRed> = {
      "resolver-warnings": { reason: "module-load throw", cases: "whole-flow" },
    };
    const result = classifyFlow(
      { name: "resolver-warnings", code: 1, counts, failingNames },
      registry,
    );
    expect(result.verdict).toBe("FAIL");
    expect(result.note).toContain("whole-flow death");
  });
});
