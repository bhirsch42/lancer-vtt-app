/**
 * Guard: pins the E2E flow registry (`scripts/e2e-flows.ts`'s `FLOWS`) against the actual
 * `frontend/e2e/*.e2e.ts` directory listing, in both directions. Also extends to
 * `EXPECTED_RED_FLOWS` (same file, same registry, same guard rationale) — see the second
 * `describe` block below.
 *
 * **Why this exists.** An unregistered flow is not a loud failure — it is SILENCE. `bun run e2e`
 * drives exactly the names in `FLOWS`, so a flow file that never made it into that list is simply
 * never run: no error, no warning, no skip line in the roll-up, and the suite reports a cheerful
 * green while that surface's coverage is gone. It is the e2e tier's version of the "hollow
 * negative" the harness doc warns about (`CLAUDE.md` → Assertion races) — it cannot flake red, so
 * nobody ever chases it down.
 *
 * That is not hypothetical: six committed flows once went unrun for their entire lifetime, their
 * names never added to the list at all, four of them covering a surface under active change the
 * whole time. `CLAUDE.md` asks authors to register new flows by hand, and a convention that is only
 * written down is a convention that drifts — so this pins it as a test instead.
 *
 * **Both directions matter, for different reasons:**
 *   - a file on disk missing from `FLOWS` ⇒ dead coverage (the failure above);
 *   - a name in `FLOWS` with no file on disk ⇒ the runner spawns `bun test` on a path that doesn't
 *     exist, which is a per-flow FAIL in the roll-up rather than silence — noisy, but it wastes a
 *     full-suite run to discover, and it usually means a rename landed half-applied.
 *
 * **The escape hatch.** A mandatory-registration guard with no opt-out makes DELETING the flow file
 * the cheapest path to green for anyone holding a legitimately un-runnable flow — which destroys the
 * coverage and leaves nothing to grep for. `EXCLUDED_FLOWS` (`scripts/e2e-flows.ts`) is the
 * sanctioned alternative: name + reason, visible in a diff. The last three tests here keep that
 * hatch honest — an exclusion must name a file that still exists, must carry a reason, and must not
 * also be registered.
 *
 * **Cheap by construction:** one `readdirSync` and two set diffs. No browser, no backend — despite
 * living in `frontend/e2e/`, this is a plain unit test on the `.test.ts` suffix, so it runs in the
 * ordinary `bun run test` frontend shard and never in the browser tier. (Flows keep the `.e2e.ts`
 * suffix precisely so a bare `bun test` stays browser-free; this file is deliberately the other
 * suffix.) As of 2026-09-01 `frontend/e2e/` IS inside `frontend/tsconfig.json`'s `include`, so
 * this file is typechecked like any other. It stays dependency-free and small on its own
 * merits — a guard that is cheap to run is a guard nobody switches off — not because the
 * compiler cannot see it.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { EXCLUDED_FLOWS, EXPECTED_RED_FLOWS, FLOWS } from "../../scripts/e2e-flows";

const E2E_DIR = import.meta.dir;
const SUFFIX = ".e2e.ts";

/** Every flow file actually on disk, by bare name (the form `FLOWS` and the runner CLI both use). */
const onDisk = readdirSync(E2E_DIR)
  .filter((f) => f.endsWith(SUFFIX))
  .map((f) => f.slice(0, -SUFFIX.length))
  .sort();

