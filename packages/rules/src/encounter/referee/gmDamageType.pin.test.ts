/**
 * **Pins `shared`'s hand-written `GmDamageType` against the real `DamageType`.**
 *
 * `shared/` is a leaf package and cannot import `@lancer-vtt/domain`, so the wire-side damage-type
 * vocabulary is a hand-written mirror (the same constraint `MineDamageType` lives under). A mirror
 * can drift: add a sixth `DamageType` member in `domain` and `GmDamageType` silently keeps
 * offering five, so the GM affordance quietly cannot express the new type and nothing anywhere
 * goes red.
 *
 * This file is the guard, and it is a **compile-time** one — the assertions below are type-level
 * (`Extends` both directions), so drift is a `bun run typecheck` failure, not a runtime assert
 * that only fires if someone happens to run this test. The runtime `test` body exists only to
 * give bun a case to report; the real work has already happened by the time it runs.
 *
 * **Why mutual assignability rather than equality on a literal list:** a list would have to be
 * maintained here too, which is a third copy and a third thing to drift. Asserting each union
 * extends the other pins them as *the same set* without naming the members again.
 *
 * **Both directions were measured, not assumed** (2026-08-27, against this worktree):
 *   - Deleting `"heat"` from the mirror → tsc fails at `mirrorCoversEngine`.
 *   - Adding a bogus `"sonic"` to the mirror → tsc fails at `engineCoversMirror`.
 *   - Mirror restored → green.
 * The measurement mattered: the first draft of this pin used the naive non-tupled `Extends` and
 * passed BOTH mutations. See {@link Extends} for the mechanism.
 */
import { expect, test } from "bun:test";
import type { DamageType } from "@lancer-vtt/domain";
import type { GmDamageType } from "@lancer-vtt/shared";

/** The engine's damage vocabulary minus the authoring-only placeholder — what a GM may adjudicate. */
type ConcreteDamageType = Exclude<DamageType, "variable">;

/**
 * `true` only when `A` is assignable to `B`.
 *
 * **The tuple wrappers are load-bearing, not noise.** Written the obvious way — `A extends B ?
 * true : false` — the conditional DISTRIBUTES over a union `A`, so a partial match yields
 * `true | false` (i.e. `boolean`), and `const x: boolean = true` compiles happily. The first draft
 * of this file was written that way and was measured to be hollow: dropping `"heat"` from the
 * mirror left `bun run typecheck` fully green. Wrapping both sides in a 1-tuple makes the
 * conditional non-distributive, so a partial match resolves to exactly `false` and the `const`
 * declarations below stop compiling. Re-measured after the fix: the same mutation now fails tsc
 * in this file.
 */
type Extends<A, B> = [A] extends [B] ? true : false;

// If either of these stops being `true`, the mirror has drifted and tsc fails HERE, naming this
// file — rather than surfacing as a mysteriously missing option in the GM's damage affordance.
const mirrorCoversEngine: Extends<ConcreteDamageType, GmDamageType> = true;
const engineCoversMirror: Extends<GmDamageType, ConcreteDamageType> = true;

test("shared's GmDamageType mirror is exactly domain's DamageType minus `variable`", () => {
  // The compile-time assertions above are the real proof; these keep the values live so the
  // consts are not flagged as unused, and give the case something to report.
  expect(mirrorCoversEngine).toBe(true);
  expect(engineCoversMirror).toBe(true);
});

// `"variable"` must NOT be adjudicable — it is a weapon-authoring placeholder that has to resolve
// to a concrete type before damage is ever routed. This is the one member the mirror deliberately
// omits, so pin the omission rather than trusting the two assertions above to imply it.
const variableIsNotAdjudicable: Extends<"variable", GmDamageType> = false;

test("`variable` is deliberately not a GM-adjudicable damage type", () => {
  expect(variableIsNotAdjudicable).toBe(false);
});
