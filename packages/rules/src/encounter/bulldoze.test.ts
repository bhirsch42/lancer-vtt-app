/**
 * **The bulldoze sweep** — driven END-TO-END through the real `refereeMove` entry point (the
 * `request_move` PLAY path the CLI's `lvtt encounter move` uses), not against `bulldozeSweep` in
 * isolation. That matters: the sweep only ever fires as the fourth link on `moveFollowups`' chain,
 * behind the real `move_token` reducer's own footprint/budget/endpoint validation, so a test that
 * called the derivation directly could pass while the wiring was dead. `plan.finalState` is the
 * state the room would broadcast.
 *
 * Each `describe` below maps to one of the three developer rulings this encodes (see
 * `bulldoze.ts`'s header), plus the two negative cases that make the positives mean something:
 * an identical move by a mover WITHOUT the status must leave every layer untouched.
 */
import { describe, expect, test } from "bun:test";
import {
  TERRAFORMING_STATUS,
  applyEncounter,
  edgeMapKey,
  emptyEncounter,
  squareCell,
  worldFor,
  type Cell,
  type Combatant,
  type EncounterCommand,
  type EncounterState,
  type ForcedMoveStep,
  type ResolvedStep,
  type SitrepZone,
  customTerrainCell,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { refereeMove } from "./referee/refereeMove";
import { bulldozeSweep } from "./bulldoze";
import { zoneClearance } from "./sitrep/clearance";
import { SEED_OVERLAY, type LoadedOverlay } from "./effects";
import { scriptedDiceSource } from "../dice";
import type { RefereeMoveCtx } from "./referee/refereeMove";
import { bulldozeInto } from "./referee/moveFollowups";
import { createScratchExecutor } from "./referee/scratchExecutor";
import { isResolutionBroadcastRider } from "./referee/refereeIntent";

const at = (x: number, y: number): Cell => squareCell(x, y);

/**
 * A mech-shaped combatant. `size` is what makes the rig a rig — a Size-4 body sweeps a 4x4 band,
 * which is the whole point of ruling 1 (the cleared area is the SWEPT PATH, footprint-wide).
 */
function mech(id: string, opts: { pos?: Cell; size?: number; speed?: number; hp?: number; statuses?: Combatant["statuses"]; allegiance?: "pc" | "npc" } = {}): Combatant {
  const { pos, size = 1, speed = 4, hp = 20, statuses = [], allegiance = "npc" } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    ...(pos !== undefined ? { pos } : {}),
    base: { maxHp: hp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed, size, attackBonus: 0, allegiance },
    current: { hp, heat: 0 },
    statuses,
  };
}

/** A destructible object — `destroyOutright` at 0 HP, which is what ruling 2's "no separate despawn path" leans on. */
function destructible(id: string, pos: Cell, hp = 5): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    pos,
    base: {
      maxHp: hp,
      armor: 0,
      evasion: 5,
      edef: 0,
      speed: 0,
      size: 1,
      destructionOutcome: "destroyOutright",
      allegiance: "npc",
      objectProfile: { blocksMovement: true },
    },
    current: { hp },
    statuses: [],
  };
}

/** Add every combatant, paint `terrain`/`edges`, then activate `moverId` so a PLAY move is legal. */
function encounterWith(args: { combatants: Combatant[]; moverId: string; terrain?: EncounterState["terrain"]; edges?: EncounterState["edges"] }): EncounterState {
  const { combatants, moverId, terrain, edges } = args;
  let s = emptyEncounter("enc", "Site", "2d-square");
  s = { ...s, mapRadius: 20, ...(terrain !== undefined ? { terrain } : {}), ...(edges !== undefined ? { edges } : {}) };
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: moverId })).state;
}

/**
 * The 2d6 run-over roll, scripted to 4+5 = 9 pre-mitigation. Fixed so every HP assertion below is
 * an exact equality rather than a "went down a bit" — a range assertion would still pass if the
 * sweep dealt someone else's damage.
 */
const RUN_OVER_ROLL = [4, 5];
const RUN_OVER_DAMAGE = 9;

function ctx(dice: number[] = RUN_OVER_ROLL): RefereeMoveCtx {
  return { dice: scriptedDiceSource(dice), overlay: SEED_OVERLAY, checkpointConsumers: [], actorId: "gm" };
}

/** Drive a `request_move` through the real referee and hand back the state the room would broadcast. */
function move(state: EncounterState, combatantId: string, to: Cell): EncounterState {
  const plan = refereeMove(state, { type: "request_move", combatantId, to }, ctx());
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
}

