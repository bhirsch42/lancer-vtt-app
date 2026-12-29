/**
 * Drone Commander off a REAL `spawnMech` carrier and the shipped sidecar (`ll1-drones` 8.1, 8.2): a
 * pilot with the talent at rank 2 deploys a Hive Drone through its real row, and an attack that
 * consumes Lock On pulses around it (`origin: "own_drones"`), once a round, all through
 * `refereeIntent`. The Shepherd Drone Protocol moves that drone only within the mech's frozen
 * Sensors. The pack's `entries/talents/drone-commander.{1,2}.test.ts` cover the clause content and
 * the wrong carriers.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterState, type PilotData, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate, type RequestAttack } from "@lancer-vtt/shared";
import { spawnMech } from "./spawn";
import { refereeIntent, type GenericResolutionIntent } from "./referee/refereeIntent";
import { scriptedDiceSource } from "../dice";
import { loadSidecarChain, mergeOverlays, parseSidecar, SEED_OVERLAY, type LoadedOverlay, type SidecarFiles } from "./effects";

const HIVE = "A:hive_drone:0";
const PULSE = "t_drone_commander:2#pulse";
const compendium = loadCoreCompendium();

function realOverlay(): LoadedOverlay {
  const root = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar");
  const files: SidecarFiles = { "manifest.json": readFileSync(join(root, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(root, "overlay"))) {
    if (name.endsWith(".json")) files[`overlay/${name}`] = readFileSync(join(root, "overlay", name), "utf8");
  }
  return mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(files)]));
}
const overlay = realOverlay();

const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 20 }] };

function carrier(rank: number): Combatant {
  const pilot: PilotData = {
    id: "p1",
    callsign: "SHEPHERD",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 0, agi: 0, sys: 2, eng: 2 },
    skills: {},
    talents: rank > 0 ? { t_drone_commander: rank } : {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Shepherd", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: ["ms_hive_drone"] }] }],
    owner: "actor-1",
  };
  const c = unwrap(spawnMech({ combatantId: "A", pilotData: pilot, mechIdx: 0, compendium }));
  return { ...c, pos: squareCell(2, 2), base: { ...c.base, weapons: [RIFLE] } };
}

function goblin(id: string, pos: Cell): Combatant {
  return { id, kind: "npc", name: id, pos, base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 5, edef: 5, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" }, current: { hp: 20, heat: 0 }, statuses: [{ name: "Lock On", expiry: { kind: "until_removed" } }] };
}

const ctx = { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] };

/** A deploys its hive at (5,2) through the real row; G (Lock On) stands beside it at (6,2), H (Lock On) far off at (12,2). */
function field(rank = 2): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of [carrier(rank), goblin("G", squareCell(6, 2)), goblin("H", squareCell(12, 2))]) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  const plan = refereeIntent(state, { type: "request_activate", actor: "A", action: "ms_hive_drone:0", sites: [squareCell(5, 2)] } as GenericResolutionIntent, ctx);
  expect(plan.rejection).toBeUndefined();
  return plan.finalState;
}

/** A shoots `target`, consuming its Lock On: d20 15, Lock On's d6 1, the rifle's d6 4, then the pulse's d6. */
function shoot(state: EncounterState, target: string, args: { pulse?: number; choices?: Record<string, string> } = {}) {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: target }, weapon: "w_rifle", accuracy: 0, choices: { "consume:Lock On": "consume", ...args.choices } };
  return refereeIntent(state, intent as GenericResolutionIntent, { ...ctx, dice: scriptedDiceSource([15, 1, 4, ...(args.pulse !== undefined ? [args.pulse] : [])]) });
}
const hp = (state: EncounterState, id: string) => state.combatants[id]!.current.hp;

describe("t_drone_commander off a real spawnMech (ll1-drones 8.1, 8.2)", () => {
  test("Energized Swarm: shooting H asks for picks around the really deployed hive, and G takes the rolled 1d6 energy", () => {
    const state = field();
    expect(state.combatants[HIVE]).toMatchObject({ kind: "drone", deployedFrom: { combatantId: "A" } });
    const asked = shoot(state, "H", { pulse: 5 });
    expect(asked.needsDecision).toMatchObject({ promptId: PULSE, answerKind: "combatants" });
    expect(asked.needsDecision!.options.map((o) => o.id)).toEqual([HIVE, "G"]);
    const plan = shoot(state, "H", { pulse: 5, choices: { [PULSE]: "G" } });
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    expect(hp(plan.finalState, "H")).toBe(16);
    expect(hp(plan.finalState, "G")).toBe(15);
  });

  test("1/round: a second Lock-On-consuming attack that round does not pulse", () => {
    const first = shoot(field(), "H", { pulse: 5, choices: { [PULSE]: "G" } }).finalState;
    const second = shoot(first, "G");
    expect(second.rejection).toBeUndefined();
    expect(second.needsDecision).toBeUndefined();
    expect(hp(second.finalState, "G")).toBe(11);
  });

  test("a rank-1 pilot's Lock-On-consuming attack does not pulse", () => {
    const plan = shoot(field(1), "H");
    expect(plan.needsDecision).toBeUndefined();
    expect(hp(plan.finalState, "G")).toBe(20);
  });

  test("Shepherd Drone Protocol moves the hive inside Sensors and refuses it outside", () => {
    const state = field(1);
    const sensors = state.combatants.A!.base.sensors!;
    const protocol = (s: EncounterState, toward: Cell) => refereeIntent(s, { type: "request_activate", actor: "A", action: "t_drone_commander:1", target: HIVE, toward } as RequestActivate as GenericResolutionIntent, ctx);
    const moved = protocol(state, squareCell(5, 5));
    expect(moved.rejection).toBeUndefined();
    expect(moved.finalState.combatants[HIVE]!.pos).toEqual(squareCell(5, 5));
    const far = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: HIVE, to: squareCell(2 + sensors + 1, 2) })).state;
    const stayed = protocol(far, squareCell(2 + sensors + 1, 4));
    expect(stayed.finalState.combatants[HIVE]!.pos).toEqual(squareCell(2 + sensors + 1, 2));
  });
});
