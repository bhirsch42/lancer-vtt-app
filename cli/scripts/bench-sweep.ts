#!/usr/bin/env bun
/**
 * Sweep benchmark harness — measures REAL per-fight wall-cost over a sequential `runSweep`, on a
 * realistic-breadth fixture (a few mechs vs. a few NPCs, not 1v1), to answer: does the advisor's
 * planning (macro-move enumeration + EV eval) or the referee's per-command `structuredClone`
 * (`packages/rules/src/encounter/referee/scratchExecutor.ts`) dominate?
 *
 * Deliberately NOT a `bun test` wall-clock assertion (machine-flaky) — a plain runnable script,
 * committed for reproducibility. Run it with:
 *
 *   bun cli/scripts/bench-sweep.ts [n]
 *
 * `n` (default 40) is how many fights to sweep for the timing measurement. The planning-vs-clone
 * profile always runs over its own smaller instrumented sub-sweep (`PROFILE_N`, below) since the
 * instrumentation hooks add per-call overhead that would otherwise bias the headline per-fight
 * number.
 *
 * **How the profile is measured, precisely (no source pre-optimization, just instrumentation):**
 *   - **Planning**: `@lancer-vtt/ai`'s `perfHooks`/`timePlanning` (`packages/ai/src/perfHooks.ts`)
 *     — an opt-in, zero-cost-when-disabled wall-time wrapper already wired around `./autoplay.ts`'s
 *     `rankMacroMoves` call. Flipped on only for the profiling sub-sweep below.
 *   - **structuredClone**: `scratchExecutor.ts` calls the BARE global `structuredClone` (it's
 *     never imported), so overriding `globalThis.structuredClone` here — zero source change in
 *     `packages/rules` — intercepts every real call transparently and lets us time+count them.
 *   - **Everything else** (the reducer's actual rule application beneath the clone — dice rolls,
 *     effect resolution, forward-log bookkeeping): wall time minus the two buckets above. Not
 *     separately instrumented, but reported so the three buckets visibly sum to ~100%.
 */
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { perfHooks, resetPerfHooks, runSweep } from "@lancer-vtt/ai";

// NOTE: `perfHooks.refereeNs` (the whole `DirectRefereeHandle.submit` round-trip) CONTAINS the
// separately-measured `structuredClone` time as a sub-cost — see `packages/ai/src/perfHooks.ts`'s
// header. The report below splits it out (`referee - clone` = "referee apply beneath the clone")
// so the buckets sum to ~100% without double-counting.

const GM = "gm";

// ── Fixture: 3 mechs vs 3 NPCs, spread across the default 17×17 grid (mapRadius 8) so the
// advisor's reachable-cell enumeration has real breadth — not a cramped 1v1 corner case. Each
// combatant carries two weapons (a ranged + a melee-range option) so weapon×target enumeration
// has more than one choice per activation, mirroring a real loadout more than a bare single-rifle
// fixture would.
//
// **Both sides carry a real structure track** (`maxStructure`/`maxStress`, mirroring an Everest,
// `simulateFight.test.ts`'s own hand-checked fixture) — load-bearing for the benchmark's realism,
// not decoration: a combatant with NO structure track and no `destructionOutcome` never actually
// dies at 0 HP (`packages/rules/src/encounter/tables.ts`'s `resolveDamageCascade` only destroys a
// no-structure-track `mech`/`npc` when `destructionOutcome === "destroyOutright"`, which real
// mechs never set — they go through the structure cascade instead). Without it every fight
// silently runs to the `round_cap` (`inconclusive`) — a stalemate that measures the WORST-CASE
// round count, not a typical one. With a structure track, fights decide in a handful of rounds
// like a real encounter. ─────────────────────────────────────────────────────────────────────────
function mech(id: string, pos: Combatant["pos"], weapons: Combatant["base"]["weapons"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, maxStructure: 4, maxStress: 4, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos,
  };
}

function npc(id: string, pos: Combatant["pos"], weapons: Combatant["base"]["weapons"]): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 10, maxStructure: 4, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", weapons },
    current: { hp: 10, heat: 0, structure: 4 },
    statuses: [],
    pos,
  };
}

// Damage is a real assault-rifle-class magnitude (2d6, ~7 avg), not a lighter 1d6: at 1d6, paired
// with the structure track above, most fights grind out at the round cap (measured: 11/15 sample
// fights `inconclusive`). 2d6 decides the large majority of fights well under the cap, which is
// what a balance-check fixture should do.
const RIFLE = { id: "rifle", name: "Rifle", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };
const MELEE = { id: "melee", name: "Melee Weapon", damage: { count: 2, sides: 4, bonus: 2, type: "kinetic" as const }, range: [{ kind: "threat" as const, val: 1 }], ap: false, overkill: false, reliable: 0 };

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("bench-enc", "Benchmark Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function fixture(): EncounterState {
  return arena(
    mech("pc1", squareCell(-4, -2), [RIFLE, MELEE]),
    mech("pc2", squareCell(-4, 0), [RIFLE, MELEE]),
    mech("pc3", squareCell(-4, 2), [RIFLE, MELEE]),
    npc("npc1", squareCell(4, -2), [RIFLE, MELEE]),
    npc("npc2", squareCell(4, 0), [RIFLE, MELEE]),
    npc("npc3", squareCell(4, 2), [RIFLE, MELEE]),
  );
}

