/**
 * `runSweep` proofs — the N-run Monte-Carlo sweep over `simulateFight`. Three tiers:
 *   - **Reproducibility:** the SAME master seed produces an IDENTICAL `OutcomeRecord[]`; a
 *     DIFFERENT master seed diverges.
 *   - **The load-bearing "no policy noise" invariant:** omitting `policyNoise` entirely, a
 *     sweep with `policyNoise: { eps: 0 }`, and calling `simulateFight` directly per
 *     `perRunSeeds`-derived seed with NEITHER present are all byte-identical — proving the
 *     dice-only default policy is completely untouched by the new machinery.
 *   - **Policy noise actually fires:** an `eps > 0` sweep stays reproducible from the master seed
 *     AND diverges from the `eps: 0` sweep (the noise genuinely changes play, not just a seed
 *     that happens to thread through unused).
 *
 * **N is 2, the smallest sweep that is still more than one fight.** Every property here is exact
 * equality or inequality, not a statistic, so a longer sweep adds cost without adding proof. At
 * n=5 each test ran 0.7-1.5s idle (two sweeps of CPU-bound real fights) and timed out at bun's
 * 5000ms default under parallel-lane load (2026-09-25). Nondeterminism was ruled out: 30 reruns of
 * the eps=1 sweep were byte-identical. Mutations confirmed at n=2: dropping `policyNoise`
 * forwarding in `runSweep` turns the divergence case red, `Math.random` in
 * `epsilonGreedySelector`'s pick turns the eps>0 reproducibility case red, and reversing the
 * per-run seed order turns the direct-`simulateFight` identity case red. If a test gets slow
 * again, shrink the fixture rather than raise the timeout.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { simulateFight } from "./simulateFight";
import { perRunSeeds } from "./seeding";
import { runSweep } from "./sweep";

const GM = "gm";
const N = 2;
const compendium = loadCoreCompendium();

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons: [], ...over },
    current: { hp: over.maxHp ?? 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function npc(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", weapons: [], ...over },
    current: { hp: over.maxHp ?? 10, heat: 0 },
    statuses: [],
    pos,
  };
}

const RIFLE = { id: "rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function fixture(): EncounterState {
  return arena(mech("pc1", { weapons: [RIFLE] }, squareCell(0, 0)), npc("npc1", { weapons: [RIFLE] }, squareCell(2, 0)));
}

describe("runSweep — reproducible from one master seed (D4)", () => {
  test("the SAME master seed produces an IDENTICAL OutcomeRecord[] across two independent sweeps", async () => {
    const a = await runSweep({ masterSeed: 2026, n: N, encounterConfig: fixture(), compendium });
    const b = await runSweep({ masterSeed: 2026, n: N, encounterConfig: fixture(), compendium });
    expect(a).toHaveLength(N);
    expect(a.every((r) => r.outcome.kind !== "aborted")).toBe(true);
    expect(b).toEqual(a);
  });

  test("a DIFFERENT master seed diverges (not a vacuous always-equal comparator)", async () => {
    const a = await runSweep({ masterSeed: 2026, n: N, encounterConfig: fixture(), compendium });
    const c = await runSweep({ masterSeed: 4242, n: N, encounterConfig: fixture(), compendium });
    expect(c).not.toEqual(a);
  });
});

describe("runSweep — the load-bearing 'no policy noise' byte-identity invariant (D1)", () => {
  test("omitting policyNoise entirely and passing eps: 0 produce IDENTICAL sweeps", async () => {
    const noMachinery = await runSweep({ masterSeed: 555, n: N, encounterConfig: fixture(), compendium });
    const epsZero = await runSweep({ masterSeed: 555, n: N, encounterConfig: fixture(), compendium, policyNoise: { eps: 0 } });
    expect(epsZero).toEqual(noMachinery);
  });

  test("a sweep is IDENTICAL to calling simulateFight directly per perRunSeeds-derived seed, with no policyNoise machinery touched at all — the true pre-existing (Phase 2.1) behavior", async () => {
    const swept = await runSweep({ masterSeed: 555, n: N, encounterConfig: fixture(), compendium });

    const seeds = perRunSeeds({ masterSeed: 555, n: N });
    const manual = [];
    for (const seed of seeds) {
      manual.push(await simulateFight({ seed, encounterConfig: fixture(), compendium }));
    }

    expect(swept).toEqual(manual);
  });
});

describe("runSweep — policy noise actually fires and stays reproducible (D1)", () => {
  test("an eps > 0 sweep is reproducible from its master seed", async () => {
    const a = await runSweep({ masterSeed: 909, n: N, encounterConfig: fixture(), compendium, policyNoise: { eps: 1 } });
    const b = await runSweep({ masterSeed: 909, n: N, encounterConfig: fixture(), compendium, policyNoise: { eps: 1 } });
    expect(b).toEqual(a);
  });

  test("an eps > 0 sweep diverges from the eps: 0 sweep on the SAME master seed — the noise genuinely changes play", async () => {
    const noisy = await runSweep({ masterSeed: 909, n: N, encounterConfig: fixture(), compendium, policyNoise: { eps: 1 } });
    const clean = await runSweep({ masterSeed: 909, n: N, encounterConfig: fixture(), compendium, policyNoise: { eps: 0 } });
    expect(noisy).not.toEqual(clean);
  });
});
