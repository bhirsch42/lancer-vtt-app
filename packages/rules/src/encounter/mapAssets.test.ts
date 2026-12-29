/**
 * **Map assets** (`decisions/0193`, `projects/map-assets.md` Phase 2): the catalogue spawn, the
 * rig flattening them (`projects/terraformer-clears-assets.md`), the `remains` sweep, and zone clearance. The rig
 * cases run through the real `refereeMove` entry point, as `bulldoze.test.ts` does, so the sweep
 * and the destroy-consequence chain behind it are the wiring under test. The attack path and its
 * undo are `backend/src/mapAssets.integration.test.ts`.
 *
 * Rig geometry: a Size-4 rig anchored at (0,0) drives to (8,0), sweeping x∈[0,11], y∈[0,3]. A
 * scale tree anchored at (5,1) (Size 3 centres on its anchor) covers x∈[4,6], y∈[0,2], inside the band and clear of the rig's
 * final footprint (x∈[8,11]).
 */
import { describe, expect, test } from "bun:test";
import {
  MAP_ASSETS,
  TERRAFORMING_STATUS,
  applyEncounter,
  emptyEncounter,
  hasStatus,
  loadEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type SitrepZone,
  type TerrainMap,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { spawnAsset } from "./spawn";
import { resolveAssetRemains } from "./assetRemains";
import { refereeMove } from "./referee/refereeMove";
import { zoneClearance } from "./sitrep/clearance";
import { SEED_OVERLAY } from "./effects";
import { scriptedDiceSource } from "../dice";
import type { RefereePlan } from "./referee/types";
import { isResolutionBroadcastRider } from "./referee/refereeIntent";

const at = (x: number, y: number): Cell => squareCell(x, y);
const TREE_CELLS = ["4,0", "5,0", "6,0", "4,1", "5,1", "6,1", "4,2", "5,2", "6,2"];

function rig(pos: Cell, speed = 30): Combatant {
  return {
    id: "rig",
    kind: "mech",
    name: "rig",
    pos,
    base: { maxHp: 60, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed, size: 4, attackBonus: 0, allegiance: "pc" },
    current: { hp: 60, heat: 0 },
    statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }],
  };
}

/** A plain 1-HP object: no `assetId`, so it keeps `decisions/0057`'s Destroyed marker. */
function crate(pos: Cell): Combatant {
  return {
    id: "crate",
    kind: "object",
    name: "crate",
    pos,
    base: { maxHp: 1, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, destructionOutcome: "destroyOutright", allegiance: "npc", objectProfile: { cover: "hard" } },
    current: { hp: 1 },
    statuses: [],
  };
}

function board(terrain: TerrainMap = {}): EncounterState {
  return { ...emptyEncounter("enc", "Grove", "2d-square"), mapRadius: 20, terrain };
}

/** Spawn `assetId` at `anchor` through the same batch the CLI dispatches. */
function withAsset(state: EncounterState, args: { assetId: string; anchor: Cell; id?: string; sections?: number; axis?: "h" | "v" }): EncounterState {
  const { assetId, anchor, id = "tree", sections, axis } = args;
  const spawned = unwrap(spawnAsset({ actorId: "gm", assetId, at: anchor, id, ...(sections !== undefined ? { sections } : {}), ...(axis !== undefined ? { axis } : {}) }));
  return unwrap(applyEncounter(state, spawned.command)).state;
}

function withHp(state: EncounterState, id: string, hp: number): EncounterState {
  const c = state.combatants[id]!;
  return { ...state, combatants: { ...state.combatants, [id]: { ...c, current: { ...c.current, hp } } } };
}

/** Add the rig and activate it so a PLAY move is legal. */
function withRig(state: EncounterState, pos: Cell = at(0, 0)): EncounterState {
  const s = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: rig(pos) })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "rig" })).state;
}

/** The 2d6 run-over, scripted to 4+5 = 9 (8 after a scale tree's Armor 1). */
function drive(state: EncounterState, to: Cell): RefereePlan {
  return refereeMove(state, { type: "request_move", combatantId: "rig", to }, { dice: scriptedDiceSource([4, 5]), overlay: SEED_OVERLAY, checkpointConsumers: [], actorId: "gm" });
}

function driven(state: EncounterState, to: Cell): EncounterState {
  const plan = drive(state, to);
  expect(plan.rejection).toBeUndefined();
  return plan.finalState;
}

function warningsOf(plan: RefereePlan): string[] {
  return plan.entries.flatMap((e) => (isResolutionBroadcastRider(e.broadcastRider) ? (e.broadcastRider.resolution.warnings ?? []) : []));
}

// ── 2.1: the catalogue spawn ─────────────────────────────────────────────────────────────────

