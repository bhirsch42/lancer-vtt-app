// The pure classification logic behind the e2e roll-up's four-verdict model. Kept in its OWN
// module, separate from `scripts/e2e-flows.ts` (data only — see that module's header) and
// `scripts/e2e.ts` (the runner, which builds the SPA and spawns children at import time and so
// can't be imported just to test its logic). This module has neither of those side effects, so
// `frontend/e2e/expectedRed.pin.test.ts` can import and unit-test it at zero browser cost.
//
// THE FIVE-ROW VERDICT TABLE:
//
//   verdict | condition                                                    | counts as failure?
//   PASS    | unannotated, exit 0                                          | no
//   FAIL    | unannotated, exit ≠ 0                                        | yes
//   XFAIL   | annotated; failing-case set EQUALS the annotated set,        | no
//           | and every other case passed                                  |
//   XPASS   | annotated; exit 0 — "unexpectedly green: remove the          | yes
//           | annotation." This flip is the signal a gated project shipped.|
//   FAIL    | annotated, but the failing set DIFFERS — a new case broke,   | yes
//           | a `cases:[…]` flow died wholesale (0 cases ran), or a        |
//           | `"whole-flow"` flow started running cases                    |
//
// SET EQUALITY, NOT SUPERSET/SUBSET: an annotation is honest only if it names EXACTLY the cases
// that are broken. If a *different* case starts failing (a regression) or an annotated case
// starts passing while others don't, that's a shape change worth surfacing as FAIL, not a silent
// XFAIL.
import type { ExpectedRed } from "./e2e-flows";

export type Verdict = "PASS" | "FAIL" | "XFAIL" | "XPASS";

export type ClassifyInput = {
  name: string;
  code: number;
  counts: { pass: number; fail: number; skip: number } | null;
  failingNames: string[];
};

export type ClassifyResult = {
  verdict: Verdict;
  /** Empty for a plain PASS/FAIL; carries the annotation's reason (+ tracker) for XFAIL/XPASS,
   * or an explanation of the mismatch for a shape-change FAIL. */
  note: string;
};

function annotationNote(annotated: ExpectedRed): string {
  return annotated.tracker ? `${annotated.reason} → ${annotated.tracker}` : annotated.reason;
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

/** Classify one flow's result against the expected-red registry. Pure — no I/O, no process spawn. */
export function classifyFlow(
  input: ClassifyInput,
  registry: Record<string, ExpectedRed>,
): ClassifyResult {
  const annotated = registry[input.name];

  if (!annotated) {
    return input.code === 0 ? { verdict: "PASS", note: "" } : { verdict: "FAIL", note: "" };
  }

  if (input.code === 0) {
    return {
      verdict: "XPASS",
      note: `unexpectedly green: remove the annotation (was: ${annotationNote(annotated)})`,
    };
  }

  if (annotated.cases === "whole-flow") {
    if (input.failingNames.length === 0) {
      // Died before any case ran, as expected — no individual `(fail)` lines even though the
      // exit code and/or summary counts are nonzero.
      return { verdict: "XFAIL", note: annotationNote(annotated) };
    }
    return {
      verdict: "FAIL",
      note: `expected a whole-flow death before any case ran, but ${input.failingNames.length} case(s) ran and failed: ${input.failingNames.join(", ")}`,
    };
  }

  const expected = new Set(annotated.cases);
  const actual = new Set(input.failingNames);
  if (setsEqual(expected, actual)) {
    return { verdict: "XFAIL", note: annotationNote(annotated) };
  }
  return {
    verdict: "FAIL",
    note: `expected failing cases {${[...expected].join(", ")}} but got {${[...actual].join(", ")}}`,
  };
}
