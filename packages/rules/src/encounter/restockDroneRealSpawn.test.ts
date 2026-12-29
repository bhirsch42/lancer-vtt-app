/**
 * `ms_restock_drone` off a REAL `spawnMech` carrier and the shipped sidecar (`ll1-drones` 6.3–6.4):
 * the row deploys a Priming drone to a free adjacent space and spends one of the system's two
 * Limited charges; once the deployer's turn ends the drone is primed, and an adjacent ally activates
 * it (`ms_restock_drone#Restock`, the drone as target) to clear 1d6 heat and a condition and reload a
 * Loading weapon, after which the drone is gone. Through `refereeIntent` and `refereeCommand`.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  hasStatus,
  isItemDestroyed,
  isWeaponLoaded,
  loadedResourceKey,
  squareCell,
  weaponInstanceKey,
  type Cell,
  type Combatant,
  type EncounterState,
  type PilotData,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { spawnMech } from "./spawn";
import { checkGrantedActionLegality } from "./economy";
import { refereeIntent, type GenericResolutionIntent } from "./referee/refereeIntent";
import { refereeCommand } from "./referee/refereeCommand";
import { scriptedDiceSource } from "../dice";
import { loadSidecarChain, mergeOverlays, parseSidecar, SEED_OVERLAY, type LoadedOverlay, type SidecarFiles } from "./effects";

const ENTITY_ID = "ms_restock_drone";
const DEPLOY = `${ENTITY_ID}:0`;
const RESTOCK = `${ENTITY_ID}#Restock`;
const DRONE = "A:restock_drone:0:0";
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
    callsign: "LANCASTER",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Mule", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    owner: "actor-1",
  };
  return { ...unwrap(spawnMech({ combatantId: "A", pilotData: pilot, mechIdx: 0, compendium })), pos: squareCell(2, 2) };
}

const CANNON: WeaponProfile = { id: "w_cannon", name: "Cannon", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, loading: true };

/** B: an ally with 5 heat, Jammed, and an unloaded Loading cannon. */
function ally(id: string, pos: Cell, side: "pc" | "npc" = "pc"): Combatant {
  return {
    id,
    kind: side === "pc" ? "mech" : "npc",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 8, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [CANNON], allegiance: side },
    current: { hp: 20, heat: 5, resources: { [loadedResourceKey(weaponInstanceKey(CANNON))]: 0 } },
    statuses: [{ name: "Jammed", expiry: { kind: "until_removed" } }],
  };
}

const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay };
const run = (state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState => {
  const plan = refereeCommand(state, command, ctx);
  expect(plan.rejection).toBeUndefined();
  return plan.finalState;
};

function activate(state: EncounterState, intent: RequestActivate, dice: number[] = []) {
  return refereeIntent(state, intent as GenericResolutionIntent, { ...ctx, dice: scriptedDiceSource(dice), checkpointConsumers: [] });
}

/** A on its turn deploys the drone at (3,2), adjacent to it; B stands at (4,2), adjacent to the drone. */
function deployed(...others: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [carrier(), ...others]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = run(s, { type: "activate_unit", actorId: "gm", combatantId: "A" });
  const plan = activate(s, { type: "request_activate", actor: "A", action: DEPLOY, sites: [squareCell(3, 2)] });
  expect(plan.rejection).toBeUndefined();
  return plan.finalState;
}

const restock = (actor: string): RequestActivate => ({ type: "request_activate", actor, action: RESTOCK, target: DRONE, choices: { [`${ENTITY_ID}#condition`]: "Jammed" } });

describe("ms_restock_drone off a real spawnMech (ll1-drones 6.3)", () => {
  test("the deploy lands a Priming Size-½ drone adjacent, linked to the system, and spends one Limited charge", () => {
    const s = deployed();
    expect(s.combatants[DRONE]).toMatchObject({ kind: "drone", pos: squareCell(3, 2), current: { hp: 5 }, deployedFrom: { combatantId: "A", entryId: ENTITY_ID } });
    expect(hasStatus(s.combatants[DRONE]!.statuses, "Priming")).toBe(true);
    expect(s.combatants.A!.current.affordanceState?.[ENTITY_ID]?.uses).toBe(1);
  });

  test("the worked example: after A's turn ends, adjacent B clears 1d6 heat and Jammed and reloads, and the drone is gone", () => {
    let s = deployed(ally("B", squareCell(4, 2)));
    s = run(s, { type: "end_turn", actorId: "gm", combatantId: "A" });
    expect(hasStatus(s.combatants[DRONE]!.statuses, "Priming")).toBe(false);
    s = run(s, { type: "activate_unit", actorId: "gm", combatantId: "B" });
    const plan = activate(s, restock("B"), [4]);
    expect(plan.rejection).toBeUndefined();
    const b = plan.finalState.combatants.B!;
    expect(b.current.heat).toBe(1);
    expect(hasStatus(b.statuses, "Jammed")).toBe(false);
    expect(isWeaponLoaded(b.current.resources, weaponInstanceKey(CANNON))).toBe(true);
    expect(plan.finalState.combatants[DRONE]).toBeUndefined();
    expect(isItemDestroyed(plan.finalState.combatants.A!.current.resources, "system:0")).toBe(false);
  });

  test("wrong carrier: before priming, from 2 away, and by a hostile, each is refused and changes nothing", () => {
    const primed = (extra: Combatant) => run(deployed(extra), { type: "end_turn", actorId: "gm", combatantId: "A" });
    expect(activate(deployed(ally("B", squareCell(4, 2))), restock("B"), [4]).rejection?.message).toContain("not available");
    expect(activate(primed(ally("F", squareCell(5, 2))), restock("F"), [4]).rejection?.message).toContain("does not carry");
    expect(activate(primed(ally("H", squareCell(4, 2), "npc")), restock("H"), [4]).rejection?.message).toContain("does not carry");
  });
});

describe("ms_restock_drone's Limited 2 (ll1-drones 6.4)", () => {
  test("two deploys spend both charges, a third is refused; a Restock activation spends none", () => {
    let s = deployed(ally("B", squareCell(4, 2)));
    const second = activate(s, { type: "request_activate", actor: "A", action: DEPLOY, sites: [squareCell(1, 2)] });
    expect(second.rejection).toBeUndefined();
    s = second.finalState;
    expect(s.combatants.A!.current.affordanceState?.[ENTITY_ID]?.uses).toBe(2);
    expect(Object.values(s.combatants).filter((c) => c.deployedFrom?.entryId === ENTITY_ID)).toHaveLength(2);
    expect(checkGrantedActionLegality({ state: s, actor: "A", action: DEPLOY, overlay }).ok).toBe(false);
    s = run(s, { type: "end_turn", actorId: "gm", combatantId: "A" });
    const used = activate(run(s, { type: "activate_unit", actorId: "gm", combatantId: "B" }), restock("B"), [4]);
    expect(used.rejection).toBeUndefined();
    expect(used.finalState.combatants.A!.current.affordanceState?.[ENTITY_ID]?.uses).toBe(2);
    expect(Object.values(used.finalState.combatants).filter((c) => c.deployedFrom?.entryId === ENTITY_ID)).toHaveLength(1);
  });
});
