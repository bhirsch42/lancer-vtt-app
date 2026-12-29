// The `as Combatant` registry — the data `scripts/cast-gate.ts` reads, in one importable module.
//
// WHY ITS OWN FILE: same reason as `scripts/try-allowlist.ts`. The pin
// (`shared/src/castGate.test.ts`) imports the REAL registry and budget rather than scraping the
// runner's source, so it fails on genuine drift, not on a formatting change.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// WHAT THIS GATE IS FOR
// ─────────────────────────────────────────────────────────────────────────────────────────────
//
// A type assertion to `Combatant` switches excess-property checking off. In this corpus it did
// three unrelated jobs under one syntax (`projects/combatant-cast-suppression.md`):
//
//   1. suppressing excess-property checks on a fixture literal — THE DEFECT. ~141 dead
//      `base.save` writes compiled green behind it after `save` was deleted from `CombatantBase`;
//   2. standing in for a non-null assertion on an indexed read (`arr[0] as Combatant`) — the house
//      idiom is `arr[0]!`;
//   3. minting a knowingly-partial fixture — legitimate, and it now has a named home,
//      `partialCombatant()` at `@lancer-vtt/domain/testing`, which keeps excess-property checking.
//
// So the end state is: **no bare `as Combatant` anywhere except the one cast inside the helper**,
// and a pinned ceiling on how many times the helper is called.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// WHAT COUNTS, AND WHAT DELIBERATELY DOES NOT
// ─────────────────────────────────────────────────────────────────────────────────────────────
//
// Counted: an `AsExpression` or `<T>x` `TypeAssertion` whose target type is the type reference
// `Combatant` (optionally qualified, e.g. `D.Combatant`, optionally parenthesized), with or without
// an `as unknown` / `as any` hop in front of it. `x as unknown as Combatant` is ONE site, not two —
// the inner `as unknown` targets `unknown`, not `Combatant`. Two compound targets count as the
// same site, because they switch excess-property checking off on a `Combatant` exactly as the
// bare form does: a union of `Combatant` with only `undefined`/`null` (`as Combatant | undefined`),
// and an intersection with `Combatant` as a member (`as Combatant & { statuses?: unknown }`).
//
// NOT counted: any other type that merely mentions `Combatant` — `Combatant[]`,
// `Record<string, Combatant>`, `Combatant | Other`, `Combatant["kind"]`, `Partial<Combatant>`,
// `(Combatant["base"] & {…}) | undefined`. Collection casts of server reads are legitimate
// (`stack.world.resolveEncounter(…).state.combatants as Record<string, Combatant>`), and a gate
// that flags them will be switched off by the first person it annoys. The report prints these as
// an "ignored" census so the boundary stays visible. `CombatantBase` and friends are different
// identifiers and are invisible to the gate.
//
// Scope: **every** `.ts`/`.tsx` under the scan roots, test code INCLUDED — unlike `try-gate`, test
// code is this gate's whole target. Prose is invisible (AST, not regex): an `as Combatant` inside
// a comment or string contributes nothing, which is why the gate's count is lower than
// `rg 'as (unknown as )?Combatant\b'`.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// STATUS: ENFORCING
// ─────────────────────────────────────────────────────────────────────────────────────────────
//
// Landed report-only while ~270 sites still existed; enforcing since the sweep reached zero
// unallowlisted casts. `bun run lint` runs the gate, so pre-push fails on a new bare cast, a stale
// entry, or a budget overrun. `shared/src/castGate.test.ts` pins the budget to the landed call
// count, so converting a `partialCombatant()` call away means lowering the budget with it.

import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { REPO_ROOT, SCAN_ROOTS } from "./try-allowlist";

export { REPO_ROOT };

/**
 * The top-level directories the gate walks: `try-gate`'s list (which a pin keeps in step with
 * `package.json`'s workspaces) plus `codex/`, which `tsconfig.scripts.json` typechecks.
 */
export const CAST_SCAN_ROOTS = [...SCAN_ROOTS, "codex"] as const;

/** Directory names never descended into, at any depth. */
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", "build", "coverage"]);