/**
 * A rig: Size 4, Speed 12, carrying the status. Anchored at `pos`, its footprint covers
 * `pos..pos+3` in both axes.
 *
 * **The fixture geometry every test below leans on**, stated once: the rig starts anchored at
 * (0,0) — footprint x∈[0,3], y∈[0,3] — and drives to (6,0), ending on x∈[6,9], y∈[0,3]. So the
 * SWEPT BAND is x∈[0,9], y∈[0,3], and the strip x∈[0,5] is *swept but outside where the rig
 * ended*. That strip is where the pass-through victims and obstacles go. A victim under the
 * destination footprint is the ruling-4 case (the rig parks on it) and has its own describe
 * below. Anything at x≥10 is outside the band and serves as a control.
 */
function rig(pos: Cell): Combatant {
  return mech("rig", {
    pos,
    size: 4,
    speed: 12,
    hp: 60,
    allegiance: "pc",
    statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }],
  });
}

// ── ruling 3: cell terrain flags AND edge terrain are erased under the swept band ─────────────

describe("ruling 3 — the swept band's map layers are ERASED, not damaged", () => {
  test("every cell the Size-4 footprint swept loses its terrain; a cell outside the band keeps its own", () => {
    const terrain = {
      "1,1": customTerrainCell({ moveCost: 2 }),
      "4,2": customTerrainCell({ blocksMovement: true }),
      "5,0": customTerrainCell({ moveCost: 3 }),
      "12,0": customTerrainCell({ moveCost: 2 }),
    };
    const state = encounterWith({ combatants: [rig(at(0, 0))], moverId: "rig", terrain });
    const after = move(state, "rig", at(6, 0));

    expect(after.terrain["1,1"]).toBeUndefined();
    expect(after.terrain["4,2"]).toBeUndefined();
    expect(after.terrain["5,0"]).toBeUndefined();
    // The control: a cell beyond the band's leading edge is NOT flattened. Without this the whole
    // assertion set would pass just as well against a sweep that cleared the entire map.
    expect(after.terrain["12,0"]).toEqual(customTerrainCell({ moveCost: 2 }));
  });

  test("catalogue tile cells (the v20 shape, decisions/0185) in the band are erased to open ground; one outside keeps its tile", () => {
    // Landing-zone's own tiles after the v20 conversion: soft cover, hard cover, difficult, and a
    // blocking trunk the rig drives through.
    const terrain = {
      "1,1": { tile: "dead-growth" },
      "2,3": { tile: "trees" },
      "4,2": { tile: "giant-trunk" },
      "5,0": { tile: "mud" },
      "12,0": { tile: "deadfall" },
    } as const;
    const zone: SitrepZone = { id: "lz", kind: "clear", rects: [{ x: 0, y: 0, w: 10, h: 4 }] };
    const state = encounterWith({ combatants: [rig(at(0, 0))], moverId: "rig", terrain });
    expect(zoneClearance(state, zone).obstructed).toBe(4);

    const after = move(state, "rig", at(6, 0));
    for (const key of ["1,1", "2,3", "4,2", "5,0"]) expect(after.terrain[key]).toBeUndefined();
    expect(after.terrain["12,0"]).toEqual({ tile: "deadfall" });
    expect(zoneClearance(after, zone)).toMatchObject({ total: 40, clear: 40, obstructed: 0 });
  });

  test("an edge wall INCIDENT to the swept band is erased — including one the rig had to drive through", () => {
    const world = worldFor(emptyEncounter("e", "e", "2d-square"));
    // A wall on the (2,1)↔(3,1) boundary sits squarely across the rig's lane; a second on
    // (14,8)↔(15,8) sits nowhere near it and is the control.
    const inLane = edgeMapKey(world, at(2, 1), at(3, 1));
    const faraway = edgeMapKey(world, at(14, 8), at(15, 8));
    const state = encounterWith({
      combatants: [rig(at(0, 0))],
      moverId: "rig",
      edges: { [inLane]: { blocksMovement: true, blocksSight: true }, [faraway]: { blocksMovement: true } },
    });

    const after = move(state, "rig", at(6, 0));
    expect(after.edges[inLane]).toBeUndefined();
    // The control — an edge nowhere near the band survives, so "erased" is about the sweep, not
    // about `apply_terrain_map` having simply blanked the whole edge map.
    expect(after.edges[faraway]).toEqual({ blocksMovement: true });
  });

  test("a Terraforming rig CROSSES a wall that would stop anyone else — otherwise ruling 3 could never reach it", () => {
    const world = worldFor(emptyEncounter("e", "e", "2d-square"));
    // A full-height wall on the x=3|4 boundary, run long (y∈[-8,11]) so a Size-4 body genuinely
    // cannot detour around either end. A wall only as tall as the rig's leading face would let the
    // control below slip past by shifting a row first, and the test would then prove nothing.
    const wallRows = Array.from({ length: 20 }, (_, i) => i - 8);
    const edges = Object.fromEntries(
      wallRows.map((y) => [edgeMapKey(world, at(3, y), at(4, y)), { blocksMovement: true, blocksFlight: true }]),
    );
    const rigged = encounterWith({ combatants: [rig(at(0, 0))], moverId: "rig", edges });
    expect(move(rigged, "rig", at(6, 0)).combatants["rig"]!.pos).toEqual(at(6, 0));

    // The discriminating control: the SAME move, same wall, by a mover without the status is
    // rejected outright. This is what proves the crossing is the Terraforming exemption and not the
    // wall having been mis-authored onto edges the move never touches.
    const plainRig = { ...rig(at(0, 0)), statuses: [] };
    const plain = encounterWith({ combatants: [plainRig], moverId: "rig", edges });
    const plan = refereeMove(plain, { type: "request_move", combatantId: "rig", to: at(6, 0) }, ctx());
    expect(plan.rejection?.category).toBe("illegal");
    expect(plan.finalState.combatants["rig"]!.pos).toEqual(at(0, 0));
  });

  test("a Terraforming rig drives THROUGH solid terrain and flattens it; the same move without the status is rejected", () => {
    // A solid column at x=4, run long for the same reason as the wall above — two isolated solid
    // cells would simply be walked around by the control mover.
    const terrain = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`4,${i - 8}`, customTerrainCell({ blocksMovement: true })]),
    );
    const rigged = encounterWith({ combatants: [rig(at(0, 0))], moverId: "rig", terrain });
    const after = move(rigged, "rig", at(6, 0));
    expect(after.combatants["rig"]!.pos).toEqual(at(6, 0));
    expect(after.terrain["4,1"]).toBeUndefined();
    expect(after.terrain["4,2"]).toBeUndefined();

    const plainRig = { ...rig(at(0, 0)), statuses: [] };
    const plain = encounterWith({ combatants: [plainRig], moverId: "rig", terrain });
    const plan = refereeMove(plain, { type: "request_move", combatantId: "rig", to: at(6, 0) }, ctx());
    expect(plan.rejection?.category).toBe("illegal");
  });
});

