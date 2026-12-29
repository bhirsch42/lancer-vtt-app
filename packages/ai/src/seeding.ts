/**
 * Deterministic seed expansion for the Monte-Carlo sweep. The whole sweep must be reproducible
 * from **one master seed** (same master seed + same config ⇒ an identical `OutcomeRecord[]`,
 * byte-for-byte). This file is the one chokepoint that expands that single integer into
 * everything else the sweep needs:
 *
 *   - {@link perRunSeeds} — N independent **per-run seeds** off one master seed.
 *   - {@link policySeedFor} — a **salt-separated policy sub-seed** off a per-run seed, so the
 *     dice axis and the policy-noise axis never correlate.
 *
 * **The dice axis is untouched.** A per-run seed feeds `seededDiceSource(seed)`
 * (`packages/rules/src/dice.ts`) **directly**, exactly as `simulateFight` passes it — this file
 * never wraps or reinterprets that seed. Only the *policy* seed is derived
 * (hashed) off the same per-run seed, via a distinct salt constant, so the two axes are two
 * independent hashes of related-but-different inputs, not two draws of one shared stream
 * (which would still correlate — knowing one draw predicts the next).
 *
 * **The generator: `splitmix32`.** A small, fast, well-known integer hash-based PRNG designed
 * exactly for this "expand one seed into many well-distributed seeds" job (the same role the
 * original 64-bit SplitMix plays seeding Xorshift generators). It is a **different generator
 * than `seededDiceSource`'s multiplicative LCG** (`packages/rules/src/dice.ts:156`) — that stays
 * completely unmodified, still the sole source of actual die rolls. `splitmix32` here only ever
 * produces **seeds** that feed into `seededDiceSource`/the policy RNG, never a die roll itself.
 * Kept deliberately distinct from the dice LCG's shape so the "seed expansion" and "dice
 * rolling" concerns stay visibly separate even though both are tiny PRNGs.
 */

/** The golden-ratio-derived odd 32-bit increment SplitMix advances its internal state by every step (the standard SplitMix64 constant, truncated to 32 bits — any odd constant works; this is the conventional one). */
const SPLITMIX_INCREMENT = 0x9e3779b9;

/** A distinct 32-bit salt XORed into a per-run seed before hashing to derive the policy sub-seed (`policySeedFor`) — arbitrary and odd, chosen only to differ from `SPLITMIX_INCREMENT` so the policy axis's hash input never coincides with the dice axis (which uses the per-run seed un-hashed, un-salted). */
const POLICY_SALT = 0x85ebca77;

/**
 * One SplitMix32 step: advance `state` by the golden-ratio increment, then run its avalanche
 * mix (the standard SplitMix64 finalizer, truncated to 32-bit `Math.imul` arithmetic) to
 * produce a well-distributed `uint32` output alongside the next state to feed back in.
 */
function splitmix32Step(state: number): { value: number; nextState: number } {
  const nextState = (state + SPLITMIX_INCREMENT) >>> 0;
  let z = nextState;
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad) >>> 0;
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97) >>> 0;
  z = (z ^ (z >>> 15)) >>> 0;
  return { value: z, nextState };
}

/**
 * A stream of SplitMix32 outputs seeded from `seed` — each call advances the internal state and
 * returns the next `uint32`. Used by {@link perRunSeeds} to expand one master seed into N
 * per-run seeds, and reusable by any other seeded-stream consumer in this package (e.g. the
 * epsilon-greedy policy RNG, `./moveSelector.ts`) that wants a documented, stable generator
 * distinct from the dice LCG.
 */
export function splitmix32Stream(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    const { value, nextState } = splitmix32Step(state);
    state = nextState;
    return value;
  };
}

export type PerRunSeedsArgs = {
  /** The one master seed the whole sweep derives from. */
  masterSeed: number;
  /** How many per-run seeds to derive. */
  n: number;
};

/**
 * Expand one master seed into `n` independent per-run seeds — the sweep's reproducibility
 * pillar: the SAME `masterSeed` always yields the SAME seed stream, so `runSweep`'s whole
 * `OutcomeRecord[]` is reproducible from that one integer.
 */
export function perRunSeeds(args: PerRunSeedsArgs): number[] {
  const { masterSeed, n } = args;
  const next = splitmix32Stream(masterSeed);
  const seeds: number[] = [];
  for (let i = 0; i < n; i++) seeds.push(next());
  return seeds;
}

/**
 * Derive the **policy** sub-seed for a per-run seed (the salt separation) — feeds the
 * epsilon-greedy policy RNG (`./moveSelector.ts`'s `epsilonGreedySelector`). The **dice** seed
 * for the same run is the per-run seed itself, unmodified (exactly as `simulateFight` already
 * passes it to `seededDiceSource` — see this file's header). Hashing `runSeed XOR POLICY_SALT`
 * through the same SplitMix32 mix (rather than drawing the next value off `perRunSeeds`'s own
 * stream, which would make the policy seed predictable from the dice seed) keeps the two axes
 * independent: same master seed ⇒ same policy seed every time, but the policy seed cannot be
 * derived from the dice seed's own subsequent draws.
 */
export function policySeedFor(runSeed: number): number {
  return splitmix32Step((runSeed ^ POLICY_SALT) >>> 0).value;
}
