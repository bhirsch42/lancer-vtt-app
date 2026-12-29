/**
 * Guard: pins the try/catch allowlist registry (`scripts/try-allowlist.ts`) against reality.
 *
 * **The split of labour, same as the proof/e2e tiers.** `bun run lint` runs `scripts/try-gate.ts`,
 * which parses every non-test source file and fails on a count that disagrees with the registry —
 * that is the *sweep*, and it already catches a new unjustified block AND a stale entry. What it
 * cannot catch is a registry that is malformed rather than wrong: an entry with an empty reason, an
 * entry naming a path the gate never scans (so it exempts nothing and nobody notices), or an `Rn`
 * cross-reference pointing at a shared reason that no longer exists. Those are what this pins, and
 * it pins them in the ordinary `bun run test` — cheap, no parsing, one `readdir` walk.
 *
 * **Why this lives in `shared/`.** The gate is repo-wide, and `shared/` is the one package every
 * other one already depends on; it is also in the `shared+frontend+packages` test shard, and
 * `shared/tsconfig.json` pulls the imported registry into its program, so a malformed entry is a
 * compile error before it is ever a test failure. (`scripts/` itself is in no test shard, which is
 * why the pin cannot simply sit beside the registry — the same constraint that put
 * `cli/src/smokeTier.pin.test.ts` in `cli/`.)
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  REPO_ROOT,
  SCAN_ROOTS,
  SHARED_REASONS,
  TRY_ALLOWLIST,
  gatedSourceFiles,
  isExempt,
} from "../../scripts/try-allowlist";

const gated = gatedSourceFiles();
const entries = Object.entries(TRY_ALLOWLIST);

/** The leading `Rn` cross-reference a reason opens with, if any. */
function sharedReasonRef(reason: string): string | undefined {
  return /^R(\d+)\b/.exec(reason)?.[0];
}

describe("Try-gate allowlist pin — scripts/try-allowlist.ts ↔ the repo", () => {
  test("the discovery has something to find (a walk that finds nothing would pass vacuously)", () => {
    // Without this, a broken SCAN_ROOTS would make every check below empty, this guard would go
    // green measuring nothing, and `bun run lint` would report a cheerful gate over zero files.
    // That is the exact hollow-negative shape the repo's other pins exist to kill.
    expect(gated.length).toBeGreaterThan(500);
  });

  test("the registry is not empty (94 blocks were allowlisted when the gate landed)", () => {
    expect(entries.length).toBeGreaterThan(40);
  });

  test("every allowlisted file still exists", () => {
    const phantom = entries.map(([f]) => f).filter((f) => !existsSync(join(REPO_ROOT, f)));
    expect(phantom).toEqual([]);
  });

  test("every allowlisted file is one the gate actually scans (an unscanned entry exempts nothing)", () => {
    const scanned = new Set(gated);
    const unreachable = entries.map(([f]) => f).filter((f) => !scanned.has(f));
    expect(unreachable).toEqual([]);
  });

  test("no allowlisted file is exempt (test code is out of scope, so an entry for it is dead weight)", () => {
    expect(entries.map(([f]) => f).filter((f) => isExempt(f))).toEqual([]);
  });

  test("every entry carries at least one reason", () => {
    expect(entries.filter(([, reasons]) => reasons.length === 0).map(([f]) => f)).toEqual([]);
  });

  test("every reason stands on its own, or names the shared class that carries it", () => {
    // Two floors, deliberately. A reason opening with `Rn` inherits a paragraph from
    // SHARED_REASONS and only has to name the site — `R7 · runChat.` is a complete justification
    // because R7 explains the whole nine-site cluster. A reason with no class behind it is the
    // only thing a reader gets, so it has to be a sentence. This is what keeps "defensive" from
    // ever being a valid entry.
    const thin = entries.flatMap(([file, reasons]) =>
      reasons
        .map((r, i) => [i, r.trim()] as const)
        .filter(([, r]) => r.length < (sharedReasonRef(r) === undefined ? 60 : 10))
        .map(([i]) => `${file}[${i}]`),
    );
    expect(thin).toEqual([]);
  });

  test("every `Rn` cross-reference resolves to a defined shared reason", () => {
    const dangling = entries.flatMap(([file, reasons]) =>
      reasons
        .map((r) => sharedReasonRef(r))
        .filter((ref): ref is string => ref !== undefined && SHARED_REASONS[ref] === undefined)
        .map((ref) => `${file}: ${ref}`),
    );
    expect(dangling).toEqual([]);
  });

  test("every shared reason is still referenced by an entry (the class drains with its last member)", () => {
    // The other direction, and the one that rots silently: a hoist can retire every site in a
    // class (R14 · the `new URL` guard already went this way) and leave a reason nobody can trace
    // to a block. Failing here is the signal to delete it, exactly like an XPASS in EXPECTED_RED_FLOWS.
    const referenced = new Set(
      entries.flatMap(([, reasons]) =>
        reasons.map((r) => sharedReasonRef(r)).filter((ref): ref is string => ref !== undefined),
      ),
    );
    const orphaned = Object.keys(SHARED_REASONS).filter((key) => !referenced.has(key));
    expect(orphaned).toEqual([]);
  });

  test("every shared reason carries a non-empty body", () => {
    const empty = Object.entries(SHARED_REASONS)
      .filter(([, body]) => body.trim().length === 0)
      .map(([key]) => key);
    expect(empty).toEqual([]);
  });

  test("SCAN_ROOTS covers every workspace in package.json (a new workspace can't land unguarded)", async () => {
    const pkg = (await Bun.file(join(REPO_ROOT, "package.json")).json()) as {
      workspaces: string[];
    };
    const uncovered = pkg.workspaces.filter(
      (ws) => !SCAN_ROOTS.some((root) => ws === root || ws.startsWith(`${root}/`)),
    );
    expect(uncovered).toEqual([]);
  });

  test("the exemptions exempt what they claim to, and nothing they don't", () => {
    expect(isExempt("backend/src/foo.test.ts")).toBe(true);
    expect(isExempt("frontend/src/routes/Home.test.tsx")).toBe(true);
    expect(isExempt("frontend/e2e/harness.ts")).toBe(true);
    expect(isExempt("frontend/e2e/desktop-edit.e2e.ts")).toBe(true);
    expect(isExempt("packs/core-rulebook/entries/_helpers/test-helpers.ts")).toBe(true);
    expect(isExempt("backend/src/index.ts")).toBe(false);
    expect(isExempt("frontend/src/lib/api.ts")).toBe(false);
    // Near-misses that must NOT be swept out with the test files.
    expect(isExempt("cli/src/testWorldEnv.ts")).toBe(false);
    expect(isExempt("backend/src/testGameAuth.ts")).toBe(false);
  });

  test("no exempt file made it into the gated set", () => {
    expect(gated.filter((f) => isExempt(f))).toEqual([]);
  });
});
