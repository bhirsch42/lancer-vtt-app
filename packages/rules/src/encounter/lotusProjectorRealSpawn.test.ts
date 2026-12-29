/**
 * `ms_lotus_projector` off a REAL `spawnMech` carrier and the shipped sidecar (`ll1-drones` 3.4): the
 * row mints and deploys an Invisible scout drone, and its field takes Invisible's coin and the Hide
 * action from hostiles inside it; (4.4) the field reveals a hostile it lands on or redeploys onto,
 * and strips Hidden from one ending its turn inside. Lives in the engine package because `spawnMech` needs
 * `@lancer-vtt/compendium`; the pack's `entries/systems/lotus-projector.test.ts` covers the clause
 * content.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, grantedAffordanceKeys, hasStatus, squareCell, type Cell, type Combatant, type EncounterState, type PilotData, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate, type RequestAttack } from "@lancer-vtt/shared";
import { spawnMech } from "./spawn";
import { diceInputSource, resolve } from "./resolve";
import { refereeIntent, type GenericResolutionIntent } from "./referee/refereeIntent";
import { refereeSelfAction } from "./referee/refereeSelfAction";
import { refereeCommand } from "./referee/refereeCommand";
import { redeployObjectPromptId } from "./effects/interpret";
import { scriptedDiceSource } from "../dice";
import { loadSidecarChain, mergeOverlays, parseSidecar, SEED_OVERLAY, type LoadedOverlay, type SidecarFiles } from "./effects";

const ENTITY_ID = "ms_lotus_projector";
const ACTION_ID = `${ENTITY_ID}:0`;
const DRONE_ID = "A:lotus_projector:0";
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
    callsign: "LOTUS",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 1, agi: 2, sys: 2, eng: 1 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Scout", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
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
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [RIFLE], allegiance: side },
    current: { hp: 20, heat: 0 },
    statuses: [{ name: "Invisible", expiry: { kind: "until_removed" } }],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

/** Deploy the projector at (2,7) off the real row: its Burst 2 covers x 0..4 on row 7. */
function deployed(...others: Combatant[]): EncounterState {
  const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, sites: [squareCell(2, 7)] };
  const plan = refereeIntent(arena(carrier(), ...others), intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
  expect(plan.rejection).toBeUndefined();
  return plan.finalState;
}

/** Whether `attacker`'s shot at `target` drew Invisible's coin (scripted to its miss face). */
function coined(state: EncounterState, attacker: string, target: string): boolean {
  const intent: RequestAttack = { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: "w_rifle", accuracy: 0 };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([1, 12, 4])), actorId: "authority", effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r.steps.some((s) => s.op === "miss_chance");
}

describe("ms_lotus_projector off a real spawnMech (ll1-drones 3.4)", () => {
  test("the row mints, and deploys an Invisible Size-½ drone carrying the field", () => {
    expect(grantedAffordanceKeys(carrier().base.affordances)).toContain(ACTION_ID);
    const drone = deployed().combatants[DRONE_ID]!;
    expect(drone).toMatchObject({ kind: "drone", pos: squareCell(2, 7), deployedFrom: { combatantId: "A", entryId: ENTITY_ID, itemKey: "system:0" }, auraProfile: { radius: 2, facets: ["deny_hide", "deny_invisible"] } });
    expect(hasStatus(drone.statuses, "Invisible")).toBe(true);
  });

  test("an Invisible hostile in the field has no coin and can't Hide; an allied Invisible one keeps both", () => {
    const state = deployed(unit("H", "npc", squareCell(3, 7)), unit("B", "pc", squareCell(1, 7)));
    expect(coined(state, "A", "H")).toBe(false);
    expect(refereeSelfAction(state, { type: "request_hide", actor: "H" }, { actorId: "authority" }).rejection?.message).toContain("field");
    expect(coined(state, "H", "B")).toBe(true);
    expect(refereeSelfAction(state, { type: "request_hide", actor: "B" }, { actorId: "authority" }).rejection).toBeUndefined();
  });

  test("wrong carrier: a hostile just outside the field keeps its coin; a mech without the system has no row", () => {
    expect(coined(deployed(unit("H", "npc", squareCell(6, 7))), "A", "H")).toBe(true);
    expect(grantedAffordanceKeys(carrier([]).base.affordances)).not.toContain(ACTION_ID);
  });
});

describe("ms_lotus_projector's reveal and Hidden strip off a real spawnMech (ll1-drones 4.4)", () => {
  const masked = (id: string, pos: Cell): Combatant => ({ ...unit(id, "npc", pos), statuses: [] });
  const activate = (state: EncounterState, choices: Record<string, string>) => {
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, choices };
    const plan = refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };

  test("the deploy reveals the hostile it lands on, not the one past it; a redeploy onto the second reveals it", () => {
    const s = deployed(masked("H", squareCell(3, 7)), masked("F", squareCell(9, 7)));
    expect(s.combatants.H!.disclosure).toBe("full");
    expect(s.combatants.F!.disclosure).toBeUndefined();
    const moved = activate(s, { [ENTITY_ID]: "redeploy", [redeployObjectPromptId("lotus_projector")]: "8,7" });
    expect(moved.combatants[DRONE_ID]?.pos).toEqual(squareCell(8, 7));
    expect(moved.combatants.F!.disclosure).toBe("full");
  });

  test("a Hidden, Invisible hostile ending its turn in the field is no longer Hidden", () => {
    const h: Combatant = { ...unit("H", "npc", squareCell(3, 7)), statuses: [{ name: "Hidden", expiry: { kind: "until_removed" } }, { name: "Invisible", expiry: { kind: "until_removed" } }] };
    let s = deployed(h);
    const run = (st: EncounterState, command: Parameters<typeof refereeCommand>[1]) => {
      const plan = refereeCommand(st, command, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
      expect(plan.rejection).toBeUndefined();
      return plan.finalState;
    };
    for (const id of ["A", "H"]) s = run(run(s, { type: "activate_unit", actorId: "gm", combatantId: id }), { type: "end_turn", actorId: "gm", combatantId: id });
    expect(hasStatus(s.combatants.H!.statuses, "Hidden")).toBe(false);
    expect(hasStatus(s.combatants.H!.statuses, "Invisible")).toBe(true);
  });
});