describe("spawnAsset", () => {
  test("a scale tree spawns as one placed Size-3 object with the catalogue's snapshotted mechanics and its assetId", () => {
    const s = withAsset(board(), { assetId: "scale-tree", anchor: at(5, 1) });
    const tree = s.combatants.tree!;
    expect(tree.kind).toBe("object");
    expect(tree.assetId).toBe("scale-tree");
    expect(tree.name).toBe(MAP_ASSETS["scale-tree"].label);
    expect(tree.pos).toEqual(at(5, 1));
    expect(tree.base).toMatchObject({ size: 3, maxHp: 30, evasion: 5, armor: 1 });
    expect(tree.current.hp).toBe(30);
    expect(tree.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard", rooted: true, remains: "deadfall" });
  });

  test("the reactor spawns with its catalogue HP, not 10 per Size", () => {
    const reactor = unwrap(spawnAsset({ actorId: "gm", assetId: "reactor", at: at(10, 10), id: "reactor" })).combatants[0]!;
    expect(reactor.base).toMatchObject({ size: 5, maxHp: 15, armor: 1 });
    expect(reactor.current.hp).toBe(15);
  });

  test("a fallen trunk spawns its sections along the axis as one object group, each Size 1 and 10 HP", () => {
    const s = withAsset(board(), { assetId: "fallen-trunk", anchor: at(2, 5), id: "log", sections: 4, axis: "v" });
    const sections = ["log:0", "log:1", "log:2", "log:3"].map((id) => s.combatants[id]!);
    expect(sections.map((c) => c.pos)).toEqual([at(2, 5), at(2, 6), at(2, 7), at(2, 8)]);
    for (const c of sections) {
      expect(c).toMatchObject({ assetId: "fallen-trunk", objectGroupId: "log" });
      expect(c.base).toMatchObject({ size: 1, maxHp: 10 });
    }
  });

  test("the trunk defaults to its minimum section count laid out horizontally", () => {
    const { combatants } = unwrap(spawnAsset({ actorId: "gm", assetId: "fallen-trunk", at: at(0, 0), id: "log" }));
    expect(combatants.map((c) => c.id)).toEqual(["log:0", "log:1", "log:2"]);
  });

  test("an unknown assetId is refused, naming the catalogue", () => {
    const r = spawnAsset({ actorId: "gm", assetId: "giant-mushroom", at: at(0, 0), id: "x" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('unknown asset "giant-mushroom"');
  });

  test("sections outside the entry's range, or on an asset without sections, are refused", () => {
    for (const sections of [2, 7, 3.5]) {
      expect(spawnAsset({ actorId: "gm", assetId: "fallen-trunk", at: at(0, 0), id: "log", sections }).ok).toBe(false);
    }
    expect(spawnAsset({ actorId: "gm", assetId: "scale-tree", at: at(0, 0), id: "t", sections: 3 }).ok).toBe(false);
  });

  test("a loaded encounter whose asset names an id the catalogue doesn't know still loads", () => {
    const s = withAsset(board(), { assetId: "scale-tree", anchor: at(5, 1) });
    const stored = JSON.parse(JSON.stringify({ ...s, combatants: { tree: { ...s.combatants.tree!, assetId: "retired-asset" } } }));
    const loaded = loadEncounter(stored, "enc");
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.value.combatants.tree!.assetId).toBe("retired-asset");
  });
});

// ── the rig flattens assets (terraformer-clears-assets) ──────────────────────────────────────

/** The combatant ids the sweep's batch removes, in batch order. */
function removedBy(plan: RefereePlan): string[] {
  return plan.entries.flatMap((e) => (e.command.type === "batch" ? e.command.commands.flatMap((c) => (c.type === "remove_combatant" ? [c.combatantId] : [])) : []));
}

describe("the rig flattens every asset its band touches", () => {
  test("a scale tree in the band is removed outright: no damage roll, no knockback, no deadfall, no Destroyed marker", () => {
    const s = withRig(withAsset(board(), { assetId: "scale-tree", anchor: at(5, 1) }));
    const plan = drive(s, at(8, 0));
    expect(plan.rejection).toBeUndefined();
    const after = plan.finalState;
    expect(after.combatants.tree).toBeUndefined();
    expect(after.order).not.toContain("tree");
    expect(after.terrain).toEqual({});
    expect(warningsOf(plan)).toEqual([]);
    // Nothing but the tree stood in the band, so nothing was run over and no 2d6 was rolled.
    const sweep = plan.entries.find((e) => e.command.type === "batch" && e.command.commands.some((c) => c.type === "remove_combatant"))!;
    if (sweep.command.type !== "batch") throw new Error("expected a batch");
    expect(sweep.command.commands.some((c) => c.type === "apply_resolved")).toBe(false);
  });

  test("the removal rides the sweep's own batch with the terrain erase, so one undo restores both", () => {
    const s = withRig(withAsset(board({ "2,1": { tile: "mud" } }), { assetId: "scale-tree", anchor: at(5, 1) }));
    const plan = drive(s, at(8, 0));
    const sweeps = plan.entries.filter((e) => e.command.type === "batch" && e.command.commands.some((c) => c.type === "remove_combatant"));
    expect(sweeps).toHaveLength(1);
    const batch = sweeps[0]!.command;
    if (batch.type !== "batch") throw new Error("expected a batch");
    expect(batch.commands.map((c) => c.type)).toEqual(["apply_terrain_map", "remove_combatant"]);
  });

  test("the log names each asset removed", () => {
    const s = withRig(withAsset(board(), { assetId: "scale-tree", anchor: at(5, 1) }));
    const plan = drive(s, at(8, 0));
    const riders = plan.entries.flatMap((e) => (isResolutionBroadcastRider(e.broadcastRider) ? [e.broadcastRider.resolution] : []));
    expect(riders).toHaveLength(1);
    expect(riders[0]!.kind).toBe("bulldoze_sweep");
    expect(riders[0]!.steps.filter((st) => st.op === "despawn_object").map((st) => (st.op === "despawn_object" ? st.combatant.id : ""))).toEqual(["tree"]);
  });

  test("the rig may end its move on a live tree, and the tree is gone", () => {
    const s = withRig(withAsset(board(), { assetId: "scale-tree", anchor: at(5, 1) }));
    const plan = drive(s, at(4, 0));
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants.rig!.pos).toEqual(at(4, 0));
    expect(plan.finalState.combatants.tree).toBeUndefined();
  });

  test("the rig may end its move on a passable horsetail stand, and the stand is gone", () => {
    const s = withRig(withAsset(board(), { assetId: "horsetail-stand", anchor: at(5, 0), id: "reeds" }));
    const plan = drive(s, at(4, 0));
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants.reeds).toBeUndefined();
  });

  test("a fallen trunk loses only the sections the band touches", () => {
    // Vertical from (11,2): sections at y = 2, 3, 4, 5. The band is y∈[0,3].
    const s = withRig(withAsset(board(), { assetId: "fallen-trunk", anchor: at(11, 2), id: "log", sections: 4, axis: "v" }));
    const plan = drive(s, at(8, 0));
    expect(plan.rejection).toBeUndefined();
    const left = Object.values(plan.finalState.combatants).filter((c) => c.objectGroupId === "log");
    expect(left.map((c) => c.pos).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([at(11, 4), at(11, 5)]);
    expect(removedBy(plan).sort()).toEqual(["log:0", "log:1"]);
  });

  test("an already Destroyed asset still on the board is removed too", () => {
    const s = withRig(withAsset(board(), { assetId: "hauler-wreck", anchor: at(5, 0), id: "hulk" }));
    const hulk = s.combatants.hulk!;
    const dead = { ...s, combatants: { ...s.combatants, hulk: { ...hulk, current: { ...hulk.current, hp: 0 }, statuses: [{ name: "Destroyed", expiry: { kind: "scene" as const } }] } } };
    const plan = drive(dead, at(8, 0));
    expect(plan.finalState.combatants.hulk).toBeUndefined();
  });

  test("a live hauler wreck asset is removed, not knocked back", () => {
    const s = withRig(withAsset(board(), { assetId: "hauler-wreck", anchor: at(5, 0), id: "hulk" }));
    const plan = drive(s, at(8, 0));
    expect(plan.finalState.combatants.hulk).toBeUndefined();
    expect(removedBy(plan)).toEqual(["hulk"]);
  });

  test("a plain object keeps the run-over: damaged and knocked back, not removed", () => {
    const tough = { ...crate(at(5, 1)), base: { ...crate(at(5, 1)).base, maxHp: 20 }, current: { hp: 20 } };
    const s = withRig(unwrap(applyEncounter(board(), { type: "add_combatant", actorId: "gm", combatant: tough })).state);
    const plan = drive(s, at(8, 0));
    const after = plan.finalState.combatants.crate!;
    expect(after.current.hp).toBe(11);
    expect(after.pos).not.toEqual(at(5, 1));
    expect(removedBy(plan)).toEqual([]);
  });
});

// ── 2.3: remains ─────────────────────────────────────────────────────────────────────────────

describe("remains: an asset felled by anything but the rig is unplaced and leaves its tile", () => {
  const destroyed = (c: Combatant): Combatant => ({ ...c, current: { ...c.current, hp: 0 }, statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }] });

  test("a felled scale tree is owed its unplace and deadfall over its nine cells", () => {
    const s = withAsset(board(), { assetId: "scale-tree", anchor: at(5, 1) });
    const owed = resolveAssetRemains({ ...s, combatants: { tree: destroyed(s.combatants.tree!) } });
    expect(owed.unplaceSteps.map((m) => [m.target, m.to])).toEqual([["tree", null]]);
    const treeCells = TREE_CELLS.map((k) => k.split(",").map(Number) as [number, number]);
    expect(owed.paints).toEqual(expect.arrayContaining(treeCells.map(([x, y]) => ({ cell: at(x, y), tile: "deadfall" }))));
    expect(owed.paints).toHaveLength(9);
  });

  test("a rig sweep over an earlier tree's deadfall erases it, and nothing repaints it", () => {
    const deadfall: TerrainMap = Object.fromEntries(TREE_CELLS.map((k) => [k, { tile: "deadfall" }]));
    const s = withAsset(board(deadfall), { assetId: "scale-tree", anchor: at(5, 1) });
    const felled = { ...s, combatants: { tree: { ...destroyed(s.combatants.tree!), pos: null } } };
    // A 1-HP crate in the band, so a destroy lands and the consequence chain (and the asset re-scan in it) runs.
    const withCrate = unwrap(applyEncounter(withRig(felled), { type: "add_combatant", actorId: "gm", combatant: crate(at(7, 3)) })).state;
    const back = driven(withCrate, at(4, 0));
    expect(hasStatus(back.combatants.crate!.statuses, "Destroyed")).toBe(true);
    for (const key of TREE_CELLS) expect(back.terrain[key]).toBeUndefined();
    expect(back.combatants.tree!.pos).toBeNull();
  });

  test("a destroyed hauler wreck is owed its unplace and loose debris on its cell", () => {
    const s = withAsset(board(), { assetId: "hauler-wreck", anchor: at(5, 0), id: "hulk" });
    expect(s.combatants.hulk!.base.objectProfile).toEqual({ cover: "hard", blocksMovement: false, moveCost: 2, remains: "loose-debris" });
    const owed = resolveAssetRemains({ ...s, combatants: { hulk: destroyed(s.combatants.hulk!) } });
    expect(owed.unplaceSteps.map((m) => [m.target, m.to])).toEqual([["hulk", null]]);
    expect(owed.paints).toEqual([{ cell: at(5, 0), tile: "loose-debris" }]);
  });

  test("a plain object named Hauler Wreck keeps the plain-object rule: destroyed, nothing is owed", () => {
    // The board draws it as a hauler wreck by name (`drawnAssetId`); the rules read `assetId` only.
    const hulk = destroyed({ ...crate(at(5, 0)), id: "wreck-1", name: "Hauler Wreck", base: { ...crate(at(5, 0)).base, objectProfile: { cover: "hard", blocksMovement: false, moveCost: 2 } } });
    expect(resolveAssetRemains({ ...board(), combatants: { "wreck-1": hulk }, order: ["wreck-1"] })).toEqual({ unplaceSteps: [], paints: [] });
  });
});

