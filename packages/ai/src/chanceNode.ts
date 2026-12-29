/**
 * **Explicit chance-node bucketing** — instead of folding an attack's value at the search leaf,
 * an attack-bearing macro-move realizes each exact d20 outcome bucket (miss / hit / crit) as a
 * REAL post-attack state via the referee family (forced dice), weights each by
 * {@link evaluateAttackEv}'s own `pHit`/`pCrit`/`pMiss`, and hands the caller (`search.ts`'s
 * `minimax`) one concrete state per bucket to recurse into.
 *
 * **Bucket weights reuse `evaluateAttackEv`, not a bare `hitCritProbabilities` call.**
 * `evaluateAttackEv` (`ev.ts`) already folds cover/Smart/Invisible/Resistance on top of the exact
 * d20 math `hitCritProbabilities` (`probability.ts`) computes — reading `pHit`/`pCrit`/`pMiss`
 * straight off its return keeps the bucket weights and the 1-ply advisor's own EV bonus
 * numerically consistent by construction (an Invisible target's extra 50% pre-roll miss chance,
 * for instance, is already folded into `pMiss` this way, with no second multiply here).
 *
 * **Referee composition.** Each bucket's realization is one `DirectRefereeHandle.submitSync` call
 * (`./directRefereeHandle.ts`'s synchronous core) — the SAME `refereeIntent`/`refereeMove` entry
 * points the live room dispatches to, composed directly rather than re-derived, and kept fully
 * SYNCHRONOUS (no `await`) so a tight search recursion (thousands of applies at depth 2) isn't
 * paying Promise microtask overhead in the hot loop. This is not a shadow referee: the underlying
 * `refereeIntent`/`refereeMove`/`refereeCommand` are pure synchronous functions, so `submitSync`
 * is the same class the codebase already trusts, minus a Promise wrapper.
 *
 * **Damage-within-a-bucket:** the d20 AXIS is realized exactly (a concrete, analytically-chosen
 * d20 + accuracy-die roll that lands in the intended band); the DAMAGE axis is realized at
 * **expectation**, reusing the SAME closed-form toolkit (`damageDicePool` +
 * `topNDiceSumDistribution` + `expectedValue`, `probability.ts`) `ev.ts`'s own damage folding
 * calls — never a re-derivation. Concretely: compute the bucket's expected damage-DICE sum
 * (pre-bonus, pre-mitigation) for the relevant `(count, sides, isCrit, overkill)` shape, then
 * force EVERY rolled die of that shape to the SAME integer face `round(expectedSum / count)`
 * (clamped into the die's legal range). Since every rolled die shows the identical value,
 * `roll()`'s keep-highest tie-break is moot for a crit's doubled pool, and the realized total is
 * exactly `count * face` — the closest achievable-with-equal-dice approximation to the toolkit's
 * exact expectation. Every OTHER mechanic (mitigation, Resistance, Overkill heat,
 * destruction/wreck/ejection followups) flows through the REAL referee/`resolve()` pipeline
 * untouched: only the dice INPUTS are pinned, never the math applied to them.
 *
 * **Scope boundary (deliberate, not silently dropped — mirrors `advisor.ts`'s own precedent):**
 * a macro-move's attack leg only gets a true chance node when it resolves to a real LOADOUT
 * weapon with a concrete (non-`variable`) damage type. A synthetic melee-action profile (Ram /
 * Grapple / Improvised Attack — no `base.weapons` entry; the resolver's own unexported
 * `MELEE_ACTION_ATTACKS` table holds the real profile, the same gap `advisor.ts`'s
 * `rankMacroMoves` documents and leaves unscored) and a `variable`-damage weapon (no concrete
 * face to force without also modeling the resolver's own choose-prompt) both return `null` here —
 * the caller (`search.ts`) falls back to a folded-leaf projection for those macro-moves. Also out
 * of scope: Barrage/multi-attack generality (the generator only ever emits ≤1 attack per
 * macro-move).
 *
 * **Mid-resolution prompts** — a real live-room possibility this handles best-effort rather than
 * ignoring. A bucket's forced-dice submission can legitimately raise a `needs_decision` (an
 * eligible Brace offer, an Overwatch checkpoint, a variable-damage-type choice on a RIDER — the
 * primary weapon's own type is already concrete here). This module answers it the SAME way
 * `promptPolicy.ts`'s `answerPrompt` does — `decidePromptAnswer` + `withRecordedChoice`, reused
 * verbatim — just looped synchronously over `DirectRefereeHandle.submitSync` instead of
 * `MatchHandle.submit()`. If a prompt truly can't be answered (an unhandled shape, or the answer
 * loop doesn't converge), that ONE bucket degrades to the pre-attack (position-only) state rather
 * than crashing the whole search or guessing — a documented gap, not a silent wrong answer. The
 * correctness/value-add proof fixtures (`chanceNode.test.ts`, `search.test.ts`) are deliberately
 * built so this path is never exercised (NPC targets can't Brace — `reactionRegistry.ts`'s
 * `BRACE_OFFER.eligible` gates on `target.kind === "mech"` — and no third unit is positioned to
 * raise an Overwatch checkpoint).
 *
 * **A mismatched bucket degrades the same way; it must NOT throw.** `pickToHitDice`'s realization
 * is built from `toHitInputsFor`'s netAcc, which folds cover/Smart/Resistance plus the general
 * overlay-modifier fold (Lock On/Impaired/Braced accuracy, Stunned's evasion cap) — so a realized
 * roll landing in a different bucket than intended is rare, but the degrade path stays as the
 * honest fallback for whatever the fold doesn't reach. **Throwing here is the wrong failure mode**
 * and has been tried: a combatant picking up ordinary mid-fight Impaired (RAW: -1 accuracy) off a
 * structure-damage-table roll turns a `search.ts`-internal per-bucket accuracy gap into a HARD
 * CRASH of the entire match, which real multi-round play makes common rather than rare. That ONE
 * bucket falls back to the pre-attack state — a conservative, honest "couldn't realize this
 * outcome cleanly," not a fabricated number — and the search carries on.
 */
