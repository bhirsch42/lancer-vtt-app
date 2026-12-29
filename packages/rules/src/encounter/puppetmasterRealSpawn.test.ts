/**
 * `ms_puppetmaster` off a REAL `spawnMech` carrier and the shipped sidecar (`ll1-drones` 7.3, 7.4):
 * both Quick Tech rows mint, Guide the Flock moves a really deployed Hive Drone within the frozen
 * Sensors, and Electropulse hits a hostile beside it, all through `refereeIntent`. The pack's
 * `entries/systems/puppetmaster.test.ts` covers the clause content and the wrong carriers.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, grantedAffordanceKeys, squareCell, type Cell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { spawnMech } from "./spawn";
import { refereeIntent, type GenericResolutionIntent } from "./referee/refereeIntent";
import { scriptedDiceSource } from "../dice";
import { loadSidecarChain, mergeOverlays, parseSidecar, SEED_OVERLAY, type LoadedOverlay, type SidecarFiles } from "./effects";

const HIVE = "A:hive_drone:0";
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

function carrier(systems = ["ms_puppetmaster", "ms_hive_drone"]): Combatant {
  const pilot: PilotData = {
    id: "p1",
    callsign: "HYDRA",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 0, agi: 0, sys: 2, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Hydra", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    owner: "actor-1",
  };
  return { ...unwrap(spawnMech({ combatantId: "A", pilotData: pilot, mechIdx: 0, compendium })), pos: squareCell(2, 2) };
}

function goblin(pos: Cell): Combatant {
  return { id: "G", kind: "npc", name: "G", pos, base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 5, edef: 5, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" }, current: { hp: 20, heat: 0 }, statuses: [] };
}

const ctx = { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] };
function activate(state: EncounterState, action: string, extra: Partial<RequestActivate> = {}): EncounterState {
  const intent: RequestActivate = { type: "request_activate", actor: "A", action, ...extra };
  const plan = refereeIntent(state, intent as GenericResolutionIntent, ctx);
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
}

/** A deploys its hive at (2,7) off the real row, then its next turn starts so the Quick budget is fresh. */
function deployed(...others: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of [carrier(), ...others]) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
  return activate(state, "ms_hive_drone:0", { sites: [squareCell(2, 7)] });
}

describe("ms_puppetmaster off a real spawnMech (ll1-drones 7.3, 7.4)", () => {
  test("both Quick Tech rows mint; a mech without the system has neither", () => {
    expect(grantedAffordanceKeys(carrier().base.affordances)).toEqual(expect.arrayContaining(["ms_puppetmaster:0", "ms_puppetmaster:1"]));
    expect(grantedAffordanceKeys(carrier(["ms_hive_drone"]).base.affordances)).not.toContain("ms_puppetmaster:0");
  });

  test("Guide the Flock moves the really deployed hive within the frozen Sensors", () => {
    const state = deployed();
    expect(state.combatants.A!.base.sensors).toBeGreaterThanOrEqual(5);
    const after = activate(state, "ms_puppetmaster:0", { choices: { [`move_up_to:${HIVE}`]: "5,7" } });
    expect(after.combatants[HIVE]!.pos).toEqual(squareCell(5, 7));
  });

  test("Electropulse: a hostile beside the hive takes 2 energy", () => {
    const state = deployed(goblin(squareCell(3, 7)));
    const after = activate(state, "ms_puppetmaster:1", { choices: { "ms_puppetmaster#electropulse": "G" } });
    expect(after.combatants.G!.current.hp).toBe(18);
  });
});