// ── clearance ────────────────────────────────────────────────────────────────────────────────

describe("zone clearance over assets", () => {
  const zone: SitrepZone = { id: "grove", kind: "clear", rects: [{ x: 4, y: 0, w: 3, h: 3 }] };

  test("a live scale tree obstructs its nine cells", () => {
    const s = withAsset(board(), { assetId: "scale-tree", anchor: at(5, 1) });
    expect(zoneClearance(s, zone)).toMatchObject({ total: 9, obstructed: 9 });
  });

  test("a felled scale tree's deadfall still obstructs its cells", () => {
    const deadfall: TerrainMap = Object.fromEntries(TREE_CELLS.map((k) => [k, { tile: "deadfall" }]));
    expect(zoneClearance(board(deadfall), zone)).toMatchObject({ total: 9, obstructed: 9 });
  });

  test("a tree the rig flattens leaves its cells clear", () => {
    const s = withRig(withAsset(board(), { assetId: "scale-tree", anchor: at(5, 1) }));
    expect(zoneClearance(driven(s, at(8, 0)), zone)).toMatchObject({ total: 9, obstructed: 0, clear: 9 });
  });

  test("a felled horsetail stand's cells read the terrain under it", () => {
    const reedsZone: SitrepZone = { id: "reeds", kind: "clear", rects: [{ x: 5, y: 0, w: 2, h: 2 }] };
    // Mud under one of its four cells, outside the rig's band so the sweep leaves it.
    const s = withAsset(board({ "6,1": { tile: "mud" } }), { assetId: "horsetail-stand", anchor: at(5, 0), id: "reeds" });
    expect(zoneClearance(s, reedsZone)).toMatchObject({ total: 4, obstructed: 4 });
    const felled = { ...s, combatants: { reeds: { ...s.combatants.reeds!, pos: null, statuses: [{ name: "Destroyed", expiry: { kind: "scene" as const } }] } } };
    expect(zoneClearance(felled, reedsZone)).toMatchObject({ total: 4, obstructed: 1, clear: 3 });
  });
});