import type { Combatant, EncounterState, ResolvedStep } from "@lancer-vtt/domain";
import type { Compendium } from "@lancer-vtt/compendium";
import { type DiceSource, type LoadedOverlay } from "@lancer-vtt/rules";
import { damageDicePool, expectedValue, topNDiceSumDistribution } from "./probability";
import { evaluateAttackEv, toHitInputsFor } from "./ev";
import { DirectRefereeHandle } from "./directRefereeHandle";
import type { MatchObservation } from "./matchHandle";
import { decidePromptAnswer, withRecordedChoice } from "./promptPolicy";
import type { MacroMove } from "./generator";

export type Bucket = "miss" | "hit" | "crit";

export type ChanceBucket = {
  bucket: Bucket;
  /** This bucket's probability weight (sums to ~1 across every bucket `buildAttackChanceNode` returns). */
  weight: number;
  /** The realized post-attack state (or, on an unresolvable mid-resolution prompt/rejection, the pre-attack fallback — see file header). */
  state: EncounterState;
};

export type ChanceNode = { buckets: ChanceBucket[] };

/**
 * Pick a concrete `(d20, accuracyDieMagnitude)` pair that lands `bucket` — mirrors `resolve.ts`'s
 * own documented hit/crit formula (`total = d20 + bonus + accMod`; hit iff `total >= defense`,
 * crit iff `total >= max(defense, 20)` and the attacker doesn't carry `noCrits`) closely enough to
 * pick a realization, WITHOUT re-deriving `hitCritProbabilities`'s internal band math — a small
 * brute-force search over the legal die ranges (at most 6 × 20 combinations) rather than solving
 * the threshold algebra by hand. The REAL referee is what actually adjudicates the roll;
 * {@link bucketWasRealized} below cross-checks its result against the intended bucket rather
 * than trusting this pick blindly (a mismatch degrades that bucket to the pre-attack state — see
 * file header — rather than trusting an unsound realization).
 */
export function pickToHitDice(args: { bonus: number; netAcc: number; defense: number; noCrits: boolean; bucket: Bucket }): { d20: number; accMagnitude: number } {
  const { bonus, netAcc, defense, noCrits, bucket } = args;
  const sign = netAcc === 0 ? 0 : netAcc > 0 ? 1 : -1;
  const draws = Math.abs(netAcc);
  const magnitudes = draws === 0 ? [0] : [1, 2, 3, 4, 5, 6];
  for (const mag of magnitudes) {
    const mod = sign * mag;
    for (let d20 = 1; d20 <= 20; d20++) {
      const total = d20 + bonus + mod;
      const isHit = total >= defense;
      const isCrit = isHit && total >= 20 && !noCrits;
      const got: Bucket = !isHit ? "miss" : isCrit ? "crit" : "hit";
      if (got === bucket) return { d20, accMagnitude: mag };
    }
  }
  throw new Error(
    `chanceNode: could not realize a "${bucket}" to-hit roll for bonus=${bonus} netAcc=${netAcc} defense=${defense} — this bucket's own probability should have been ~0 and never constructed`,
  );
}