// ── The structuredClone interception (no source change — `scratchExecutor.ts` calls the bare
// global, so this override is transparent to every real caller in the process). ────────────────
const realStructuredClone = globalThis.structuredClone;
let cloneNs = 0;
let cloneCalls = 0;
function installCloneProbe(): void {
  cloneNs = 0;
  cloneCalls = 0;
  globalThis.structuredClone = ((value: unknown, opts?: unknown) => {
    const t0 = Bun.nanoseconds();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = (realStructuredClone as any)(value, opts);
    cloneNs += Bun.nanoseconds() - t0;
    cloneCalls += 1;
    return result;
  }) as typeof structuredClone;
}
function uninstallCloneProbe(): void {
  globalThis.structuredClone = realStructuredClone;
}

function fmtMs(ns: number): string {
  return `${(ns / 1e6).toFixed(1)}ms`;
}

async function main(): Promise<void> {
  const n = Number(process.argv[2] ?? 40);
  const PROFILE_N = 10;
  const compendium = loadCoreCompendium();

  console.log(`combat-difficulty Phase 2.5 benchmark — fixture: 3 mechs vs 3 NPCs, 2 weapons each\n`);

  // ── Step 1: the headline timing sweep (no instrumentation active — measures REAL per-fight
  // cost, uninflated by any probe overhead). ──────────────────────────────────────────────────
  const t0 = Bun.nanoseconds();
  const records = await runSweep({ masterSeed: 20260717, n, encounterConfig: fixture(), compendium });
  const totalNs = Bun.nanoseconds() - t0;
  const perFightNs = totalNs / n;

  const abortedCount = records.filter((r) => r.bucket.kind === "aborted").length;
  console.log(`Timing sweep: n=${n}`);
  console.log(`  total wall time:   ${fmtMs(totalNs)}`);
  console.log(`  per-fight average: ${fmtMs(perFightNs)}`);
  console.log(`  aborted (watchdog): ${abortedCount} ${abortedCount > 0 ? "<<< VALIDATION FAILURE — a real engine/policy bug" : "(clean)"}`);

  // ── Step 2: the planning-vs-clone profile, over its own smaller instrumented sub-sweep (the
  // hooks' own overhead — a boolean check + counter increments — is negligible next to a
  // macro-move enumeration or a structuredClone, but keeping it off the headline number is
  // cleaner). ──────────────────────────────────────────────────────────────────────────────────
  installCloneProbe();
  perfHooks.enabled = true;
  resetPerfHooks();
  const tp0 = Bun.nanoseconds();
  const profileRecords = await runSweep({ masterSeed: 909090, n: PROFILE_N, encounterConfig: fixture(), compendium });
  const profileTotalNs = Bun.nanoseconds() - tp0;
  perfHooks.enabled = false;
  uninstallCloneProbe();

  const profileAborted = profileRecords.filter((r) => r.bucket.kind === "aborted").length;
  // `refereeNs` CONTAINS `cloneNs` as a sub-cost (see the NOTE above) — split it out so the three
  // reported buckets (planning / referee-apply-beneath-the-clone / clone) sum to ~100% without
  // double-counting. `looseEndsNs` is whatever's left (autoplay/runMatch loop overhead, the
  // watchdog's `combatantsFingerprint` JSON.stringify, await scheduling) — expected to be small.
  const refereeBeneathCloneNs = Math.max(0, perfHooks.refereeNs - cloneNs);
  const looseEndsNs = Math.max(0, profileTotalNs - perfHooks.planningNs - perfHooks.refereeNs);
  const pct = (part: number) => `${((part / profileTotalNs) * 100).toFixed(1)}%`;

  console.log(`\nPlanning-vs-clone profile: n=${PROFILE_N} (separately instrumented sub-sweep)`);
  console.log(`  total wall time:        ${fmtMs(profileTotalNs)}`);
  console.log(`  planning (rankMacroMoves):            ${fmtMs(perfHooks.planningNs)} (${pct(perfHooks.planningNs)}, ${perfHooks.planningCalls} calls, ${(perfHooks.planningNs / Math.max(1, perfHooks.planningCalls)).toFixed(0)}ns/call avg)`);
  console.log(`  referee apply, total (submit round-trip): ${fmtMs(perfHooks.refereeNs)} (${pct(perfHooks.refereeNs)}, ${perfHooks.refereeCalls} calls)`);
  console.log(`    of which structuredClone:            ${fmtMs(cloneNs)} (${pct(cloneNs)}, ${cloneCalls} calls, ${(cloneNs / Math.max(1, cloneCalls)).toFixed(0)}ns/call avg)`);
  console.log(`    of which reducer apply beneath clone (dice, effects, movement legality): ${fmtMs(refereeBeneathCloneNs)} (${pct(refereeBeneathCloneNs)})`);
  console.log(`  loose ends (autoplay/runMatch loop, fingerprinting, scheduling): ${fmtMs(looseEndsNs)} (${pct(looseEndsNs)})`);
  console.log(`  aborted (watchdog): ${profileAborted} ${profileAborted > 0 ? "<<< VALIDATION FAILURE" : "(clean)"}`);

  const cloneSharePct = (cloneNs / profileTotalNs) * 100;
  const planningSharePct = (perfHooks.planningNs / profileTotalNs) * 100;
  console.log(
    `\nVerdict: structuredClone is ${pct(cloneNs)} of per-fight cost — ${cloneSharePct < 5 ? "negligible, clearly NOT the bottleneck" : "a real cost, worth a closer look"}. ` +
      `Planning (rankMacroMoves, both from autoplayActivation's re-planning AND activationPick's per-candidate scoring) is ${pct(perfHooks.planningNs)} — ${planningSharePct > 50 ? "the clear dominant cost" : "a significant but not dominant cost"}. ` +
      `Tracker D5's hypothesis ("planning dominates, not the clone") is ${planningSharePct > cloneSharePct ? "CONFIRMED" : "REFUTED"} by measurement.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
