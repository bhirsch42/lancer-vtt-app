/**
 * `ms_sentinel_drone` off a REAL `spawnMech` carrier and the shipped sidecar (`ll1-drones` 5.2): the
 * row mints and deploys the drone, and its perimeter deals 3 kinetic to a hostile before a weapon
 * attack and before a tech attack, through `refereeIntent`. Lives in the engine package because
 * `spawnMech` needs `@lancer-vtt/compendium`; the pack's `entries/systems/sentinel-drone.test.ts`
 * covers the clause content and the Barrage worked example.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, grantedAffordanceKeys, squareCell, type Cell, type Combatant, type EncounterState, type PilotData, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate, type RequestAttack } from "@lancer-vtt/shared";
import { spawnMech } from "./spawn";
import { refereeIntent, type GenericResolutionIntent } from "./referee/refereeIntent";
import { refereeGmDamage } from "./referee/refereeGmDamage";
import { scriptedDiceSource } from "../dice";
import { loadSidecarChain, mergeOverlays, parseSidecar, SEED_OVERLAY, type LoadedOverlay, type SidecarFiles } from "./effects";

const ENTITY_ID = "ms_sentinel_drone";
const ACTION_ID = `${ENTITY_ID}:0`;
const DRONE_ID = "A:sentinel_drone:0";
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

function carrier(systems = [ENTITY_ID]): Combatant {
  const pilot: PilotData = {
    id: "p1",
    callsign: "GORGON",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 1, agi: 1, sys: 2, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Warden", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    owner: "actor-1",
  };
  return { ...unwrap(spawnMech({ combatantId: "A", pilotData: pilot, mechIdx: 0, compendium })), pos: squareCell(2, 2) };
}

const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 20 }] };
function unit(id: string, side: "pc" | "npc", pos: Cell): Combatant {
  return {
    id,
    kind: side === "pc" ? "mech" : "npc",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 5, edef: 5, speed: 4, size: 1, attackBonus: 0, techAttackBonus: 0, weapons: [RIFLE], allegiance: side },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

const ctx = { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] };

/** Deploy the sentinel at (2,7) off the real row: its Burst 2 covers x 0..4 on row 7. */
function deployed(...others: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of [carrier(), unit("W", "pc", squareCell(14, 7)), ...others]) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, sites: [squareCell(2, 7)] };
  const plan = refereeIntent(state, intent as GenericResolutionIntent, ctx);
  expect(plan.rejection).toBeUndefined();
  return plan.finalState;
}

function attack(state: EncounterState, args: { attacker: string; tech?: true }): EncounterState {
  const intent: RequestAttack = { type: "request_attack", attacker: args.attacker, target: { kind: "unit", id: "W" }, accuracy: 0, ...(args.tech ? { tech: true } : { weapon: "w_rifle" }) };
  const plan = refereeIntent(state, intent as GenericResolutionIntent, { ...ctx, dice: scriptedDiceSource([15, 4]) });
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
}
const hp = (state: EncounterState, id: string) => state.combatants[id]!.current.hp;

describe("ms_sentinel_drone off a real spawnMech (ll1-drones 5.2)", () => {
  test("the row mints, and deploys a Size-½ drone carrying the Burst 2 perimeter", () => {
    expect(grantedAffordanceKeys(carrier().base.affordances)).toContain(ACTION_ID);
    expect(deployed().combatants[DRONE_ID]).toMatchObject({ kind: "drone", pos: squareCell(2, 7), auraProfile: { radius: 2 }, deployedFrom: { combatantId: "A", entryId: ENTITY_ID } });
  });

  test("a hostile in the perimeter takes 3 before a weapon attack and 3 before a tech attack", () => {
    const s = deployed(unit("G", "npc", squareCell(3, 7)));
    const shot = attack(s, { attacker: "G" });
    expect(hp(shot, "G")).toBe(17);
    expect(hp(attack(shot, { attacker: "G", tech: true }), "G")).toBe(14);
  });

  test("wrong carrier: shot down by real GM damage, the perimeter fires nothing; a mech without the system has no row", () => {
    const s = deployed(unit("G", "npc", squareCell(3, 7)));
    const down = refereeGmDamage(s, { type: "request_gm_damage", target: DRONE_ID, amount: 20, damageType: "kinetic", ap: true }, { actorId: "authority", dice: scriptedDiceSource([]), overlay });
    expect(down.rejection).toBeUndefined();
    expect(hp(attack(down.finalState, { attacker: "G" }), "G")).toBe(20);
    expect(grantedAffordanceKeys(carrier([]).base.affordances)).not.toContain(ACTION_ID);
  });
});
