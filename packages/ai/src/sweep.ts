/**
 * `runSweep` — the N-run Monte-Carlo sweep: a single **master seed** + `n` + an
 * `encounterConfig` (+ the optional `policyNoise` knob) expand deterministically into `n` per-run
 * seeds (`./seeding.ts`'s `perRunSeeds`), each of which drives one {@link simulateFight} call —
 * **sequentially**, no worker pool — collecting the `OutcomeRecord[]` `aggregateSweep` folds
 * over.
 *
 * **Reproducibility:** the whole sweep is a pure function of `(masterSeed, n,
 * encounterConfig, policyNoise)` — the SAME inputs always produce the SAME `OutcomeRecord[]`,
 * byte-for-byte (`sweep.test.ts`'s reproducibility case), because `perRunSeeds` is itself a
 * deterministic expansion (`./seeding.ts`) and `simulateFight` is itself pure per run. A
 * DIFFERENT `masterSeed` is free (expected) to diverge.
 *
 * **The load-bearing "no policy noise" invariant:** omitting `policyNoise` entirely and
 * passing `policyNoise: { eps: 0 }` must produce IDENTICAL sweeps — both take the exact same
 * dice-only default policy path all the way down to `autoplayActivation`'s default
 * `argmaxMoveSelector` (`./simulateFight.ts`'s `PolicyNoiseArgs` doc explains why `eps: 0`
 * degenerates rather than merely approximates that path). `sweep.test.ts` pins this so a later
 * "simplification" can't quietly fold the two paths together in a way that makes the default
 * policy-noisy.
 *
 * **Optional `moveSelectorFor`:** forwarded verbatim to every `simulateFight` call, letting a
 * head-to-head sweep assign a different `MoveSelector` per side (e.g. the search on `npc`, the
 * 1-ply advisor's implicit argmax default on `pc`). This file adds no logic around it.
 */
import type { Compendium } from "@lancer-vtt/compendium";
import type { EncounterState, Side } from "@lancer-vtt/domain";
import type { MoveSelector } from "./moveSelector";
import { perRunSeeds } from "./seeding";
import { simulateFight, type OutcomeRecord, type PolicyNoiseArgs } from "./simulateFight";

export type RunSweepArgs = {
  /** The one seed the ENTIRE sweep derives from — `perRunSeeds` expands this into `n` per-run seeds. */
  masterSeed: number;
  /** How many fights to run. */
  n: number;
  /** The starting `EncounterState` snapshot every run shares — `simulateFight` never mutates its caller's object (see that file's doc), so passing the SAME object to every run is safe: each run's `DirectRefereeHandle` owns its own independent copy from there. */
  encounterConfig: EncounterState;
  /** The loaded compendium every run's autoplay policy needs. */
  compendium: Compendium;
  /** The optional policy-noise knob, forwarded unchanged to every `simulateFight` call — see `./simulateFight.ts`'s `PolicyNoiseArgs` doc for the omitted-vs-`eps:0` distinction this preserves. */
  policyNoise?: PolicyNoiseArgs;
  /** Per-side move-selector override (see file header), forwarded verbatim to every `simulateFight` call. Omitted ⇒ every downstream default applies (see `simulateFight`/`runMatch`'s own docs). */
  moveSelectorFor?: (side: Side) => MoveSelector | undefined;
};

/** Run `n` fights off one master seed, sequentially (no worker pool), and collect their `OutcomeRecord`s in per-run-seed order. */
export async function runSweep(args: RunSweepArgs): Promise<OutcomeRecord[]> {
  const { masterSeed, n, encounterConfig, compendium, policyNoise, moveSelectorFor } = args;
  const seeds = perRunSeeds({ masterSeed, n });
  const records: OutcomeRecord[] = [];
  for (const seed of seeds) {
    records.push(
      await simulateFight({
        seed,
        encounterConfig,
        compendium,
        ...(policyNoise ? { policyNoise } : {}),
        ...(moveSelectorFor ? { moveSelectorFor } : {}),
      }),
    );
  }
  return records;
}
