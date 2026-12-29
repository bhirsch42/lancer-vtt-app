/**
 * The **inert-trigger check** — distinct from `coverage.ts`'s atom/predicate/tier
 * classification (see its "Gotchas"). An authored `triggered` clause is **inert** when its `on`
 * family is NOT one of the families production actually consumes it at — via `fireTrigger`
 * (`FIRED_TRIGGER_POINTS`, defined in `resolve/attack.ts`) OR via a
 * registry-level gather OUTSIDE that bus (`REGISTRY_CONSUMED_TRIGGER_POINTS`,
 * `reactionRegistry.ts`'s `gatherReaction` interception window). An inert clause loads,
 * validates, and silently never runs — `coverage.ts` would otherwise call it "mechanized"
 * (every atom op it uses is implemented) with no signal that it's dead code. This check is
 * orthogonal to coverage's tiers: a clause can be both mechanized-by-vocabulary AND
 * inert-by-trigger, and that combination is exactly the dishonesty `lvtt overlay coverage`
 * would otherwise paper over.
 *
 * **Two distinct "consumed" categories, ONE combined liveness check.** `firedTriggerPoints`
 * and `registryConsumedPoints` are DIFFERENT firing mechanisms (the unconditional trigger bus
 * vs. an interception window that composes/prompts) — kept as two separate parameters (rather
 * than asking each caller to pre-union them) so a caller can tell, from the call site alone,
 * which mechanism it's vouching a point through. This function just needs the union: a clause
 * is inert iff its trigger is in NEITHER set.
 *
 * Deliberately parameterized rather than importing `resolve.ts`/`reactionRegistry.ts`
 * directly: both reach back into the `effects` barrel this module is re-exported through
 * (`reactionRegistry.ts` and the `resolve/` modules behind the facade all import from it), so a
 * direct import here would be circular. The CLI (`overlay-cli.ts`) wires `FIRED_TRIGGER_POINTS` +
 * `REGISTRY_CONSUMED_TRIGGER_POINTS` in from `@lancer-vtt/rules`.
 */

import type { OverlayEntry } from "./atoms";
import type { TriggerFamily } from "./family";

/**
 * One inert `triggered` clause: an authored effect bound to a trigger family that never fires.
 *
 * Keyed on {@link TriggerFamily} — INERT is strongest at this granularity, because a family
 * either fires or it doesn't, whereas a `match` can never be inert on its own.
 */
export type InertTrigger = {
  /** The overlay entry id the clause belongs to. */
  entry: string;
  /** The clause's index within the entry's `effects[]` (stable address, mirrors `ClauseCoverage.clause`). */
  clause: number;
  /** The declared trigger family the clause is bound to (not in `firedTriggerFamilies` ∪ `registryConsumedFamilies`). */
  trigger: TriggerFamily;
};

/**
 * Walk an overlay's authored entries and report every `triggered` clause bound to a trigger
 * point NOT in `firedTriggerPoints` ∪ `registryConsumedPoints` — the dormant-trigger dishonesty,
 * made visible instead of silently absorbed into "mechanized". Pure, read-only, deterministic
 * (stable input order in, stable output order out — no sort needed since it's a single pass).
 * `registryConsumedPoints` defaults to `[]` so a 2-arg call site (a production-bus-only check)
 * keeps behaving as if the registry set were empty.
 */
export function inertTriggeredClauses(
  entries: readonly OverlayEntry[],
  firedTriggerPoints: readonly TriggerFamily[],
  registryConsumedPoints: readonly TriggerFamily[] = [],
): InertTrigger[] {
  const fired = new Set<TriggerFamily>([...firedTriggerPoints, ...registryConsumedPoints]);
  const out: InertTrigger[] = [];
  for (const entry of entries) {
    entry.effects.forEach((clause, i) => {
      if (clause.kind === "triggered" && !fired.has(clause.on)) {
        out.push({ entry: entry.id, clause: i, trigger: clause.on });
      }
    });
  }
  return out;
}

/**
 * Render the INERT bucket as a compact human-readable block — its own labeled section so it
 * can't be mistaken for one of `coverage.ts`'s mechanized/advisory/manual tiers. `lvtt overlay
 * coverage` prints this alongside the tier tally + the built-ins ledger.
 */
export function renderInertTriggers(inert: readonly InertTrigger[]): string {
  const lines: string[] = [];
  if (inert.length === 0) {
    lines.push("INERT (authored `triggered` effects bound to a never-firing trigger point): (none)");
    return lines.join("\n");
  }
  lines.push(`INERT (authored \`triggered\` effects bound to a never-firing trigger point) — ${inert.length}:`);
  for (const t of inert) {
    lines.push(`    ${t.entry}#${t.clause} trigger="${t.trigger}" — loads, validates, never runs`);
  }
  return lines.join("\n");
}
