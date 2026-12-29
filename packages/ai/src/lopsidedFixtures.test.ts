/**
 * Lopsided fixtures point the right way — the **living proof of the Wilson-over-normal
 * rationale** (`aggregate.ts`'s header): a real Monte-Carlo sweep over an overwhelmingly
 * one-sided fixture pushes `p̂` to the 0/1 boundary, exactly the case where the normal (Wald) approximation spills past
 * [0,1] and Wilson stays bounded. Unlike `aggregate.test.ts` (hand-authored `OutcomeRecord[]`
 * literals, proving the aggregation math), these fixtures run REAL dice-driven fights through
 * `runSweep`/`aggregateSweep` end-to-end — proving the whole pipeline lands at the boundary in
 * practice, not just that the formula behaves there in the abstract.
 *
 * **N is deliberately small (10), and so are the fixtures.** These are boundary-sanity checks, not
 * precision runs; the point is the direction + the [0,1] clamp, not a tight interval. Per-fight
 * cost grows steeply with combatant count (the 1-ply advisor scores every candidate plan of every
 * un-acted unit against every hostile pair), so the NPC-favoured fixture is 2 vs. 4 rather than
 * the original 4 vs. 8: same 1:2 ratio, both sides still choosing among several units, ~20x
 * cheaper (4v8 ran 47-86s and timed out under parallel-lane load). Both fixtures were verified
 * (via a throwaway script against this exact fixture shape) to land EXACTLY at pHat=1/pHat=0 at
 * n=10 with zero aborted runs, and 2v4 at pHat=0 on five further master seeds — a large enough
 * skew that the assertions below are not a coin flip.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { runSweep } from "./sweep";
import { aggregateSweep } from "./aggregate";

const GM = "gm";
const compendium = loadCoreCompendium();
const N = 10;

const RIFLE = { id: "rifle", name: "Rifle", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };
const PEASHOOTER = { id: "peashooter", name: "Peashooter", damage: { count: 1, sides: 2, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 8 }], ap: false, overkill: false, reliable: 0 };
const WEAK_RIFLE = { id: "rifle", name: "Rifle", damage: { count: 1, sides: 4, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };
const CANNON = { id: "cannon", name: "Cannon", damage: { count: 2, sides: 6, bonus: 4, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 12 }], ap: false, overkill: false, reliable: 0 };

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

// A well-armed mech. The structure track is load-bearing: without one a combatant never actually
// dies at 0 HP, so the fight silently grinds to the round cap instead of deciding.
function strongPcMech(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, maxStructure: 4, maxStress: 4, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 3, allegiance: "pc", weapons: [RIFLE] },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos,
  };
}

// A near-defenseless grunt: low HP/structure/evasion and a token-damage weapon — four
// well-armed mechs should walk over it in every single run.
function weakGrunt(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 4, maxStructure: 1, armor: 0, evasion: 2, edef: 2, speed: 4, size: 1, allegiance: "npc", weapons: [PEASHOOTER] },
    current: { hp: 4, heat: 0, structure: 1 },
    statuses: [],
    pos,
  };
}

// A deliberately under-gunned mech — the PC side of the 2v4 fixture.
function weakPcMech(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 6, maxHeat: 6, maxStructure: 2, maxStress: 2, armor: 0, evasion: 2, edef: 2, speed: 4, size: 1, attackBonus: -1, allegiance: "pc", weapons: [WEAK_RIFLE] },
    current: { hp: 6, heat: 0, structure: 2, stress: 2 },
    statuses: [],
    pos,
  };
}

// An overwhelming NPC ("Ultra"-style) combatant: high HP/evasion/attack and heavy damage. Four
// of these against two under-gunned mechs is the NPC-side boundary case.
function overwhelmingUltra(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 12, maxStructure: 5, maxStress: 5, armor: 0, evasion: 10, edef: 10, speed: 4, size: 1, attackBonus: 4, allegiance: "npc", weapons: [CANNON] },
    current: { hp: 12, heat: 0, structure: 5, stress: 5 },
    statuses: [],
    pos,
  };
}

function fourMechsVsOneGrunt(): EncounterState {
  return arena(
    strongPcMech("pc1", squareCell(-4, -3)),
    strongPcMech("pc2", squareCell(-4, -1)),
    strongPcMech("pc3", squareCell(-4, 1)),
    strongPcMech("pc4", squareCell(-4, 3)),
    weakGrunt("grunt1", squareCell(4, 0)),
  );
}

function twoMechsVsFourUltras(): EncounterState {
  return arena(
    weakPcMech("pc1", squareCell(-4, -2)),
    weakPcMech("pc2", squareCell(-4, 2)),
    overwhelmingUltra("u1", squareCell(4, -3)),
    overwhelmingUltra("u2", squareCell(4, -1)),
    overwhelmingUltra("u3", squareCell(4, 1)),
    overwhelmingUltra("u4", squareCell(4, 3)),
  );
}

describe("lopsided fixtures point the right way (D3 — the Wilson-over-normal boundary proof)", () => {
  test("4 mechs vs. 1 grunt: PC win-rate near 100%, Wilson CI hugs 1.0 and stays within [0,1]", async () => {
    const records = await runSweep({ masterSeed: 424242, n: N, encounterConfig: fourMechsVsOneGrunt(), compendium });
    const report = aggregateSweep(records);

    // Zero watchdog aborts — a nonzero count here would be a real engine/policy bug, not
    // tolerable noise.
    expect(report.outcomeCounts.aborted).toBe(0);

    expect(report.winRate.pHat).toBeGreaterThanOrEqual(0.9);
    // The CI must stay inside [0,1] at this boundary — exactly the property a normal (Wald)
    // approximation would violate (it can spill hi above 1 when p̂ is this close to 1).
    expect(report.winRate.wilson95.lo).toBeGreaterThanOrEqual(0);
    expect(report.winRate.wilson95.hi).toBeLessThanOrEqual(1);
    // "Hugs 1.0": the upper bound sits at (or essentially at) the boundary itself.
    expect(report.winRate.wilson95.hi).toBeGreaterThanOrEqual(0.99);
  });

  test(
    "2 mechs vs. 4 overwhelming NPCs: PC win-rate near 0%, Wilson CI hugs 0.0 and stays within [0,1]",
    async () => {
      const records = await runSweep({ masterSeed: 909090, n: N, encounterConfig: twoMechsVsFourUltras(), compendium });
      const report = aggregateSweep(records);

      expect(report.outcomeCounts.aborted).toBe(0);

      expect(report.winRate.pHat).toBeLessThanOrEqual(0.1);
      expect(report.winRate.wilson95.lo).toBeGreaterThanOrEqual(0);
      expect(report.winRate.wilson95.hi).toBeLessThanOrEqual(1);
      // "Hugs 0.0": the lower bound sits at (or essentially at) the boundary itself.
      expect(report.winRate.wilson95.lo).toBeLessThanOrEqual(0.01);
    },
    // ~2.5s idle for n=10 (~250ms/fight), near bun:test's 5000ms default once parallel lanes
    // contend for CPU; the fixture is CPU-bound, so wall time inflates under load. 30s is ~12x
    // headroom. If this ever gets close again, shrink the fixture rather than raise the budget.
    30_000,
  );
});