// ── ruling 2: 2d6 kinetic + knockback 2, uniformly, to anything spawned in the band ───────────

describe("ruling 2 — the run-over, applied uniformly to characters AND objects", () => {
  test("a hostile unit in the lane takes exactly 2d6 kinetic and is knocked back 2", () => {
    // The victim sits at (4,1) — inside the swept band (x∈[0,5]) but not under the rig's final
    // footprint, so it is a pass-through victim (ruling 4 does not apply to it).
    const victim = mech("victim", { pos: at(4, 1), hp: 20 });
    const state = encounterWith({ combatants: [rig(at(0, 0)), victim], moverId: "rig" });
    const after = move(state, "rig", at(6, 0));

    expect(after.combatants["victim"]!.current.hp).toBe(20 - RUN_OVER_DAMAGE);
    // Knockback 2, directly away from the rig's committed anchor — the position must have changed,
    // and by the pushed distance, not merely "moved somehow".
    const moved = after.combatants["victim"]!.pos!;
    expect(moved).not.toEqual(at(4, 1));
    expect(worldFor(after).distance(at(4, 1), moved)).toBe(2);
  });

  test("armor mitigates the run-over — it is ordinary kinetic damage, not a flat wound", () => {
    const armored = mech("victim", { pos: at(4, 1), hp: 20 });
    const withArmor: Combatant = { ...armored, base: { ...armored.base, armor: 3 } };
    const state = encounterWith({ combatants: [rig(at(0, 0)), withArmor], moverId: "rig" });
    const after = move(state, "rig", at(6, 0));
    expect(after.combatants["victim"]!.current.hp).toBe(20 - (RUN_OVER_DAMAGE - 3));
  });

  test("a destructible object in the lane is DESTROYED by the same damage — no separate despawn path", () => {
    // 5 HP against a 9-damage run-over: the object dies to the damage through the ordinary
    // `destroyOutright` cascade arm, which is precisely what ruling 2 asked for.
    const state = encounterWith({ combatants: [rig(at(0, 0)), destructible("crate", at(4, 2), 5)], moverId: "rig" });
    const after = move(state, "rig", at(6, 0));
    const crate = after.combatants["crate"]!;
    expect(crate.current.hp).toBe(0);
    expect(crate.statuses.some((s) => s.name === "Destroyed")).toBe(true);
  });

  test("a unit and an object in the same lane are both run over by ONE shared 2d6 roll", () => {
    // The dice source scripts exactly two dice. If the sweep rolled per-target it would draw four
    // and this test would throw on an exhausted scripted source — so the assertion is structural,
    // not just an equality on two HP numbers.
    const state = encounterWith({
      combatants: [rig(at(0, 0)), mech("victim", { pos: at(4, 1), hp: 20 }), destructible("crate", at(5, 3), 30)],
      moverId: "rig",
    });
    const after = move(state, "rig", at(6, 0));
    expect(after.combatants["victim"]!.current.hp).toBe(20 - RUN_OVER_DAMAGE);
    expect(after.combatants["crate"]!.current.hp).toBe(30 - RUN_OVER_DAMAGE);
  });

  test("a bystander OUTSIDE the swept band is untouched", () => {
    const bystander = mech("bystander", { pos: at(14, 8), hp: 20 });
    const state = encounterWith({ combatants: [rig(at(0, 0)), bystander], moverId: "rig" });
    const after = move(state, "rig", at(6, 0));
    expect(after.combatants["bystander"]!.current.hp).toBe(20);
    expect(after.combatants["bystander"]!.pos).toEqual(at(14, 8));
  });
});

