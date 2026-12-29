/**
 * `ms_hive_drone` off a REAL `spawnMech` carrier (`ll1-drones` Phases 2–3): the drone deploy rail
 * (2.1), a destroyed drone destroying its system and Drone Commander 1's +5 HP (2.2), the
 * deploy / recall / redeploy row (2.3), the swarm's allied soft cover (3.3) and its 1 AP tick (4.3). Lives in the engine package for the same reason as
 * `turretDronesRealSpawn.test.ts`: `spawnMech` needs `@lancer-vtt/compendium`, which the pack's own
 * tests can't import. The pack's `entries/systems/hive-drone.test.ts` covers the clause content.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  grantedAffordanceKeys,
  hasStatus,
  isItemDestroyed,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type PilotData,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { unwrap, type RequestActivate, type RequestAttack } from "@lancer-vtt/shared";
import { spawnMech, spawnObject } from "./spawn";
import { diceInputSource, resolve, resolveActivate } from "./resolve";
import { carriedAffordances } from "./economy";
import { directedDeployRequirement } from "./actionRegistry";
import { refereeIntent, type GenericResolutionIntent } from "./referee/refereeIntent";
import { refereeGmDamage } from "./referee/refereeGmDamage";
import { refereeCommand } from "./referee/refereeCommand";
import { refereeMove } from "./referee/refereeMove";
import { scriptedDiceSource } from "../dice";
import { loadSidecarChain, mergeOverlays, parseSidecar, SEED_OVERLAY, type LoadedOverlay, type SidecarFiles } from "./effects";
import { redeployObjectPromptId } from "./effects/interpret";

const ENTITY_ID = "ms_hive_drone";
const ACTION_ID = `${ENTITY_ID}:0`;
const DRONE_ID = `A:hive_drone:0`;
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

function pilot(opts: { systems?: string[]; talents?: Record<string, number>; destroyedItems?: string[] } = {}): PilotData {
  const { systems = [ENTITY_ID], talents = {}, destroyedItems } = opts;
  return {
    id: "p1",
    callsign: "BALOR",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents,
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: destroyedItems ? { m1: { destroyedItems } } : {},
    mechs: [{ id: "m1", name: "Hive One", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    owner: "actor-1",
  };
}

const HOME = squareCell(2, 2);
function carrier(opts?: Parameters<typeof pilot>[0]): Combatant {
  return { ...unwrap(spawnMech({ combatantId: "A", pilotData: pilot(opts), mechIdx: 0, compendium })), pos: HOME };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

/** A sight-blocking wall one column east of HOME, rows 1..3. */
function wall(): Combatant[] {
  return [1, 2, 3].map((y) => ({
    id: `wall${y}`,
    kind: "object" as const,
    name: "Wall",
    base: { allegiance: "npc" as const, maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" as const } },
    current: { hp: 10 },
    statuses: [],
    pos: squareCell(4, y),
  }));
}

function activate(state: EncounterState, args: { sites?: Cell[]; choices?: Record<string, string> } = {}): EncounterState {
  const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, ...(args.sites ? { sites: args.sites } : {}), ...(args.choices ? { choices: args.choices } : {}) };
  const plan = refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
}

function shootDown(state: EncounterState): EncounterState {
  const plan = refereeGmDamage(state, { type: "request_gm_damage", target: DRONE_ID, amount: 20, damageType: "kinetic", ap: true }, { actorId: "authority", dice: scriptedDiceSource([]), overlay });
  expect(plan.rejection).toBeUndefined();
  return plan.finalState;
}

const carries = (state: EncounterState) => carriedAffordances(state.combatants.A!, overlay).some((a) => a.key === ACTION_ID);