/**
 * The forced per-die face for a `(count, sides)` damage instance, at expectation (this file
 * header's damage-expectation decision) — `round(E[kept sum] / count)`, clamped into the die's
 * legal face range. `E[kept sum]` is `probability.ts`'s own exact `topNDiceSumDistribution` +
 * `expectedValue`, never approximated by hand.
 */
export function computeDamageFace(args: { count: number; sides: number; isCrit: boolean; overkill: boolean }): number {
  const { count, sides, isCrit, overkill } = args;
  if (count <= 0) return 0;
  const { pool, loFace } = damageDicePool(count, isCrit, overkill);
  const dist = topNDiceSumDistribution({ m: pool, n: count, loFace, hiFace: sides });
  const expectedSum = expectedValue(dist);
  const face = Math.round(expectedSum / count);
  return Math.max(loFace, Math.min(sides, face));
}

/**
 * A `DiceSource` that realizes ONE bucket's forced roll, dispatching by `sides` (not draw
 * position — `resolve/attackPreRoll.ts` can draw an Invisible pre-roll coin BEFORE the d20, so a purely
 * positional script would misalign): the base d20 (first `sides === 20` draw only — this v1
 * scope never submits a second d20 in one op, e.g. an advantage replacement), the netAcc extra
 * accuracy/difficulty d6 pool (the first `accDraws` `sides === 6` draws), Invisible's pre-roll
 * coin (`sides === 2`, always forced to the "proceed" face — this v1 realizes the miss bucket via
 * the d20 band instead of the coin, a deliberate single-mechanism-per-bucket choice), and every
 * OTHER draw (the weapon's own damage dice, crit-doubled, any Overkill reroll of the same sides)
 * forced to `damageFace` — which this file's own damage-expectation decision guarantees is never
 * `1`, so an Overkill reroll terminates immediately rather than looping.
 */
function makeBucketDiceSource(args: { d20: number; accMagnitude: number; accDraws: number; damageFace: number }): DiceSource {
  const { d20, accMagnitude, accDraws, damageFace } = args;
  let sawD20 = false;
  let accSeen = 0;
  return {
    roll(sides: number): number {
      if (sides === 2) return 2;
      if (sides === 20 && !sawD20) {
        sawD20 = true;
        return d20;
      }
      if (sides === 6 && accSeen < accDraws) {
        accSeen++;
        return accMagnitude;
      }
      return damageFace;
    },
  };
}

/** Answer every prompt a bucket's submission raises, synchronously, over `handle.submitSync` — the SAME decision layer `promptPolicy.ts`'s `answerPrompt` composes (`decidePromptAnswer` + `withRecordedChoice`), just looped without a Promise. Returns `null` (never guesses) when a prompt is unhandled or the loop doesn't converge within a small guard bound (this v1 scope's prompts always resolve in 1-2 rounds; a runaway would mean a genuine bug, not a legitimately deep chain). */
function resolveSyncPrompts(handle: DirectRefereeHandle, initial: MatchObservation, overlay: LoadedOverlay): MatchObservation | null {
  let obs = initial;
  let guard = 0;
  while (obs.prompt) {
    if (++guard > 8) return null;
    const prompt = obs.prompt;
    const decision = decidePromptAnswer({ prompt, state: obs.state, overlay });
    if (decision.kind === "unhandled") return null;
    if (decision.kind === "checkpoint-take") {
      const sibling = handle.submitSync({ kind: "intent", intent: decision.watcherAttack });
      if (sibling.rejection) return null;
      if (sibling.prompt) {
        const resolvedSibling = resolveSyncPrompts(handle, sibling, overlay);
        if (!resolvedSibling) return null;
      }
    }
    const answered = withRecordedChoice(prompt.intent, prompt.promptId, decision.optionId);
    obs = handle.submitSync({ kind: "intent", intent: answered });
  }
  return obs;
}

/**
 * Did the realized resolution's own `to_hit` step actually land in `bucket`? — the self-
 * verification this file's header promises: the REAL referee (not this file's analytic pick) is
 * the ground truth. `false` means an unmodeled modifier (Lock On/Impaired/etc — `ev.ts`'s own
 * documented gap) shifted the real total, so this bucket's realization is unsound for the state it
 * was built against — the CALLER degrades that bucket rather than trusting it (file header's "a
 * mismatched bucket also degrades" section explains why this is not a thrown error).
 *
 * A MISSING `to_hit` step (rather than a mismatched one) is kept as a thrown error, not a silent
 * degrade — that shape means the submission never reached to-hit resolution at all for the
 * attacker/target pair this call expected, which is a real wiring bug in the caller (wrong ids,
 * wrong intent), not an unmodeled-modifier accuracy shift.
 */
