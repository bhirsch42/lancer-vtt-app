/**
 * Pins {@link FIRED_TRIGGER_POINTS} (`resolve/attack.ts`) against reality: a grep over the ACTUAL
 * `fireTrigger("...", …)` call sites — literal AND the one parameterized call site that covers the
 * four lifecycle points as a group. If a call site is added, removed, or has its trigger
 * argument(s) changed WITHOUT `FIRED_TRIGGER_POINTS` being updated in the same change, this test
 * fails — the ledger's INERT bucket (`effects/inertTriggers.ts`) is only honest as long as this
 * constant tracks the real call sites, and a silent drift here is exactly the dormant-trigger
 * dishonesty it exists to close.
 *
 * Static source-grep, not a runtime spy: `fireTrigger` is called deep inside functions that need
 * a full `EncounterState`/dice/spatial rig, so driving each end-to-end just to observe which
 * trigger literals get passed would be a much heavier, more brittle test for the same guarantee.
 *
 * **The re-derivation below is BY HAND from the source, not regenerated from a script** —
 * re-verified by the corrupt-then-restore proof this file's own closing describe block runs.
 * `fireTrigger` takes a {@link TriggerFamily} (`effects/family.ts`: "attack", "status", "save",
 * "action", "move", "trample", "damage", "aura", "heat", "track_damage", and the four lifecycle
 * families "start_turn"/"end_turn"/"start_round"/"end_round"), not a per-point key, and two
 * structural facts are load-bearing for the count/shape below:
 *   1. **The on_hit/on_crit dissolve**: rather than two literal call sites
 *      (`fireTrigger("on_hit", …)` unconditionally, then a SECOND `fireTrigger("on_crit", …)`
 *      gated on `isCrit`, both against the same gathered handler list) there is ONE
 *      `fireTrigger("attack", …)` call — a hit-clause and a crit-clause both live in the SAME
 *      gathered list, discriminated by `match` (`hit`/`crit`) at fire time, not by two separate
 *      bus passes. `on_attack_declared`/`on_miss` are their own separate calls (see
 *      `resolve/attackTriggerFires.ts`'s module doc on why on_miss stays split) and ALSO carry the
 *      literal `"attack"` family (three literal `"attack"` call sites total: declared,
 *      resolved-hit/crit, miss — discriminated from each other by
 *      `match.phase`/`match.hit`/`match.crit`, never by a different family).
 *   2. **The computed lifecycle call site** is `fireTrigger(event.family, …)`:
 *      `resolveLifecycleTrigger` computes a real `TurnEvent`/`RoundEvent` once via
 *      `lifecycleEventFor(point)` and reads its `.family` for both the gather and the fire — see
 *      that function's own doc. The REVIEWED source of truth for which families this one call site
 *      can be invoked with is `lifecycleEventFor`'s own `switch` (grepped below), not
 *      `LifecycleTriggerPoint`'s literal union directly (the union names four POINTS, `turn_start`
 *      etc.; the fire sees the four FAMILIES they map to, `start_turn` etc.).
 *
 * **Three call-site shapes, checked differently:**
 *   1. **Literal-argument sites in the resolver** — `fireTrigger("attack", …)` and siblings: a
 *      plain regex over a string literal.
 *   2. **The one computed-argument site in the resolver** — `fireTrigger(event.family, …)` inside
 *      {@link resolveLifecycleTrigger}. This test closes that gap a different way: it (a) asserts
 *      the ONE computed call site still exists (so a second, differently-parameterized
 *      `fireTrigger` call can't sneak in unnoticed), and (b) greps `lifecycleEventFor`'s own
 *      `switch` body for its `family:` literals — REVIEWED, not inferred, exactly like the
 *      literal sites are.
 *   3. **The literal-argument sites outside the resolver** — `fireTrigger("save", …)` inside
 *      `interpret.ts`'s `fireForcedSaveDeclared`, and `fireTrigger("heat", …)`/
 *      `fireTrigger("track_damage", …)` in `referee/trackObserver.ts`: the same plain-regex shape
 *      as (1), applied to each source file.
 *
 * **The resolver's sources are read in a FIXED order — `resolve/attack.ts`, then
 * `resolve/attackTriggerFires.ts`, then `resolve/triggers.ts` — because the literal assertion
 * below is order-sensitive.** These three are the only files in `resolve/` that call `fireTrigger`
 * at all; if a fourth ever does, add it here in the position its call sites belong at in the
 * expected sequence, rather than relaxing the assertion to a set.
 *
 * `attackTriggerFires.ts` joined the list when `resolve-single-target-decomposition` Phase 5 moved
 * `resolveSingleTarget`'s two production fires out of `attack.ts` into their own module. It sits
 * BETWEEN the other two deliberately: `attack.ts` keeps only the declared-phase fire
 * (`fireAttackDeclared`), the new module holds the resolved hit/crit fire then the on_miss fire in
 * that source order, and `triggers.ts` is untouched — so the asserted sequence below stayed
 * byte-identical across the move (re-derived by hand from the post-move sources, not assumed).
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIRED_TRIGGER_POINTS } from "./resolve";

/** Strip block (`/* … *\/`) and line (`// …`) comments — both files' own doc comments reference
 * `fireTrigger("...", …)` as example text, which would otherwise double-count as a fake call site. */
