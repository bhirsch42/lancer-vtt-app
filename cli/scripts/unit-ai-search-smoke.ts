#!/usr/bin/env bun
/**
 * SMOKE TEST — `makeSearchMoveSelector` (`packages/ai/src/search.ts`) driving a live
 * `autoplaySide`/`runMatch` loop. The one-shot integration check that shakes out a wiring wrinkle
 * BEFORE the full head-to-head sweep (`cli/scripts/unit-ai-headtohead-sweep.ts`) burns real
 * wall-clock on it: one mirror-match 1v1 fight, search on npc, the 1-ply advisor (argmax) on pc,
 * run to completion, assert zero watchdog aborts, print the outcome + wall-clock.
 *
 * Run: `bun cli/scripts/unit-ai-search-smoke.ts`
 */
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type Side } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { argmaxMoveSelector, makeSearchMoveSelector, runSweep, type MoveSelector } from "@lancer-vtt/ai";

const GM = "gm";

// Mirror-match fixture: identical loadout/stats on both sides, so the ONLY asymmetry is policy
// (search on npc vs the 1-ply advisor's argmax default on pc) — see the sweep script for the full
// rationale (this smoke test reuses the SAME fixture shape, smaller-scale wall-clock check only).
const RIFLE = { id: "rifle", name: "Rifle", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

// Both `kind: "mech"` (only `allegiance` differs) — a real capability asymmetry (Brace's
// `target.kind === "mech"` eligibility gate, `reactionRegistry.ts`) would otherwise hand the
// mech-kind side a defensive edge having nothing to do with policy; see the sweep script's header
// for the full finding.
function combatant(id: string, allegiance: "pc" | "npc", pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, maxStructure: 4, maxStress: 4, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance, weapons: [RIFLE] },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos,
  };
}

function fixture(): EncounterState {
  let s = emptyEncounter("smoke-enc", "Smoke Arena");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: combatant("pc1", "pc", squareCell(-3, 0)) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: combatant("npc1", "npc", squareCell(3, 0)) })).state;
  return s;
}

async function main(): Promise<void> {
  const compendium = loadCoreCompendium();

  const moveSelectorFor = (side: Side): MoveSelector | undefined => (side === "npc" ? makeSearchMoveSelector({ depth: 2 }) : argmaxMoveSelector);

  console.log("unit-ai Phase 4.2 smoke test — search (npc) vs 1-ply advisor (pc), several mirror-match fights across different seeds\n");

  const seeds = process.argv.slice(2).map(Number);
  const masterSeeds = seeds.length > 0 ? seeds : [20260718, 1, 2, 3, 4];

  let anyAborted = false;
  for (const masterSeed of masterSeeds) {
    const t0 = Bun.nanoseconds();
    const [record] = await runSweep({ masterSeed, n: 1, encounterConfig: fixture(), compendium, moveSelectorFor });
    const totalNs = Bun.nanoseconds() - t0;

    if (!record) throw new Error("runSweep returned zero records for n=1 — cannot smoke-test");

    console.log(`seed=${masterSeed}  outcome=${JSON.stringify(record.bucket)}  rounds=${record.rounds}  wall-clock=${(totalNs / 1e6).toFixed(1)}ms`);
    if (record.bucket.kind === "aborted") {
      console.error(`  FAILED — watchdog abort: ${record.bucket.detail}`);
      anyAborted = true;
    }
  }

  if (anyAborted) {
    console.error("\nFAILED — at least one seed hit a watchdog abort.");
    process.exit(1);
  }

  console.log("\nPASSED — the search completed every seeded match as a live running policy with zero watchdog aborts.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