/** Every `.ts`/`.tsx` file under the scan roots, tests included, repo-relative, sorted. */
export function castScannedFiles(): string[] {
  const out: string[] = [];
  const walk = (abs: string): void => {
    for (const name of readdirSync(abs)) {
      if (SKIP_DIRS.has(name)) continue;
      const child = join(abs, name);
      const st = statSync(child, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory()) {
        walk(child);
        continue;
      }
      if (!/\.tsx?$/.test(name)) continue;
      out.push(relative(REPO_ROOT, child).split(sep).join("/"));
    }
  };
  for (const root of CAST_SCAN_ROOTS) {
    const abs = join(REPO_ROOT, root);
    const st = statSync(abs, { throwIfNoEntry: false });
    if (st?.isDirectory()) walk(abs);
  }
  return out.sort();
}

/** Where the helper lives. Its single cast is the registry's only fixture-side entry. */
export const PARTIAL_COMBATANT_HELPER = "packages/domain/src/testing/partialCombatant.ts";

/**
 * The allowlist: repo-relative file → one reason per bare `Combatant` assertion in that file.
 * Same shape and same self-draining semantics as `TRY_ALLOWLIST` (a count above the reasons is an
 * unjustified cast; a count below is a stale entry).
 *
 * **Fixtures get no entries.** Job 3 was resolved as "a contained cast, not an allowlist
 * registry" — the 8 legitimate partial fixtures route through the helper, so no test file belongs
 * here. The entries below are the helper plus the only NON-TEST sites the AST walk finds: the two
 * `masking.ts` casts found when the gate landed, and `migrate.ts`'s blob cast, counted once
 * intersections were. They are narrowing casts in production code, not fixtures at all (a fourth job
 * the project's three-job census did not count, because it was measured over fixtures). An entry
 * for any other file needs a reason that survives the question "why is this not
 * `partialCombatant()`, a `!`, a type guard, or a complete fixture?"
 */
export const CAST_ALLOWLIST: Record<string, string[]> = {
  [PARTIAL_COMBATANT_HELPER]: [
    "The helper's own cast: `DeepPartial<Combatant>` → `Combatant`. The literal was already checked against the deep-partial at the call site (excess properties and field types at every depth), so this asserts only that the omitted fields are never read.",
  ],
  "frontend/src/lib/encounter/combatWindows/masking.ts": [
    "`assertUnmasked`: `ProjectedCombatant` → `Combatant` after two runtime guards (`isMaskedCombatant`, `isHpVisible`) that throw on the masked and HP-hidden arms. TS does not carry `isHpVisible(c.current)`'s narrowing back onto `c`, so the cast restates what the guards verified. Not a fixture; no literal is involved.",
    "`widenHpHidden`: `Combatant | HpHiddenCombatant` → `Combatant` for consumers that never read live current-HP. `HpHiddenCombatant` differs from `Combatant` only in that field, and callers reach it only after the masked branch returned. Not a fixture; no literal is involved.",
  ],
  "packages/domain/src/encounter/migrate.ts": [
    "`migrateCombatants`: a stored blob of any older schema version (`object`, after the null/typeof guard) → `Combatant & { statuses?: unknown }`, so the per-version folds that follow can read and rewrite it. The fields the folds touch are exactly the ones the stored shape may not match yet, so no complete type exists to check against. Not a fixture; no literal is involved.",
  ],
};

/**
 * Ceiling on `partialCombatant(` call sites outside {@link PARTIAL_COMBATANT_BUDGET_EXEMPT}.
 *
 * Sized at the 8 audited job-3 sites: the five `frontend/src/lib/encounter/presentationDirector.*`
 * tests, `frontend/src/lib/encounter/attackRange.test.ts`, `packages/domain/src/encounter/
 * attackRange.test.ts`, and `backend/src/commandLabel.test.ts`. Plus a ninth, raised from 8 in
 * Phase 3.4b: `frontend/src/lib/encounter/combatInspector.test.ts`'s "unknown allegiance on either
 * side stands the willing-ally wall down" fixture, which drops the required `allegiance` on purpose
 * to pin a runtime guard for missing data. A deliberately absent required field that tests a
 * runtime guard is a knowingly-partial fixture, the job this helper exists for. Pinned at the
 * landed count (`shared/src/castGate.test.ts` asserts equality). Growth past it is the smell the helper's doc warns about: the helper
 * becoming the next universal suppression.
 */
export const PARTIAL_COMBATANT_BUDGET = 9;

/** Files whose calls do not spend the budget: the helper's own unit test. */
export const PARTIAL_COMBATANT_BUDGET_EXEMPT: readonly string[] = [
  "packages/domain/src/testing/partialCombatant.test.ts",
];
