#!/usr/bin/env bun
/**
 * The event engine's two perf benchmarks (`event-engine-kernel` 1.5, F3's budget). Later kernel
 * slices are judged against the numbers this prints on the 1.5 baseline commit, recorded in the
 * workspace tracker `projects/event-engine-kernel.md` with the box they ran on.
 *
 *   - **fan-out**: one Blast attack through `refereeIntent` catching six NPC targets, every target hit.
 *   - **chain**: the game-night chain (`backend/src/gameNightChain.integration.test.ts`) through a
 *     real `EncounterRoom`: barrage, Aggression's forced Chain Axe swing, a structure Direct Hit.
 *
 * A plain script, not a `bun test` wall-clock assertion (machine-dependent). Run it on a quiet box:
 *
 *   bun cli/scripts/bench-event-engine.ts [iterations]
 *
 * Each benchmark warms up, then times `iterations` runs (default 300) and prints the median and
 * mean per run in milliseconds. Compare medians across commits on the same box.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterCommand, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import { loadOverlay, mergeOverlays, parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { refereeIntent } from "../../packages/rules/src/encounter/referee/refereeIntent";
import { unwrap } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "../../backend/src/encounterRoom";

const ITERATIONS = Number(process.argv[2] ?? 300);
const WARMUP = 30;

function time(label: string, run: () => void): void {
  for (let i = 0; i < WARMUP; i++) run();
  const samples: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now();
    run();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)]!;
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  console.log(`${label.padEnd(8)} median ${median.toFixed(3)} ms  mean ${mean.toFixed(3)} ms  (n=${ITERATIONS})`);
}

// ── fan-out ────────────────────────────────────────────────────────────────────────────────────

const BLAST: WeaponProfile = {
  id: "mw_bench_blast",
  name: "Bench Mortar",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

function unit(id: string, [x, y]: [number, number], npc: boolean): Combatant {
  return {
    id,
    kind: npc ? "npc" : "mech",
    name: id,
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 1, edef: 1, speed: 4, size: 1, attackBonus: 0, allegiance: npc ? "npc" : "pc", weapons: npc ? [] : [BLAST] },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

function fanOutScene(): EncounterState {
  let s = emptyEncounter("bench", "bench");
  const targets: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]];
  for (const c of [unit("A", [6, 0], false), ...targets.map((cell, i) => unit(`T${i}`, cell, true))]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

const stepsOf = (c: EncounterCommand): ResolvedStep[] => (c.type === "apply_resolved" ? c.steps : c.type === "batch" ? c.commands.flatMap(stepsOf) : []);

const fanOutState = fanOutScene();
function fanOut(): void {
  const plan = refereeIntent(
    fanOutState,
    { type: "request_attack", attacker: "A", target: { kind: "cell", cell: squareCell(0, 0) }, weapon: BLAST.id, accuracy: 0 },
    { actorId: "gm", dice: scriptedDiceSource(Array(20).fill(3)), overlay: SEED_OVERLAY, checkpointConsumers: [] },
  );
  const hits = plan.entries.flatMap((e) => stepsOf(e.command)).filter((s) => s.op === "to_hit");
  if (hits.length !== 6) throw new Error(`fan-out: expected 6 to_hit steps, got ${hits.length} ${JSON.stringify(plan.rejection ?? plan.needsDecision?.promptId ?? "")}`);
}

// ── chain ──────────────────────────────────────────────────────────────────────────────────────

const OVERLAY_DIR = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar", "overlay");
const FIXTURE = join(import.meta.dir, "..", "..", "backend", "src", "gameNightChain.combatants.fixture.json");
const BUS = "fd03cdba-beec-427d-bf9a-6ec52509c25e";
const NIGHT_DICE = [19, 3, 3, 2, 1, 15, 1];

const shippedOverlay = mergeOverlays(
  SEED_OVERLAY,
  loadOverlay(
    readdirSync(OVERLAY_DIR)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        const gated = parseOverlayEntry(JSON.parse(readFileSync(join(OVERLAY_DIR, f), "utf8")));
        if (!gated.success) throw new Error(`${f}: ${gated.error}`);
        return gated.data;
      }),
  ),
);

/** The four production combatants as they stood before the shot (`gameNightChain.integration.test.ts`'s `cast`). */
function cast(): Combatant[] {
  const raw = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, Combatant>;
  const until = { kind: "until_removed" as const };
  const cata = raw["boss-prince"]!;
  return [
    { ...raw[BUS]!, pos: squareCell(9, 20), statuses: [{ name: "Engaged", expiry: until }, { name: "Impaired", expiry: until }] },
    { ...raw["wave-berserker"]!, pos: squareCell(8, 20), statuses: [{ name: "Engaged", expiry: until }] },
    { ...cata, pos: squareCell(8, 21), current: { ...cata.current, hp: 1, structure: 2 }, statuses: cata.statuses.filter((s) => s.name !== "Destroyed") },
    { ...raw["wave-assault"]!, pos: squareCell(7, 20) },
  ];
}
const CAST = cast();

const quiet: RoomSocket = { send: () => {} };
function chain(): void {
  const room = new EncounterRoom({ encounterId: "chain", initial: emptyEncounter("chain", "chain"), dice: scriptedDiceSource(NIGHT_DICE), overlay: shippedOverlay });
  const gmId = room.join(quiet, "gm");
  for (const c of CAST) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: BUS } });
  room.handle(gmId, { type: "encounter_intent", intent: { type: "request_barrage", attacker: BUS, weapon: "0:0", mounts: ["mount:0", "mount:1"], accuracy: 0, target: { kind: "unit", id: "wave-berserker" } } });
  if (!room.state.combatants["boss-prince"]?.statuses.some((s) => s.name === "Destroyed")) throw new Error("chain: the Cataphract was not destroyed");
}

time("fan-out", fanOut);
time("chain", chain);