describe("E2E flow registry pin — scripts/e2e-flows.ts FLOWS ↔ frontend/e2e/*.e2e.ts", () => {
  test("every flow file on disk is registered (an unregistered flow is silently never run)", () => {
    const registered = new Set(FLOWS);
    const unregistered = onDisk.filter((name) => !registered.has(name) && !(name in EXCLUDED_FLOWS));
    expect(unregistered).toEqual([]);
  });

  // --- the escape hatch, kept honest ---------------------------------------------------------
  // EXCLUDED_FLOWS exists so a legitimately un-runnable flow gets DECLARED rather than DELETED.
  // These three keep the hatch from rotting into a way to hide things.

  test("an excluded flow still exists on disk (a stale exclusion means the file is already gone)", () => {
    const present = new Set(onDisk);
    const phantom = Object.keys(EXCLUDED_FLOWS).filter((name) => !present.has(name));
    expect(phantom).toEqual([]);
  });

  test("every exclusion carries a non-empty reason", () => {
    const unexplained = Object.entries(EXCLUDED_FLOWS)
      .filter(([, reason]) => reason.trim().length === 0)
      .map(([name]) => name);
    expect(unexplained).toEqual([]);
  });

  test("no flow is both registered and excluded (a contradiction the runner would resolve silently)", () => {
    const registered = new Set(FLOWS);
    const both = Object.keys(EXCLUDED_FLOWS).filter((name) => registered.has(name));
    expect(both).toEqual([]);
  });

  test("every registered flow has a file on disk (a stale name fails the whole suite run)", () => {
    const present = new Set(onDisk);
    const missing = FLOWS.filter((name) => !present.has(name));
    expect(missing).toEqual([]);
  });

  test("no flow is registered twice (a duplicate silently runs it twice, inflating the roll-up)", () => {
    const seen = new Set<string>();
    const duplicated = FLOWS.filter((name) => (seen.has(name) ? true : (seen.add(name), false)));
    expect(duplicated).toEqual([]);
  });

  test("the pin has something to guard (a readdir that finds nothing would pass vacuously)", () => {
    // Without this, a broken E2E_DIR would make both diffs empty and the guard would go green
    // while measuring an empty directory — the exact hollow-negative shape it exists to prevent.
    expect(onDisk.length).toBeGreaterThan(50);
  });
});

// -------------------------------------------------------------------------------------------
// EXPECTED_RED_FLOWS — the annotated expected-red registry (`scripts/e2e-flows.ts`). Same file,
// same registry, same guard as above: an unregistered or malformed entry here is caught by
// nothing else, because `scripts/` and `frontend/e2e/` are both outside `bun run typecheck`'s
// reach (`scripts/` belongs to no bun workspace / tsconfig; `frontend/e2e/` sits outside
// `frontend/tsconfig.json`'s `include`). This pin must pass even with an EMPTY registry — empty is
// its healthy resting state, so every assertion below is vacuously true over `{}` and only bites
// once entries are added.
describe("Expected-red registry pin — scripts/e2e-flows.ts EXPECTED_RED_FLOWS", () => {
  test("every annotated flow names a real frontend/e2e/*.e2e.ts file on disk", () => {
    const present = new Set(onDisk);
    const phantom = Object.keys(EXPECTED_RED_FLOWS).filter((name) => !present.has(name));
    expect(phantom).toEqual([]);
  });

  test("every annotated flow is registered in FLOWS (an unregistered flow never runs at all)", () => {
    const registered = new Set(FLOWS);
    const unregistered = Object.keys(EXPECTED_RED_FLOWS).filter((name) => !registered.has(name));
    expect(unregistered).toEqual([]);
  });

  test("no annotated flow is also excluded (excluded = never run; expected-red = runs and its failure is expected)", () => {
    const excluded = new Set(Object.keys(EXCLUDED_FLOWS));
    const both = Object.keys(EXPECTED_RED_FLOWS).filter((name) => excluded.has(name));
    expect(both).toEqual([]);
  });

  test("every annotation carries a non-empty reason", () => {
    const unexplained = Object.entries(EXPECTED_RED_FLOWS)
      .filter(([, entry]) => entry.reason.trim().length === 0)
      .map(([name]) => name);
    expect(unexplained).toEqual([]);
  });

  test('every annotation\'s "cases" is "whole-flow" or a non-empty array of non-empty strings', () => {
    const malformed = Object.entries(EXPECTED_RED_FLOWS)
      .filter(([, entry]) => {
        if (entry.cases === "whole-flow") return false;
        if (!Array.isArray(entry.cases) || entry.cases.length === 0) return true;
        return entry.cases.some((c) => typeof c !== "string" || c.trim().length === 0);
      })
      .map(([name]) => name);
    expect(malformed).toEqual([]);
  });
});