function bucketWasRealized(args: { obs: MatchObservation; attackerId: string; targetId: string; bucket: Bucket }): boolean {
  const { obs, attackerId, targetId, bucket } = args;
  const toHit = obs.resolutionSteps.find(
    (s): s is Extract<ResolvedStep, { op: "to_hit" }> => s.op === "to_hit" && s.attacker === attackerId && s.target === targetId,
  );
  if (!toHit) {
    throw new Error(`chanceNode: expected a "to_hit" step for ${attackerId}->${targetId} realizing bucket "${bucket}", found none in the resolved steps`);
  }
  return toHit.result === bucket;
}

export type BuildAttackChanceNodeArgs = {
  /** The state AFTER the macro-move's own deterministic (movement) leg — `search.ts` applies `withPositionSwap` before calling this. */
  state: EncounterState;
  actorId: string;
  /** Must carry a non-null `attack` — `search.ts` only calls this for attack-bearing macro-moves. */
  move: MacroMove;
  compendium: Compendium;
  overlay: LoadedOverlay;
};

/**
 * Build the true chance node for `move`'s attack leg — one realized post-state per non-zero-
 * probability bucket (miss / hit / crit), or `null` when this move's attack falls outside the
 * documented scope (a melee-action synthetic profile, or a `variable`-damage weapon — see file
 * header). `search.ts`'s `minimax` falls back to a folded-leaf projection when this returns
 * `null`.
 */
export function buildAttackChanceNode(args: BuildAttackChanceNodeArgs): ChanceNode | null {
  const { state, actorId, move, compendium, overlay } = args;
  const attack = move.attack;
  if (!attack) return null;
  const actor: Combatant | undefined = state.combatants[actorId];
  const target: Combatant | undefined = state.combatants[attack.target.id];
  if (!actor || !target) return null;
  const weapon = actor.base.weapons?.find((w) => (w.instanceId ?? w.id) === attack.weapon);
  if (!weapon || weapon.damage.type === "variable") return null;

  const ev = evaluateAttackEv({ state, attacker: actor, target, weapon, weaponRef: attack.weapon, overlay });
  const { bonus, netAcc, defense, noCrits } = toHitInputsFor({ state, attacker: actor, target, weapon, weaponRef: attack.weapon, overlay });

  const weights: { bucket: Bucket; weight: number }[] = [
    { bucket: "miss", weight: ev.pMiss },
    { bucket: "hit", weight: Math.max(0, ev.pHit - ev.pCrit) },
    { bucket: "crit", weight: ev.pCrit },
  ];

  const buckets: ChanceBucket[] = [];
  for (const { bucket, weight } of weights) {
    if (weight <= 1e-9) continue;
    const { d20, accMagnitude } = pickToHitDice({ bonus, netAcc, defense, noCrits, bucket });
    const damageFace = bucket === "miss" ? 0 : computeDamageFace({ count: weapon.damage.count, sides: weapon.damage.sides, isCrit: bucket === "crit", overkill: weapon.overkill });
    const dice = makeBucketDiceSource({ d20, accMagnitude, accDraws: Math.abs(netAcc), damageFace });
    const handle = new DirectRefereeHandle({ state, dice, compendium, overlay, actorId: "gm" });

    let obs = handle.submitSync({ kind: "intent", intent: attack.intent });
    if (obs.prompt) {
      const resolved = resolveSyncPrompts(handle, obs, overlay);
      if (resolved) obs = resolved;
    }
    if (obs.prompt || obs.rejection) {
      // Couldn't realize this bucket cleanly (an unhandled mid-resolution prompt, or a server-
      // side rejection despite the generator's own legality proof) — degrade to the pre-attack
      // state rather than crash the whole search or guess (file header's documented gap).
      buckets.push({ bucket, weight, state });
      continue;
    }
    if (!bucketWasRealized({ obs, attackerId: actorId, targetId: attack.target.id, bucket })) {
      // An unmodeled overlay modifier (Lock On/Impaired/etc — `ev.ts`'s documented gap) shifted
      // the real to-hit total away from the bucket this dice-forcing was built for — degrade to
      // the pre-attack state, exactly like the prompt/rejection case above. **Never throw here**
      // — see the file header: throwing crashes an entire live match the first time any combatant
      // carries an unfolded modifier.
      buckets.push({ bucket, weight, state });
      continue;
    }
    buckets.push({ bucket, weight, state: obs.state });
  }
  return buckets.length > 0 ? { buckets } : null;
}