describe("ms_hive_drone — the drone deploy rail off a real spawnMech (ll1-drones Phase 2)", () => {
  test("mint: the deploy row is the composite id, its reach is the mech's Sensors, and the requirement is a 1-pick Size-½ Sensors placement", () => {
    const c = carrier();
    expect(grantedAffordanceKeys(c.base.affordances)).toContain(ACTION_ID);
    expect(c.base.sensors).toBeGreaterThan(1);
    expect(c.base.actionRanges?.[ACTION_ID]).toEqual([{ kind: "range", val: c.base.sensors! }]);
    expect(directedDeployRequirement({ ownerId: "A", id: ACTION_ID, overlay, state: arena(c) })).toEqual({ count: 1, size: 0.5, placement: "sensors" });
  });

  test("deploy within Sensors and line of sight: a Size-½ drone character, 5 HP, 10/10, on A's side, linked to system:0", () => {
    const after = activate(arena(carrier()), { sites: [squareCell(2, 7)] });
    const drone = after.combatants[DRONE_ID]!;
    expect(drone).toMatchObject({ kind: "drone", pos: squareCell(2, 7), current: { hp: 5 }, deployedFrom: { combatantId: "A", entryId: ENTITY_ID, itemKey: "system:0" } });
    expect(drone.base).toMatchObject({ size: 0.5, maxHp: 5, evasion: 10, edef: 10, allegiance: "pc" });
  });

  test("the engine wall refuses a cell out of line of sight and a cell outside Sensors", () => {
    const state = arena(carrier(), ...wall());
    const sensors = state.combatants.A!.base.sensors!;
    for (const site of [squareCell(6, 2), squareCell(2, 2 + sensors + 1)]) {
      const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, sites: [site] };
      const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } });
      expect(r.kind === "resolved" && r.steps.filter((s) => s.op === "spawn_object")).toEqual([]);
    }
  });

  test("deployed, the row asks for no placement and offers Recall or Redeploy; Redeploy moves the same drone, Recall removes it", () => {
    const out = activate(arena(carrier()), { sites: [squareCell(2, 7)] });
    expect(directedDeployRequirement({ ownerId: "A", id: ACTION_ID, overlay, state: out })).toBeUndefined();
    const hurt = { ...out, combatants: { ...out.combatants, [DRONE_ID]: { ...out.combatants[DRONE_ID]!, current: { hp: 3 } } } };
    const moved = activate(hurt, { choices: { [ENTITY_ID]: "redeploy", [redeployObjectPromptId("hive_drone")]: "6,6" } });
    expect(moved.combatants[DRONE_ID]).toMatchObject({ pos: { x: 6, y: 6 }, current: { hp: 3 } });
    const recalled = activate(moved, { choices: { [ENTITY_ID]: "recall" } });
    expect(recalled.combatants[DRONE_ID]).toBeUndefined();
  });

  test("a redeploy cell out of line of sight is not offered", () => {
    const out = activate(arena(carrier(), ...wall()), { sites: [squareCell(2, 7)] });
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, choices: { [ENTITY_ID]: "redeploy" } };
    const plan = refereeIntent(out, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
    expect(plan.needsDecision?.answerKind).toBe("cell");
    const offered = new Set(plan.needsDecision!.options.map((o) => o.id));
    expect(offered.has("1,6")).toBe(true);
    expect(offered.has("6,2")).toBe(false);
  });

  test("wrong carrier: a mech without the system has no row", () => {
    const c = carrier({ systems: [] });
    expect(grantedAffordanceKeys(c.base.affordances)).not.toContain(ACTION_ID);
  });
});

