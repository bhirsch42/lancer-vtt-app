/**
 * The referee-tier composition proof for `ms_turret_drones`'s deploy action, beside the other
 * `refereeIntent` tests in this directory (`resolutionWarningsRider.test.ts`). The entry test
 * (`packs/core-rulebook/entries/systems/turret-drones.test.ts`) and its real-spawn
 * sibling (`../turretDronesRealSpawn.test.ts`) prove `resolveActivate` alone deploys a RAW-exact
 * turret; this file proves the ONE level up `resolveActivate` alone can't reach — that
 * `refereeIntent` folds the resolver's `apply_resolved` together with the granted-action
 * economy's `spend_action_use` SIBLING into a single atomic batch, so one undo reverses both
 * together and a real `request_activate` off the room genuinely drains the engine's own
 * Limited-charge cap, not just the resolver's steps in isolation.
 *
 * Uses a real `spawnMech` carrier (`loadCoreCompendium` + an Everest with
 * `loadout.systems: ["ms_turret_drones"]`), never a hand-built `base`.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { spawnMech } from "../spawn";
import { scriptedDiceSource } from "../../dice";
import { loadSidecarChain, mergeOverlays, SEED_OVERLAY, parseSidecar, type LoadedOverlay, type SidecarFiles } from "../effects";
import { refereeIntent, type GenericResolutionIntent, type RefereeIntentCtx } from "./refereeIntent";

const ENTITY_ID = "ms_turret_drones";
const ACTION_ID = `${ENTITY_ID}:0`;
const EVEREST = "mf_standard_pattern_i_everest";

const compendium = loadCoreCompendium();

function realOverlay(): LoadedOverlay {
  const root = join(import.meta.dir, "../../../../../packs/core-rulebook/sidecar");
  const files: SidecarFiles = { "manifest.json": readFileSync(join(root, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(root, "overlay"))) {
    if (name.endsWith(".json")) files[`overlay/${name}`] = readFileSync(join(root, "overlay", name), "utf8");
  }
  return mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(files)]));
}

function pilotWithTurret(): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Everest One",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [ENTITY_ID] }],
      },
    ],
    owner: "actor-1",
  };
}

function turretCarrier(id: string): Combatant {
  const spawned = unwrap(spawnMech({ combatantId: id, pilotData: pilotWithTurret(), mechIdx: 0, compendium }));
  return { ...spawned, pos: squareCell(0, 0) };
}

function arena(c: Combatant): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: c.id })).state;
  return state;
}

describe("refereeIntent — request_activate on a REAL mech's ms_turret_drones composite id (turret-drones-deploy-gate Phase 1 step 4)", () => {
  test("the plan's batch contains the spawn_object step AND the spend_action_use sibling {grain:'scene', max:3, pool:'ms_turret_drones'}", () => {
    const state = arena(turretCarrier("c1"));
    const intent: RequestActivate = { type: "request_activate", actor: "c1", action: ACTION_ID, sites: [squareCell(1, 0)] };
    const ctx: RefereeIntentCtx = { actorId: "c1", dice: scriptedDiceSource([]), overlay: realOverlay(), checkpointConsumers: [] };

    const plan = refereeIntent(state, intent as GenericResolutionIntent, ctx);
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.entries).toHaveLength(1);

    const command = plan.entries[0]!.command;
    expect(command.type).toBe("batch");
    if (command.type !== "batch") throw new Error("unreachable");

    const applyResolved = command.commands.find((c) => c.type === "apply_resolved");
    expect(applyResolved).toBeDefined();
    if (applyResolved?.type !== "apply_resolved") throw new Error("unreachable");
    expect(applyResolved.steps.some((s) => s.op === "spawn_object")).toBe(true);

    expect(command.commands).toContainEqual({
      type: "spend_action_use",
      actorId: "c1",
      combatantId: "c1",
      actionId: ACTION_ID,
      grain: "scene",
      max: 3,
      pool: ENTITY_ID,
    });
  });

  test("applying the plan's finalState leaves the engine's own consumed count at 1/3 — the sibling fold genuinely wrote through, not just present in the unapplied plan", () => {
    const state = arena(turretCarrier("c1"));
    const intent: RequestActivate = { type: "request_activate", actor: "c1", action: ACTION_ID, sites: [squareCell(1, 0)] };
    const ctx: RefereeIntentCtx = { actorId: "c1", dice: scriptedDiceSource([]), overlay: realOverlay(), checkpointConsumers: [] };

    const plan = refereeIntent(state, intent as GenericResolutionIntent, ctx);
    expect(plan.finalState.combatants["c1"]!.current.affordanceState?.["ms_turret_drones"]?.uses).toBe(1);
  });
});