// ── ruling 1: the cleared area is the SWEPT PATH, not the destination footprint ───────────────

describe("ruling 1 — the band is the swept path, not the destination footprint", () => {
  test("terrain behind the rig's final footprint — swept en route, outside where it ended — is still cleared", () => {
    // (0,0) is under the rig's STARTING footprint and nowhere near its final one (x∈[6,9]).
    // A destination-footprint reading would leave it standing.
    const terrain = { "0,0": customTerrainCell({ moveCost: 2 }), "1,3": customTerrainCell({ moveCost: 2 }) };
    const state = encounterWith({ combatants: [rig(at(0, 0))], moverId: "rig", terrain });
    const after = move(state, "rig", at(6, 0));
    expect(after.terrain["0,0"]).toBeUndefined();
    expect(after.terrain["1,3"]).toBeUndefined();
  });

  test("a unit standing where the rig STARTED — swept, but far from the destination — is run over", () => {
    const trailing = mech("trailing", { pos: at(0, 3), hp: 20 });
    const state = encounterWith({ combatants: [rig(at(0, 0)), trailing], moverId: "rig" });
    const after = move(state, "rig", at(6, 0));
    expect(after.combatants["trailing"]!.current.hp).toBe(20 - RUN_OVER_DAMAGE);
  });
});

// ── the negative that makes every positive above mean something ────────────────────────────────

describe("a mover WITHOUT the status changes nothing — the sweep is opt-in, per-combatant", () => {
  test("the identical move by a plain Size-4 mech leaves terrain, edges, HP and positions untouched", () => {
    const world = worldFor(emptyEncounter("e", "e", "2d-square"));
    const wall = edgeMapKey(world, at(0, 1), at(0, 2));
    const terrain = { "1,1": customTerrainCell({ moveCost: 2 }) };
    const edges = { [wall]: { blocksSight: true } };
    // A `noStop` occupant would block a plain mover's PASS-THROUGH, so the bystander sits clear of
    // the lane — the point of this test is the sweep's absence, not the movement rules.
    const plainRig = { ...rig(at(0, 0)), statuses: [] };
    const state = encounterWith({ combatants: [plainRig, mech("bystander", { pos: at(14, 8), hp: 20 })], moverId: "rig", terrain, edges });
    const after = move(state, "rig", at(6, 0));

    expect(after.combatants["rig"]!.pos).toEqual(at(6, 0));
    expect(after.terrain).toEqual(terrain);
    expect(after.edges).toEqual(edges);
    expect(after.combatants["bystander"]!.current.hp).toBe(20);
  });

  test("a Terraforming rig whose move is a NO-OP (same cell) sweeps nothing — no path, no band", () => {
    const terrain = { "1,1": customTerrainCell({ moveCost: 2 }) };
    const state = encounterWith({ combatants: [rig(at(0, 0))], moverId: "rig", terrain });
    const after = move(state, "rig", at(0, 0));
    expect(after.terrain).toEqual(terrain);
  });

  test("a Terraforming rig being PLACED (no prior pos) sweeps nothing — a placement is not a move", () => {
    const unplaced = { ...rig(at(0, 0)) };
    delete (unplaced as { pos?: Cell }).pos;
    const terrain = { "1,1": customTerrainCell({ moveCost: 2 }) };
    const state = encounterWith({ combatants: [unplaced], moverId: "rig", terrain });
    const after = move(state, "rig", at(0, 0));
    expect(after.combatants["rig"]!.pos).toEqual(at(0, 0));
    expect(after.terrain).toEqual(terrain);
  });
});