describe("ms_hive_drone — a destroyed drone destroys its system; Drone Commander 1 adds 5 HP (ll1-drones 2.2)", () => {
  test("shot down: the drone leaves the board, system:0 is destroyed on A, and the row is gone", () => {
    const out = activate(arena(carrier()), { sites: [squareCell(2, 7)] });
    expect(carries(out)).toBe(true);
    const down = shootDown(out);
    const wreck = down.combatants[DRONE_ID]!;
    expect(hasStatus(wreck.statuses, "Destroyed")).toBe(true);
    expect(wreck.pos).toBeNull();
    expect(isItemDestroyed(down.combatants.A!.current.resources, "system:0")).toBe(true);
    expect(carries(down)).toBe(false);
  });

  test("still destroyed after a redeploy of the mech (the marker persists), and repaired the row deploys afresh", () => {
    expect(grantedAffordanceKeys(carrier({ destroyedItems: ["system:0"] }).base.affordances)).toContain(ACTION_ID);
    const broken = arena(carrier({ destroyedItems: ["system:0"] }));
    expect(carries(broken)).toBe(false);
    const repaired = activate(arena(carrier()), { sites: [squareCell(2, 7)] });
    expect(repaired.combatants[DRONE_ID]?.pos).toEqual(squareCell(2, 7));
  });

  test("with the system restored in the same scene, the next deploy clears the wreck and mints a fresh drone", () => {
    const down = shootDown(activate(arena(carrier()), { sites: [squareCell(2, 7)] }));
    const restored = unwrap(applyEncounter(down, { type: "apply_resolved", actorId: "gm", kind: "test_repair", steps: [{ op: "destroy_item", target: "A", key: "system:0", destroyed: false }] })).state;
    expect(directedDeployRequirement({ ownerId: "A", id: ACTION_ID, overlay, state: restored })).toEqual({ count: 1, size: 0.5, placement: "sensors" });
    const fresh = activate(restored, { sites: [squareCell(5, 5)] });
    const drone = fresh.combatants[DRONE_ID]!;
    expect(hasStatus(drone.statuses, "Destroyed")).toBe(false);
    expect(drone).toMatchObject({ pos: squareCell(5, 5), current: { hp: 5 } });
  });

  test("the sweep runs once: a later destruction elsewhere does not re-destroy a restored system", () => {
    const down = shootDown(activate(arena(carrier(), { ...unwrap(spawnObject({ combatantId: "crate", name: "Crate", size: 1 })), pos: squareCell(10, 10) }), { sites: [squareCell(2, 7)] }));
    const restored = unwrap(applyEncounter(down, { type: "apply_resolved", actorId: "gm", kind: "test_repair", steps: [{ op: "destroy_item", target: "A", key: "system:0", destroyed: false }] })).state;
    const plan = refereeGmDamage(restored, { type: "request_gm_damage", target: "crate", amount: 20, damageType: "kinetic", ap: true }, { actorId: "authority", dice: scriptedDiceSource([]), overlay });
    expect(plan.rejection).toBeUndefined();
    expect(hasStatus(plan.finalState.combatants.crate!.statuses, "Destroyed")).toBe(true);
    expect(isItemDestroyed(plan.finalState.combatants.A!.current.resources, "system:0")).toBe(false);
  });

  test("a Drone Commander 1 pilot's drone has 10 HP; a pilot without it, 5", () => {
    const dc = activate(arena(carrier({ talents: { t_drone_commander: 1 } })), { sites: [squareCell(2, 7)] });
    expect(dc.combatants.A!.base.droneHpBonus).toBe(5);
    expect(dc.combatants[DRONE_ID]).toMatchObject({ base: { maxHp: 10 }, current: { hp: 10 } });
    const plain = activate(arena(carrier()), { sites: [squareCell(2, 7)] });
    expect(plain.combatants.A!.base.droneHpBonus).toBeUndefined();
    expect(plain.combatants[DRONE_ID]).toMatchObject({ base: { maxHp: 5 }, current: { hp: 5 } });
  });
});

describe("ms_hive_drone — the swarm's allied soft cover off the real mech (ll1-drones 3.3)", () => {
  const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 20 }] };
  const unit = (id: string, side: "pc" | "npc", pos: Cell): Combatant => ({
    id,
    kind: side === "pc" ? "mech" : "npc",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [RIFLE], allegiance: side },
    current: { hp: 20, heat: 0 },
    statuses: [],
  });

  function coverOn(state: EncounterState, attacker: string, target: string) {
    const intent: RequestAttack = { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: "w_rifle", accuracy: 0 };
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([12, 5, 4])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    return r.steps.find((x): x is ToHitStep => x.op === "to_hit")?.cover;
  }

  test("deployed off the real row, the hive covers the deployer's ally in its field and itself, not a hostile there or an ally past it", () => {
    // The hive lands at (2,7); its Burst 2 covers x 0..4 on row 7. E fires down the row from x 14.
    const state = activate(arena(carrier(), unit("B", "pc", squareCell(4, 7)), unit("O", "pc", squareCell(6, 7)), unit("H", "npc", squareCell(3, 7)), unit("E", "npc", squareCell(14, 7))), { sites: [squareCell(2, 7)] });
    expect(state.combatants[DRONE_ID]?.auraProfile).toEqual({ radius: 2, facets: ["ally_soft_cover"] });
    expect(coverOn(state, "E", "B")).toBe("soft");
    expect(coverOn(state, "E", DRONE_ID)).toBe("soft");
    expect(coverOn(state, "E", "O")).toBeUndefined();
    expect(coverOn(state, "B", "H")).toBeUndefined();
  });

  test("shot down, the swarm is gone: the same ally has no cover", () => {
    const state = activate(arena(carrier(), unit("B", "pc", squareCell(4, 7)), unit("E", "npc", squareCell(14, 7))), { sites: [squareCell(2, 7)] });
    expect(coverOn(shootDown(state), "E", "B")).toBeUndefined();
  });
});

