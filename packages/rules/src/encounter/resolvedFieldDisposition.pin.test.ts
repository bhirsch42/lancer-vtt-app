/**
 * **Every field of {@link Resolved} has a declared disposition at the area fan-out, and this pin
 * is what says the list stays complete.**
 *
 * `area-attack-resource-cap-consume` exists because {@link resolveAreaAttack} resolves one
 * sub-resolution per caught target and then keeps only *some* of what each one produced. For years
 * it kept exactly two fields (`command.steps`, `warnings`) and dropped the rest on the floor — two
 * of those drops were live rules defects (a printed 1/round rider that re-fired at full budget on
 * every Blast; a defender who Braced against a Blast and kept their reaction), and both were
 * invisible because nothing anywhere stated what the fan-out was supposed to do with each field.
 * The project's audit answered that question once, on 2026-09-06. **This file is what keeps the
 * answer true**: add a field to `Resolved` without saying how the fan-out treats it and this test
 * fails, naming the map to add it to.
 *
 * **The four dispositions** (see {@link FAN_OUT_DISPOSITIONS}):
 *   - `collected-by-the-fan-out` — every sub-resolution may produce one, and `resolveAreaAttack`
 *     must gather them across the loop. **This is the bucket the defects were in.** A new field
 *     here needs a line in the target loop, not just a map entry.
 *   - `owned-by-the-fan-out` — `resolveAreaAttack` computes it itself, once, from the template; no
 *     sub-resolution contributes.
 *   - `owned-by-resolve` — settled one level up in `resolve()` (or by the shared ledger it threads
 *     by reference), after the area/single-target dispatch. `resolveAreaAttack` must NOT touch it.
 *   - `not-an-attack-field` — produced only by non-attack emitters (the burn tick); no attack
 *     resolution sets it, so `resolveAreaAttack` must NOT touch it either.
 *
 * **The map is not the whole check** — a map read alone would let someone declare a new field
 * `collected-by-the-fan-out` and never write the collect. So each disposition is also checked
 * against `resolveAreaAttack`'s actual body: the two `*-by-the-fan-out` buckets must appear in it,
 * and `owned-by-resolve` must not. Static source-grep for the same reason
 * `firedTriggerPoints.pin.test.ts` is one: driving every field end-to-end needs a full
 * state/dice/spatial rig per field, for a weaker guarantee.
 *
 * Scope note: the field list is read off `Resolved` only. `NeedsDecision` is the other arm of
 * `ResolveResult` and never reaches the fan-out's `return` (the non-interactive sub-resolutions
 * can't raise one, and the loop's own guard `continue`s past a non-`"resolved"` sub anyway).
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * **The disposition map.** One entry per member of `Resolved`, keyed by field name. Populated from
 * the `area-attack-resource-cap-consume` tracker's audit table (measured against `resolve/types.ts`
 * on 2026-09-06). **If this test sent you here: pick the bucket your new field belongs in, add the
 * entry, and then go make `resolveAreaAttack` actually do that** — a `collected-by-the-fan-out`
 * entry with no line in the target loop is the exact shape of the two defects this file exists to
 * prevent.
 */
const FAN_OUT_DISPOSITIONS: Record<string, "collected-by-the-fan-out" | "owned-by-the-fan-out" | "owned-by-resolve" | "not-an-attack-field"> = {
  // Pushed per caught target inside `for (const tid of targetIds)`.
  command: "collected-by-the-fan-out", // via `steps` — the fan-out builds its own command from them
  steps: "collected-by-the-fan-out",
  warnings: "collected-by-the-fan-out",
  // Each sub-resolution raises its cap uses as events on the shared ledger, and
  // `resolve()`'s settlement collapses them to one entry per (carrier, key) — `decisions/0173`,
  // `decisions/0211`.
  resourceCapConsumeSteps: "owned-by-resolve",
  // Each sub-resolution raises its reaction uses on the shared ledger (`useReaction`), and
  // `resolve()` settles them in raise order, deliberately NOT deduped: each entry is a different
  // reactor spending their own reaction (see `attack.ts`'s fan-out comment).
  reactionSpentBy: "owned-by-resolve",
  // Plain concat of every caught target's queued forced attacks; the referee runs them once
  // against the fan-out's post-state (`npc-features-fielded-roster` Phase 13.2).
  forcedAttacks: "collected-by-the-fan-out",
  // `template.site ?? template.toward` — the fan-out's own template anchor, computed once.
  areaOrigin: "owned-by-the-fan-out",
  // `resolve()`, after dispatch — a Blast declares ONCE, so the fan-out must not add its own.
  ordinalIncrement: "owned-by-resolve",
  // Read off the ONE `ResolutionLedger` `resolve()` threads by reference into every sub-resolution.
  answeredDirectionPromptId: "owned-by-resolve",
  // Set only by NON-attack emitters (`decisions/0175`) — the attack path fires its notification
  // clauses through the reaction window instead, so the fan-out must never produce it.
  damaged: "not-an-attack-field",
  // An activation's own move, or the walk an on-hit clause forces on a caught target (Puppet
  // System); the fan-out keeps the last caught target's walk.
  movePath: "collected-by-the-fan-out",
  // Set only by `resolveActivate` (`decisions/0162`'s gated / declined / ran).
  disposition: "not-an-attack-field",
  unmetCondition: "not-an-attack-field",
};