// ── plan shape: the sweep is ONE atomic entry ─────────────────────────────────────────────────

/**
 * **This is a PLAN-SHAPE assertion, not an undo-count assertion — read the distinction.** What is
 * provable at this layer is that the terrain replace and the run-over land in one atomic `batch`,
 * so they can never come apart. The number of *undos* the table pays is a ROOM-level fact this
 * file cannot see: `encounterRoom.ts`'s `commitCompositeUndo` collapses the whole plan — the rig's
 * `move_token` included — into a SINGLE composite undo. So the honest statement is "two plan
 * entries, one undo," and the live proof of the undo half is `cli/proofs/terraformer.test.ts`, which
 * drives a real server.
 */
describe("plan shape — the sweep's consequences are one atomic batch", () => {
  test("the sweep's terrain clear, run-over damage, knockback and destruction land in a SINGLE plan entry", () => {
    const terrain = { "1,1": customTerrainCell({ moveCost: 2 }) };
    const state = encounterWith({
      combatants: [rig(at(0, 0)), mech("victim", { pos: at(4, 1), hp: 20 }), destructible("crate", at(5, 3), 5)],
      moverId: "rig",
      terrain,
    });
    const plan = refereeMove(state, { type: "request_move", combatantId: "rig", to: at(6, 0) }, ctx());
    expect(plan.rejection).toBeUndefined();

    // Exactly one entry carries the whole sweep, and it is a `batch` — which is what makes the
    // terrain replace and the run-over atomic with each other. (The rig's own `move_token` is a
    // separate, earlier entry by design: see `bulldozeInto`'s doc for why the move is deliberately
    // NOT folded in, and for why that still costs the table only one undo.)
    const sweepEntries = plan.entries.filter(
      (e) => e.command.type === "batch" && e.command.commands.some((c) => c.type === "apply_terrain_map"),
    );
    expect(sweepEntries).toHaveLength(1);
    const batch = sweepEntries[0]!.command as Extract<typeof sweepEntries[0]["command"], { type: "batch" }>;
    expect(batch.commands.map((c) => c.type)).toEqual(["apply_terrain_map", "apply_resolved"]);
    expect(plan.entries.filter((e) => e.command.type === "move_token")).toHaveLength(1);
  });
});

// ── Heavy Frame (npc-features-fielded-roster 17.3): a larger victim immune to smaller characters' pushes ──