describe("ms_hive_drone — the swarm's 1 AP tick off the real mech (ll1-drones 4.3)", () => {
  const goblin = (pos: Cell): Combatant => ({
    id: "G",
    kind: "npc",
    name: "Goblin",
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 2, evasion: 8, edef: 8, speed: 20, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  });
  const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay };
  const run = (state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState => {
    const plan = refereeCommand(state, command, ctx);
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };
  const passTurn = (state: EncounterState) => run(run(state, { type: "activate_unit", actorId: "gm", combatantId: "A" }), { type: "end_turn", actorId: "gm", combatantId: "A" });
  const goblinsTurn = (state: EncounterState) => run(passTurn(state), { type: "activate_unit", actorId: "gm", combatantId: "G" });
  const hp = (state: EncounterState) => state.combatants.G!.current.hp;

  test("deployed off the real row onto a hostile: nothing on landing, 1 AP at its turn start, and the tick rides an aura_trigger card", () => {
    const deployed = activate(arena(carrier(), goblin(squareCell(3, 7))), { sites: [squareCell(2, 7)] });
    expect(hp(deployed)).toBe(20);
    const plan = refereeCommand(passTurn(deployed), { type: "activate_unit", actorId: "gm", combatantId: "G" }, ctx);
    expect(hp(plan.finalState)).toBe(19);
    const card = plan.entries.map((e) => e.broadcastRider).find((r) => (r as { resolution?: { kind?: string } } | undefined)?.resolution?.kind === "aura_trigger") as { resolution: { about: { actor: string; item?: { name: string } } } } | undefined;
    expect(card?.resolution.about).toMatchObject({ actor: "A", item: { name: "Hive Drone" } });
  });

  test("a request_move into the field ticks once; redeployed away, the field no longer holds the Goblin", () => {
    let s = goblinsTurn(activate(arena(carrier(), goblin(squareCell(9, 7))), { sites: [squareCell(2, 7)] }));
    expect(hp(s)).toBe(20);
    const moved = refereeMove(s, { type: "request_move", combatantId: "G", to: squareCell(4, 7) }, { ...ctx, checkpointConsumers: [] });
    expect(moved.rejection).toBeUndefined();
    s = moved.finalState;
    expect(hp(s)).toBe(19);
    s = run(run(s, { type: "end_turn", actorId: "gm", combatantId: "G" }), { type: "end_round", actorId: "gm" });
    s = run(s, { type: "activate_unit", actorId: "gm", combatantId: "A" });
    const away = activate(s, { choices: { [ENTITY_ID]: "redeploy", [redeployObjectPromptId("hive_drone")]: "2,12" } });
    expect(away.combatants[DRONE_ID]?.pos).toEqual(squareCell(2, 12));
    const next = run(run(away, { type: "end_turn", actorId: "gm", combatantId: "A" }), { type: "activate_unit", actorId: "gm", combatantId: "G" });
    expect(hp(next)).toBe(19);
  });

  test("wrong carrier: shot down by real GM damage, the swarm deals nothing", () => {
    const s = shootDown(activate(arena(carrier(), goblin(squareCell(3, 7))), { sites: [squareCell(2, 7)] }));
    expect(hp(goblinsTurn(s))).toBe(20);
  });
});