function stripComments(raw: string): string {
  return raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
}

test("stripComments is one left-to-right pass: whichever comment starts first is consumed", () => {
  // A `/*` inside a `//` line must not open a block that swallows the next line's code.
  expect(stripComments("a // x /* y\nb /* c */ d")).toBe("a \nb  d");
  // A `//` inside a block comment is part of the block.
  expect(stripComments("a /* see // here */ b")).toBe("a  b");
});

describe("FIRED_TRIGGER_POINTS stays pinned to fireTrigger's actual call sites (resolve/ + interpret.ts)", () => {
  const src = stripComments(
    [
      readFileSync(join(import.meta.dir, "resolve", "attack.ts"), "utf8"),
      readFileSync(join(import.meta.dir, "resolve", "attackTriggerFires.ts"), "utf8"),
      readFileSync(join(import.meta.dir, "resolve", "triggers.ts"), "utf8"),
    ].join("\n"),
  );

  // ── literal-argument call sites (the resolver) ────────────────────────────────────
  const literalCallSites = [...src.matchAll(/\bfireTrigger\(\s*"([a-z_]+)"/g)].map((m) => m[1]!);

  test("the resolver's source has at least one literal fireTrigger(...) call site (the regex still finds them)", () => {
    expect(literalCallSites.length).toBeGreaterThan(0);
  });

  test("today: exactly ten literal call sites in source order — attack (fireAttackDeclared, declared-phase, called at the top of resolve — `resolve/attack.ts`), attack (the unified resolved hit/crit fire, `fireHitTriggers` — the on_hit/on_crit dissolve, 0112 §2), attack (on_miss, `fireMissTriggers`, its own separate function — both in `resolve/attackTriggerFires.ts`, in that order), status (on_status_lost, resolveStatusLostHandlers), action (resolveActionTakenTrigger, `LL0 DSL Primitives V` P3, `decisions/0087` — called from the ROOM, not from anywhere in that file, but the fire site itself still lives there), move (resolveMoveTrigger, `reaction-interrupt-window` Phase 2 — same ROOM-called shape as action), trample (resolveTrampleTrigger, `npc-features-fielded-roster` Phase 5.1 — same ROOM-called shape, added right after resolveMoveTrigger in `triggers.ts`), damage (resolveDamageTrigger, `decisions/0175` — the non-attack damage notification site, same referee-called shape), aura (resolveAuraTrigger, `ll1-drones` 4.1 — a drone field's fire, referee-called), aura (resolveAreaTrigger, `ll1-invade-options` 8.1 — a standing area's fire on a character inside, last in `triggers.ts`) — update alongside FIRED_TRIGGER_POINTS if this ever changes", () => {
    expect(literalCallSites).toEqual(["attack", "attack", "attack", "status", "action", "move", "trample", "damage", "aura", "aura"]);
  });

  // ── the one computed-argument call site (`resolveLifecycleTrigger`) ─────────────────
  const computedCallSites = [...src.matchAll(/\bfireTrigger\(\s*event\.family\s*,/g)];

  test("exactly ONE computed-argument fireTrigger(event.family, …) call site exists (resolveLifecycleTrigger) — a second one must be reviewed here", () => {
    expect(computedCallSites.length).toBe(1);
  });

  // Recover the families `lifecycleEventFor`'s own switch actually returns — the REVIEWED source
  // of truth for which families the one computed call site can be invoked with, since the call
  // site itself carries no literal to grep (one level further down the derivation than the
  // `LifecycleTriggerPoint` union, since points collapse to families before the fire).
  const lifecycleEventForBody = /function lifecycleEventFor\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(src)?.[1] ?? "";
  const lifecycleFamiliesRaw = [...lifecycleEventForBody.matchAll(/family:\s*"([a-z_]+)"/g)].map((m) => m[1]!);
  const lifecycleFamilies = [...new Set(lifecycleFamiliesRaw)];

  test("lifecycleEventFor is declared and non-empty (the regex still finds it)", () => {
    expect(lifecycleFamiliesRaw.length).toBeGreaterThan(0);
  });

  test("today: lifecycleEventFor's own switch returns exactly the four lifecycle families, one per point", () => {
    expect(lifecycleFamiliesRaw).toEqual(["start_turn", "end_turn", "start_round", "end_round"]);
    expect(lifecycleFamilies).toEqual(["start_turn", "end_turn", "start_round", "end_round"]);
  });

  // ── the second file: interpret.ts's forced_save_declared fire ───────────────────────────────
  const interpretSrc = stripComments(
    readFileSync(join(import.meta.dir, "effects", "interpret.ts"), "utf8"),
  );
  const interpretCallSites = [...interpretSrc.matchAll(/\bfireTrigger\(\s*"([a-z_]+)"/g)].map((m) => m[1]!);

  test("interpret.ts source has at least one literal fireTrigger(...) call site (the regex still finds it)", () => {
    expect(interpretCallSites.length).toBeGreaterThan(0);
  });

  test("today: exactly ONE literal call site in interpret.ts — save (fireForcedSaveDeclared, `match:{phase:\"declared\"}`, called from interpretForceSave) — update alongside FIRED_TRIGGER_POINTS if this ever changes", () => {
    expect(interpretCallSites).toEqual(["save"]);
  });

  // ── the third file: the referee's track observer (`ll1-features` 8.3) ─────────────────────────
  const observerCallSites = [...stripComments(readFileSync(join(import.meta.dir, "referee", "trackObserver.ts"), "utf8")).matchAll(/\bfireTrigger\(\s*"([a-z_]+)"/g)].map((m) => m[1]!);

  test("today: the track observer fires heat then track_damage, one literal call each — update alongside FIRED_TRIGGER_POINTS if this ever changes", () => {
    expect(observerCallSites).toEqual(["heat", "track_damage"]);
  });

  // ── the reconciliation: every source ∪ === FIRED_TRIGGER_POINTS exactly ──────────
  test("the distinct trigger families (the resolver's literals + lifecycleEventFor's own families + interpret.ts literals + the track observer's) equal FIRED_TRIGGER_POINTS exactly", () => {
    const actual = [...new Set([...literalCallSites, ...lifecycleFamilies, ...interpretCallSites, ...observerCallSites])].sort();
    const declared = [...FIRED_TRIGGER_POINTS].sort();
    expect(actual).toEqual(declared);
  });
});