describe("Heavy Frame — a Size-3 victim with the Goliath's trait takes a Size-2 rig's run-over but is not knocked back", () => {
  const HEAVY_FRAME: LoadedOverlay = {
    ...SEED_OVERLAY,
    npcf_heavy_frame_goliath: { id: "npcf_heavy_frame_goliath", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "forced_move", from: "smaller_character" }] } }] },
  };
  // A Size-2 rig anchored at (0,0) drives to (6,0): the band is x∈[0,7], y∈[0,1]. The Size-3 victim
  // anchored at (4,2) covers x∈[3,5], y∈[1,3], so its top row sits in the band.
  const smallRig = () => ({ ...rig(at(0, 0)), base: { ...rig(at(0, 0)).base, size: 2 } });
  // Allied to the rig, so the rig may pass through it (a larger HOSTILE would block the smaller rig's
  // path); the run-over hits allies too, by ruling 2.
  const bigVictim = () => {
    const v = mech("victim", { pos: at(4, 2), hp: 20, size: 3, allegiance: "pc" });
    return { ...v, base: { ...v.base, npcFeatureEffectIds: ["npcf_heavy_frame_goliath"] } };
  };
  const drive = (overlay: LoadedOverlay) => {
    const state = encounterWith({ combatants: [smallRig(), bigVictim()], moverId: "rig" });
    const plan = refereeMove(state, { type: "request_move", combatantId: "rig", to: at(6, 0) }, { ...ctx(), overlay });
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };

  test("with the trait: damaged, not moved", () => {
    const after = drive(HEAVY_FRAME);
    expect(after.combatants["victim"]!.current.hp).toBe(20 - RUN_OVER_DAMAGE);
    expect(after.combatants["victim"]!.pos).toEqual(at(4, 2));
  });

  test("control: without the trait the same sweep knocks it back", () => {
    const after = drive(SEED_OVERLAY);
    expect(after.combatants["victim"]!.current.hp).toBe(20 - RUN_OVER_DAMAGE);
    expect(after.combatants["victim"]!.pos).not.toEqual(at(4, 2));
  });

  test("with the trait and the rig parked on it: no knockback record, but it is still moved clear (ruling 4)", () => {
    // The victim at (7,1) covers x∈[6,8], y∈[0,2]; the rig ends on x∈[6,7], y∈[0,1].
    const v = mech("victim", { pos: at(7, 1), hp: 20, size: 3, allegiance: "pc" });
    const victim = { ...v, base: { ...v.base, npcFeatureEffectIds: ["npcf_heavy_frame_goliath"] } };
    const state = encounterWith({ combatants: [smallRig(), victim], moverId: "rig" });
    const plan = refereeMove(state, { type: "request_move", combatantId: "rig", to: at(6, 0) }, { ...ctx(), overlay: HEAVY_FRAME });
    expect(plan.rejection).toBeUndefined();
    const after = plan.finalState;
    expect(after.combatants["victim"]!.current.hp).toBe(20 - RUN_OVER_DAMAGE);
    // One record: the move clear. A knockback would add a distance-2 record before it.
    const moves = forcedMovesOf(sweepSteps(plan.entries), "victim");
    expect(moves).toHaveLength(1);
    expect(moves[0]!.from).toEqual(at(7, 1));
    const world = worldFor(after);
    const rigKeys = new Set(world.footprint(after.combatants["rig"]!.pos!, 2).cells().map((c) => world.key(c)));
    expect(world.footprint(after.combatants["victim"]!.pos!, 3).cells().some((c) => rigKeys.has(world.key(c)))).toBe(false);
  });
});

// ── ruling 4: nobody is left under the rig ────────────────────────────────────────────────────

/** Every step the plan's bulldoze `apply_resolved` carries. */
function sweepSteps(entries: readonly { command: EncounterCommand }[]): ResolvedStep[] {
  return entries
    .flatMap((e) => (e.command.type === "batch" ? e.command.commands : [e.command]))
    .flatMap((c) => (c.type === "apply_resolved" ? c.steps : []));
}
const forcedMovesOf = (steps: readonly ResolvedStep[], id: string) =>
  steps.filter((s): s is ForcedMoveStep => s.op === "forced_move" && s.target === id);

/** Whether `id`'s footprint shares a cell with the rig's in `state`. */
function overlapsRig(state: EncounterState, id: string): boolean {
  const world = worldFor(state);
  const rigKeys = new Set(world.footprint(state.combatants["rig"]!.pos!, 4).cells().map((c) => world.key(c)));
  const c = state.combatants[id]!;
  return world.footprint(c.pos!, c.base.size).cells().some((cell) => rigKeys.has(world.key(cell)));
}

/**
 * The rig parks on an occupant (rig-stop-in-occupied, developer ruling 2026-09-24). Same fixture:
 * the rig drives (0,0) → (6,0) and ends on x∈[6,9], y∈[0,3]. An occupant at (7,1) is under that
 * footprint; the knockback 2 away from the rig's anchor (6,0) runs diagonally to (8,2), (9,3),
 * still under the rig, so it makes no progress and the occupant has to be moved clear.
 */
