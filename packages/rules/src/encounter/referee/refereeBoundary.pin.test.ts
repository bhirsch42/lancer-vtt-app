/**
 * Guard: pins the "rules src is primitive-only, except `referee/**`" altitude line against
 * silent drift. Idiom of `../kindReadAudit.pin.test.ts` — a static source-sweep guard,
 * heavily documented, protecting a doctrine that has no other CI-checked enforcement.
 *
 * **The doctrine.** `packages/rules/src` is primitive-only: nothing outside a test drives
 * the reducer (imports `EncounterHistory` or calls `.applyCommand(...)`). The headless
 * referee is the one exception — it has to drive a scratch `EncounterHistory` internally to
 * compute a multi-entry plan, because a resolution's folded siblings + eager follow-ups read
 * POST-apply state, so it can't just hand back un-composed commands. Rather than carve out a
 * new package boundary (no consumer needs the wiring cost), the altitude line is protected by
 * THIS pin test: **only `referee/**` may reach for `EncounterHistory` / drive
 * `applyCommand`.** A primitive that wants the reducer outside the referee's own composition
 * trips this test instead of silently eroding the boundary — forcing a conscious "does this
 * genuinely belong in `referee/**`, or is it rule composition that should compose the referee
 * instead" review.
 *
 * **Mechanism.** For every non-test `.ts` file under `packages/rules/src`, check two
 * signals (mirroring `kindReadAudit`'s COUNT-based sweep, but as a boolean "does this
 * file touch the reducer at all" rather than a line count — reducer-driving is meant to
 * be ABSENT outside `referee/**`, not merely tracked):
 *   1. `/\bEncounterHistory\b/` — the class import/usage (construction, `instanceof`, a
 *      type reference — any mention is a signal something is at least aware of the
 *      driver, worth a look).
 *   2. `/\.applyCommand\(/` — a call site actually driving the reducer, whether or not
 *      the receiver is literally typed `EncounterHistory` (the base `History` class this
 *      hooks into also exposes it, `packages/domain/src/commandHistory.ts`).
 * A file matching either, outside `referee/**`, fails the test. `*.test.ts` files are
 * excluded (mirroring `kindReadAudit` — this pins SOURCE, not test-harness driving,
 * which is legitimate anywhere: `resolve.diceReplay.test.ts` and friends already drive
 * histories directly to set up fixtures).
 *
 * `referee/scratchExecutor.ts` is the real driver — it constructs the scratch
 * `EncounterHistory` and calls `history.applyCommand(...)`. `referee/types.ts` also matches,
 * on a bare word-boundary basis, because its header prose *mentions* `EncounterHistory`; the
 * regex deliberately doesn't distinguish code from prose, since a doc-comment mention is
 * still a legitimate "worth a look" signal and it's harmless under `referee/**`.
 *
 * **The load-bearing assertion is the DIRECTORY constraint (below), not an exact file
 * enumeration** — new referee-internal files picking up the same signal keep this green
 * without modification.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../../../../..");
const RULES_SRC = join(REPO_ROOT, "packages/rules/src");

/** The one directory allowed to drive the reducer inside `packages/rules/src`. */
const ALLOWED_PREFIX = "packages/rules/src/encounter/referee/";

const DRIVES_REDUCER = /\bEncounterHistory\b|\.applyCommand\(/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

function drivesReducer(filePath: string): boolean {
  return DRIVES_REDUCER.test(readFileSync(filePath, "utf8"));
}

describe("rules src reducer-driving surface stays confined to referee/** (headless-referee-extraction, decisions/0094 D2)", () => {
  const reducerDrivers = walk(RULES_SRC)
    .map((f) => relative(REPO_ROOT, f).replaceAll("\\", "/"))
    .filter((relPath) => drivesReducer(join(REPO_ROOT, relPath)));

  test("sanity: the sweep still finds at least one reducer-driving file (the scan/regex isn't silently broken)", () => {
    expect(reducerDrivers.length).toBeGreaterThan(0);
  });

  test("the scratch executor (the real reducer-driving code, not just a doc mention) is among the hits", () => {
    expect(reducerDrivers).toContain("packages/rules/src/encounter/referee/scratchExecutor.ts");
  });

  test("every reducer-driving file lives under referee/** — a new site outside it fails here for a conscious review", () => {
    const offenders = reducerDrivers.filter((p) => !p.startsWith(ALLOWED_PREFIX));
    expect(offenders).toEqual([]);
  });
});
