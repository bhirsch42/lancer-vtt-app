/**
 * `partialCombatant` — the one audited home for a **knowingly incomplete** {@link Combatant}
 * fixture. Imported from the `@lancer-vtt/domain/testing` sub-path, never the barrel (same
 * reason as `@lancer-vtt/space/contract`: test support stays out of the production import graph).
 *
 * **What it is for.** A unit test of a function that reads two or three fields of a combatant —
 * `commandLabel` reads `name`; `weaponRangeForAim` reads `base.weapons`; the presentation
 * director reads `id`, `pos` and `base.size` — should not have to author a whole spawn to say so.
 * This builds a `Combatant` from only the fields the test exercises, and carries the cast that
 * makes that legal **once, here**, instead of at every call site.
 *
 * **It is NOT a general escape hatch.** Most fixtures in this repo are complete, or should be.
 * Before reaching for this, build the real shape (or reuse the spawn adapters): a combatant with a
 * field missing is a combatant the app cannot produce, and a test built on one passes by
 * construction. And do not "fix" a fixture that fails to typecheck by wrapping it in this — the
 * error is the point. Absence is also meaningful on this type: `base.maxHeat` and
 * `base.saveBonus` are absent *on purpose* for kinds with no heat track or no save bonus
 * (`decisions/0163`, `decisions/0168`), so omitting a field here is a claim about the unit, not
 * only a shortcut.
 *
 * **What it still checks, which a bare `as Combatant` does not.** The parameter is a
 * {@link DeepPartial} of `Combatant`, so the literal passed in keeps full **excess-property**
 * checking and field typing at every depth: a dead `save: 10` on `base`, a misspelt key, or a
 * wrong-typed value is still a compile error. Only *omission* is permitted. That is the difference
 * between this and the ~270 `as Combatant` / `as unknown as Combatant` assertions it exists to
 * replace — those switch excess-property checking off, which is how ~141 dead `base.save` writes
 * accumulated in trees that compiled green (`projects/combatant-cast-suppression.md`).
 *
 * **The smell to watch for is the call count.** `scripts/cast-gate.ts` counts `partialCombatant(`
 * call sites against a pinned budget in `scripts/cast-allowlist.ts`. The budget was sized at the
 * 8 audited sites (five `presentationDirector.*` tests, both `attackRange.test.ts` copies, and
 * `backend/src/commandLabel.test.ts`), then raised to 9 for `combatInspector.test.ts`'s
 * deliberately allegiance-less fixture (the budget's doc says why). A count growing past that means this helper is becoming the
 * next universal suppression under a nicer name; raising the budget is a claim you must be able to
 * defend in review, the same register as a `try-allowlist` entry.
 */
import type { Combatant } from "../encounter/model/combatant";

/**
 * Every property optional, recursively through plain objects. Arrays and functions are kept whole:
 * a partial *array element* is a shape no reader of `statuses` or `base.weapons` expects, and a
 * test that needs one is not a "knowingly partial combatant" any more.
 */
export type DeepPartial<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly unknown[]
    ? T
    : T extends object
      ? { [K in keyof T]?: DeepPartial<T[K]> }
      : T;

/**
 * Build a {@link Combatant} from only the fields a test exercises. See the module doc: this is
 * for a test that deliberately omits fields it does not read, not for silencing a type error.
 */
export function partialCombatant(fields: DeepPartial<Combatant>): Combatant {
  // The single allowlisted `as Combatant` in the repo (`scripts/cast-allowlist.ts`). The literal
  // was already type-checked against `DeepPartial<Combatant>` at the call site; this cast only
  // asserts the omitted fields are never read.
  return fields as unknown as Combatant;
}