describe("ruling 4 — an occupant under the rig's final footprint is moved to the nearest free space", () => {
  const occupants: [string, () => Combatant][] = [
    ["an ally", () => mech("occ", { pos: at(7, 1), hp: 20, allegiance: "pc" })],
    ["a hostile", () => mech("occ", { pos: at(7, 1), hp: 20 })],
    ["an object", () => destructible("occ", at(7, 1), 20)],
  ];
  for (const [label, make] of occupants) {
    test(`${label} is run over, then ends clear of the rig at the tie-broken nearest cell`, () => {
      const state = encounterWith({ combatants: [rig(at(0, 0)), make()], moverId: "rig" });
      const plan = refereeMove(state, { type: "request_move", combatantId: "rig", to: at(6, 0) }, ctx());
      expect(plan.rejection).toBeUndefined();
      const after = plan.finalState;
      expect(after.combatants["rig"]!.pos).toEqual(at(6, 0));
      expect(after.combatants["occ"]!.current.hp).toBe(20 - RUN_OVER_DAMAGE);
      expect(overlapsRig(after, "occ")).toBe(false);
      // Nearest from (7,1) is distance 2: (5,0)..(5,3), all adjacent to the rig. The next tie-break
      // is distance from the rig's anchor (6,0), which picks (5,3).
      expect(after.combatants["occ"]!.pos).toEqual(at(5, 3));
      // Two records: the honest zero-progress knockback, then the move clear.
      const moves = forcedMovesOf(sweepSteps(plan.entries), "occ");
      expect(moves.map((m) => [m.from, m.to, m.distance])).toEqual([
        [at(7, 1), at(7, 1), 2],
        [at(7, 1), at(5, 3), 2],
      ]);
    });
  }

  test("a pass-through victim is unchanged: one knockback-2 record and no extra move", () => {
    const state = encounterWith({
      combatants: [rig(at(0, 0)), mech("victim", { pos: at(4, 1), hp: 20 }), mech("occ", { pos: at(7, 1), hp: 20 })],
      moverId: "rig",
    });
    const plan = refereeMove(state, { type: "request_move", combatantId: "rig", to: at(6, 0) }, ctx());
    const moves = forcedMovesOf(sweepSteps(plan.entries), "victim");
    expect(moves).toHaveLength(1);
    expect(moves[0]!.distance).toBe(2);
    expect(plan.finalState.combatants["victim"]!.pos).toEqual(moves[0]!.to);
    expect(worldFor(state).distance(at(4, 1), moves[0]!.to!)).toBe(2);
  });

  test("the pick is deterministic: the same move twice lands the occupant on the same cell", () => {
    const run = () => {
      const state = encounterWith({ combatants: [rig(at(0, 0)), mech("occ", { pos: at(8, 1), hp: 20 })], moverId: "rig" });
      return refereeMove(state, { type: "request_move", combatantId: "rig", to: at(6, 0) }, ctx()).finalState.combatants["occ"]!.pos;
    };
    // From (8,1) the distance-2 ring outside the rig is all rig-adjacent and 4 from the anchor, so
    // the final tie-break (lowest `world.key`, "10,0") decides.
    expect(run()).toEqual(at(10, 0));
    expect(run()).toEqual(run());
  });

  test("two occupants whose nearest free cell is the same never land together", () => {
    // Alone, each of (8,1) and (8,2) would pick (10,0). The one processed second (id order) must
    // see the first's landing and take the next cell, (10,1).
    const state = encounterWith({
      combatants: [rig(at(0, 0)), mech("a", { pos: at(8, 1), hp: 20 }), mech("b", { pos: at(8, 2), hp: 20 })],
      moverId: "rig",
    });
    const after = move(state, "rig", at(6, 0));
    expect(after.combatants["a"]!.pos).toEqual(at(10, 0));
    expect(after.combatants["b"]!.pos).toEqual(at(10, 1));
    expect(overlapsRig(after, "a")).toBe(false);
    expect(overlapsRig(after, "b")).toBe(false);
  });

  test("one undo of the whole plan restores the rig, the occupant's position and its HP", () => {
    // `commitCompositeUndo` is the room collecting every plan entry's inverse and applying them in
    // reverse as one unit. Replaying the plan through the reducer and walking its inverses back is
    // the same composition, minus the socket.
    const state = encounterWith({ combatants: [rig(at(0, 0)), mech("occ", { pos: at(7, 1), hp: 20 })], moverId: "rig" });
    const plan = refereeMove(state, { type: "request_move", combatantId: "rig", to: at(6, 0) }, ctx());
    let s = state;
    const inverses: EncounterCommand[] = [];
    for (const entry of plan.entries) {
      const r = unwrap(applyEncounter(s, entry.command));
      inverses.push(r.inverse);
      s = r.state;
    }
    expect(s.combatants["occ"]!.pos).toEqual(at(5, 3));
    const undone = unwrap(applyEncounter(s, { type: "batch", commands: inverses.reverse() })).state;
    expect(undone.combatants["rig"]!.pos).toEqual(at(0, 0));
    expect(undone.combatants["occ"]!.pos).toEqual(at(7, 1));
    expect(undone.combatants["occ"]!.current.hp).toBe(20);
  });

  test("with no free space anywhere the occupant stays put, a warning is recorded, and the move stands", () => {
    // Direct call on a hand-built post-move state: a 5x4 map, the rig already at (1,0) (x∈[1,4]),
    // and the only other column held by blocking objects that the map edge pins in place. A legal
    // straight move always vacates as much room as it enters, so this needs a packed map.
    let s = emptyEncounter("enc", "Site", "2d-square");
    s = { ...s, gridWidth: 5, gridHeight: 4 };
    const walls = [0, 1, 2, 3].map((y) => destructible(`wall${y}`, at(0, y), 30));
    for (const c of [rig(at(1, 0)), mech("occ", { pos: at(2, 1), hp: 20 }), ...walls]) {
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    }
    const sweep = bulldozeSweep({ state: s, moverId: "rig", path: [at(0, 0), at(1, 0)], dice: scriptedDiceSource(RUN_OVER_ROLL) })!;
    expect(sweep.warnings.some((w) => w.includes("no free space to move occ"))).toBe(true);
    // Run over (the knockback record is there) but no second move.
    const moves = forcedMovesOf(sweep.steps, "occ");
    expect(moves).toHaveLength(1);
    expect(moves[0]!.to).toEqual(at(2, 1));
  });
});