/**
 * The union discriminant — structural, not bookkeeping, so it gets no disposition. Asserted to be
 * exactly this one name below, so the exemption can't be quietly widened into a way of skipping a
 * real field.
 */
const EXEMPT_FIELDS = ["kind"];

/** Strip block and line comments — the field docs quote other field names via `{@link …}`. */
function stripComments(raw: string): string {
  return raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
}

describe("every Resolved field has a declared disposition at the area fan-out", () => {
  const typesSrc = stripComments(readFileSync(join(import.meta.dir, "resolve", "types.ts"), "utf8"));
  const resolvedBody = /export type Resolved = \{([\s\S]*?)\n\}/.exec(typesSrc)?.[1] ?? "";
  // Line-anchored, so the inline nested members of `reactionSpentBy`'s own object type
  // (`{ combatantId: string; name: string }`) are not mistaken for top-level fields.
  const fields = [...resolvedBody.matchAll(/^\s*(\w+)\??:/gm)].map((m) => m[1]!);

  test("the Resolved type is found and its fields are readable (the regex still works)", () => {
    // Without this, a rename of the type or a reformat that breaks the regex would empty `fields`
    // and every reconciliation below would pass vacuously.
    expect(fields.length).toBeGreaterThan(4);
    expect(fields).toContain("kind");
    expect(fields).toContain("steps");
  });

  test("the exemption list is exactly the union discriminant — nothing else may skip a disposition", () => {
    expect(EXEMPT_FIELDS).toEqual(["kind"]);
  });

  test("no Resolved field is missing a disposition (add it to FAN_OUT_DISPOSITIONS in this file)", () => {
    const undeclared = fields
      .filter((f) => !EXEMPT_FIELDS.includes(f) && FAN_OUT_DISPOSITIONS[f] === undefined)
      .map(
        (f) =>
          `Resolved.${f} has NO DISPOSITION. Add "${f}" to FAN_OUT_DISPOSITIONS in ` +
          `packages/rules/src/encounter/resolvedFieldDisposition.pin.test.ts: "collected-by-the-fan-out" ` +
          `(resolveAreaAttack must gather it across the target loop), "owned-by-the-fan-out" ` +
          `(resolveAreaAttack computes it itself), "owned-by-resolve" (settled above the ` +
          `area/single-target dispatch — the fan-out must not touch it), or "not-an-attack-field" ` +
          `(only non-attack emitters set it). A "collected" entry also ` +
          `needs a real line in resolveAreaAttack's for-loop; the map alone is not the fix.`,
      );
    expect(undeclared).toEqual([]);
  });

  test("no disposition names a field Resolved no longer has (delete the stale entry)", () => {
    const stale = Object.keys(FAN_OUT_DISPOSITIONS)
      .filter((f) => !fields.includes(f))
      .map((f) => `FAN_OUT_DISPOSITIONS declares "${f}", which is no longer a field of Resolved — remove it.`);
    expect(stale).toEqual([]);
  });

  // ── the dispositions are checked against resolveAreaAttack's actual body ─────────────

  const attackSrc = stripComments(readFileSync(join(import.meta.dir, "resolve", "attack.ts"), "utf8"));
  const fanOutBody = /function resolveAreaAttack\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(attackSrc)?.[1] ?? "";

  test("resolveAreaAttack's body is found (the regex still works)", () => {
    expect(fanOutBody).toContain("for (const tid of targetIds)");
  });

  test("every collected-or-owned-by-the-fan-out field actually appears in resolveAreaAttack", () => {
    // The half a map cannot state: declaring a field "collected" and never writing the collect is
    // precisely how `resourceCapConsumeSteps` and `reactionSpentBy` were dropped.
    const missing = Object.entries(FAN_OUT_DISPOSITIONS)
      .filter(([, d]) => d === "collected-by-the-fan-out" || d === "owned-by-the-fan-out")
      .filter(([f]) => !fanOutBody.includes(f))
      .map(([f, d]) => `Resolved.${f} is declared "${d}" but its name never appears in resolveAreaAttack's body.`);
    expect(missing).toEqual([]);
  });

  test("no owned-by-resolve or not-an-attack-field field is touched by resolveAreaAttack", () => {
    const trespassing = Object.entries(FAN_OUT_DISPOSITIONS)
      .filter(([, d]) => d === "owned-by-resolve" || d === "not-an-attack-field")
      .filter(([f]) => fanOutBody.includes(f))
      .map(([f, d]) => `Resolved.${f} is declared "${d}" but resolveAreaAttack mentions it — one of the two is wrong.`);
    expect(trespassing).toEqual([]);
  });
});