// ── ruling 3's "visible warning": the sweep's warnings ride its plan entry to the table ──────────

/** The sweep's plan entry (the `batch` holding its `apply_resolved`) and its warnings, if it carries a resolution rider. */
function sweepRiderWarnings(entries: readonly { command: EncounterCommand; broadcastRider?: unknown }[]): string[] | undefined {
  const entry = entries.find((e) => e.command.type === "batch" && e.command.commands.some((c) => c.type === "apply_resolved" && c.kind === "bulldoze_sweep"));
  expect(entry).toBeDefined();
  const rider = entry!.broadcastRider;
  if (rider === undefined) return undefined;
  expect(isResolutionBroadcastRider(rider)).toBe(true);
  if (!isResolutionBroadcastRider(rider)) return undefined;
  expect(rider.resolution.kind).toBe("bulldoze_sweep");
  expect(rider.resolution.steps.some((s) => s.op === "forced_move")).toBe(true);
  return rider.resolution.warnings;
}

describe("the sweep's warnings reach the table on its plan entry's resolution rider", () => {
  test("an occupant on the rig's destination anchor: the no-op knockback warning is on the sweep entry (via refereeMove)", () => {
    // Knockback runs away from the rig's anchor; standing ON it gives no direction, so the push has
    // no map answer. The occupant is still moved clear afterwards.
    const state = encounterWith({ combatants: [rig(at(0, 0)), mech("occ", { pos: at(6, 0), hp: 20 })], moverId: "rig" });
    const plan = refereeMove(state, { type: "request_move", combatantId: "rig", to: at(6, 0) }, ctx());
    expect(plan.rejection).toBeUndefined();
    expect(overlapsRig(plan.finalState, "occ")).toBe(false);
    expect(sweepRiderWarnings(plan.entries)).toEqual(["bulldoze: could not place occ's 2-space knockback (no map answer — recorded as a no-op)"]);
  });

  test("with no free space anywhere, the no-free-space warning is on the sweep entry (bulldozeInto on a packed map)", () => {
    // The same packed 5x4 map as the ruling-4 no-free-space test above, driven through the move
    // followup that builds the plan entry rather than the bare sweep.
    let s = emptyEncounter("enc", "Site", "2d-square");
    s = { ...s, gridWidth: 5, gridHeight: 4 };
    const walls = [0, 1, 2, 3].map((y) => destructible(`wall${y}`, at(0, y), 30));
    for (const c of [rig(at(1, 0)), mech("occ", { pos: at(2, 1), hp: 20 }), ...walls]) {
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    }
    const exec = createScratchExecutor(s);
    bulldozeInto(exec, { actorId: "gm", dice: scriptedDiceSource(RUN_OVER_ROLL), overlay: SEED_OVERLAY }, { moved: "rig", path: [at(0, 0), at(1, 0)] });
    const warnings = sweepRiderWarnings(exec.finish().entries);
    expect(warnings).toContain("bulldoze: no free space to move occ clear of the rig's footprint — left in place");
  });

  test("an ordinary sweep with no warnings carries no rider, so the table sees exactly what it did before", () => {
    const state = encounterWith({ combatants: [rig(at(0, 0)), mech("victim", { pos: at(4, 1), hp: 20 }), mech("occ", { pos: at(7, 1), hp: 20 })], moverId: "rig" });
    const plan = refereeMove(state, { type: "request_move", combatantId: "rig", to: at(6, 0) }, ctx());
    expect(plan.rejection).toBeUndefined();
    expect(sweepRiderWarnings(plan.entries)).toBeUndefined();
  });
});
