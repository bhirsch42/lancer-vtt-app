/**
 * Entry test — `ms_accelerate` (Long Rim, Sunzi LL1), Quick Tech: "Choose and mark two free spaces
 * within your line of sight that share a surface and are within Range 5 of each other. Characters
 * that start their turn in one of these spaces or enter one for the first time in a round are pushed
 * as far as possible in a straight line towards the other space. If they collide with an
 * obstruction, they stop moving. They may avoid being pushed with a successful Hull save. ... This
 * effect lasts for the rest of the scene, or until you take this Quick Tech option again."
 *
 * Sun (the caster, save target 10) marks A (3,3) and B (7,3) through `refereeIntent`. Ronin
 * (hostile, Speed 8) walks through the real `refereeMove`, and starts turns through the real
 * `activate_unit` chain (`refereeCommand`).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, customTerrainCell, squareCell, type Cell, type EncounterState } from "@lancer-vtt/domain";
import {
  diceInputSource,
  directedDeployRequirement,
  areaCleanupSteps,
  refereeCommand,
  refereeIntent,
  refereeMove,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  type GenericResolutionIntent,
  type LoadedOverlay,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_accelerate";
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
const SYSTEM = [{ id: ENTITY_ID, instanceId: "system:0", name: "Accelerate" }];
const A = squareCell(3, 3);
const B = squareCell(7, 3);

/** Sun at (0,0) with the system, Ronin (hostile, Speed 8) at (3,6), Ward (Sun's ally) at (0,6). */
function field(opts: { system?: boolean } = {}): EncounterState {
  return arena(
    combatant("Sun", { speed: 8, ...(opts.system === false ? {} : { equippedSystems: SYSTEM }), pos: squareCell(0, 0) }),
    combatant("Ronin", { allegiance: "npc", kind: "mech", speed: 8, pos: squareCell(3, 6) }),
    combatant("Ward", { pos: squareCell(0, 6) }),
  );
}

const ctx = { actorId: "gm", overlay: OVERLAY };
const command = (state: EncounterState, cmd: Parameters<typeof refereeCommand>[1], dice: number[] = []): EncounterState => {
  const plan = refereeCommand(state, cmd, { ...ctx, dice: scriptedDiceSource(dice) });
  if (plan.rejection) throw new Error(plan.rejection.message);
  return plan.finalState;
};

/** Sun takes the Quick Tech, marking `sites` (on her own turn, already open). */
function cast(state: EncounterState, sites: Cell[] = [A, B]) {
  const intent: RequestActivate = { type: "request_activate", actor: "Sun", action: ENTITY_ID, sites };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
}

function marked(state = command(field(), { type: "activate_unit", actorId: "gm", combatantId: "Sun" }), sites?: Cell[]): EncounterState {
  const plan = cast(state, sites);
  if (plan.rejection) throw new Error(plan.rejection.message);
  return plan.finalState;
}

/** Sun ends her turn and `id` starts its own, any turn-start save drawing `dice`. */
const turnOf = (state: EncounterState, id: string, dice: number[] = []) =>
  command(command(state, { type: "end_turn", actorId: "gm", combatantId: "Sun" }), { type: "activate_unit", actorId: "gm", combatantId: id }, dice);

/** `id` walks `path` (its own move), any Hull save drawing `dice`. */
function walk(state: EncounterState, mover: { id: string; path: Cell[]; dice?: number[] }): EncounterState {
  const { id, path, dice = [] } = mover;
  const plan = refereeMove(state, { type: "request_move", combatantId: id, to: path[path.length - 1]!, path }, { actorId: "authority", dice: scriptedDiceSource(dice), overlay: OVERLAY, checkpointConsumers: [] });
  if (plan.rejection) throw new Error(plan.rejection.message);
  if (plan.needsDecision) throw new Error(`halted on ${plan.needsDecision.promptId}`);
  return plan.finalState;
}

const areas = (state: EncounterState) => Object.values(state.areaEffects ?? {});
const posOf = (state: EncounterState, id: string) => state.combatants[id]!.pos;
const wall = (state: EncounterState, cell: Cell) => unwrap(applyEncounter(state, { type: "set_terrain", actorId: "gm", cell, terrain: customTerrainCell({ blocksMovement: true }) })).state;
const INTO_A = [squareCell(3, 6), squareCell(3, 5), squareCell(3, 4), A];

describe("ms_accelerate — the marks", () => {
  test("the Quick Tech marks the two picked spaces, each paired with the other, sourced by Sun, for the scene", () => {
    expect(areas(marked())).toEqual([
      expect.objectContaining({ origin: A, pair: B, size: 0, grants: "none", source: "Sun", entry: ENTITY_ID, expiry: { kind: "scene" } }),
      expect.objectContaining({ origin: B, pair: A, size: 0, grants: "none", source: "Sun", entry: ENTITY_ID, expiry: { kind: "scene" } }),
    ]);
  });

  test("the browser and the room read a two-cell pick, in line of sight and within 5 of each other", () => {
    expect(directedDeployRequirement({ ownerId: "Sun", id: ENTITY_ID, overlay: OVERLAY })).toEqual({ count: 2, size: 1, placement: { mutualWithin: 5 } });
  });

  test("spaces 6 apart, an occupied space, or one out of line of sight mark nothing", () => {
    const open = command(field(), { type: "activate_unit", actorId: "gm", combatantId: "Sun" });
    expect(areas(marked(open, [A, squareCell(9, 3)]))).toEqual([]);
    expect(areas(marked(open, [A, squareCell(3, 6)]))).toEqual([]);
    // A sight-blocking wall across Sun's sightline to (6,0).
    const blind = unwrap(applyEncounter(open, { type: "set_terrain", actorId: "gm", cell: squareCell(3, 0), terrain: customTerrainCell({ blocksMovement: true, blocksSight: true }) })).state;
    expect(areas(marked(blind, [squareCell(6, 0), squareCell(6, 3)]))).toEqual([]);
  });

  test("retaking the Quick Tech replaces the pair", () => {
    const again = marked(marked(), [squareCell(5, 5), squareCell(5, 8)]);
    expect(areas(again).map((a) => a.origin)).toEqual([squareCell(5, 5), squareCell(5, 8)]);
  });

  test("the scene's end clears both", () => {
    expect(areaCleanupSteps(marked(), { kind: "scene_end" })).toEqual([expect.objectContaining({ op: "area_remove" }), expect.objectContaining({ op: "area_remove" })]);
  });
});

describe("ms_accelerate — the push", () => {
  /** Ronin's turn, with the marks standing and Ronin set down at `ronin` by the GM (not a move). */
  function roninTurn(ronin?: Cell, dice: number[] = []): EncounterState {
    const state = marked();
    const placed = ronin === undefined ? state : unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "Ronin", to: ronin })).state;
    return turnOf(placed, "Ronin", dice);
  }

  test("a move into A fails the Hull save (5 vs 10) and slides Ronin to B, where the push's arrival triggers nothing", () => {
    // One die only: a second save would throw.
    expect(posOf(walk(roninTurn(), { id: "Ronin", path: INTO_A, dice: [5] }), "Ronin")).toEqual(B);
  });

  test("a passed Hull save (15) leaves Ronin on A", () => {
    expect(posOf(walk(roninTurn(), { id: "Ronin", path: INTO_A, dice: [15] }), "Ronin")).toEqual(A);
  });

  test("a second entry the same round triggers nothing", () => {
    const slid = walk(roninTurn(), { id: "Ronin", path: INTO_A, dice: [5] });
    // Off B and back on, no die scripted.
    const back = walk(walk(slid, { id: "Ronin", path: [B, squareCell(7, 4)] }), { id: "Ronin", path: [squareCell(7, 4), B] });
    expect(posOf(back, "Ronin")).toEqual(B);
  });

  test("an obstruction stops the push", () => {
    expect(posOf(walk(wall(roninTurn(), squareCell(6, 3)), { id: "Ronin", path: INTO_A, dice: [5] }), "Ronin")).toEqual(squareCell(5, 3));
  });

  test("a character starting its turn on B fails its save and is pushed to A", () => {
    expect(posOf(roninTurn(B, [5]), "Ronin")).toEqual(A);
  });

  test("a character starting its turn off the marks makes no save", () => {
    expect(posOf(roninTurn(undefined, []), "Ronin")).toEqual(squareCell(3, 6));
  });

  test("the caster is a character too: Sun walking onto A is pushed to B", () => {
    const state = marked();
    expect(posOf(walk(state, { id: "Sun", path: [squareCell(0, 0), squareCell(1, 1), squareCell(2, 2), A], dice: [5] }), "Sun")).toEqual(B);
  });
});

describe("ms_accelerate — the wrong carrier", () => {
  test("a mech without the system can't take the Quick Tech", () => {
    const state = command(field({ system: false }), { type: "activate_unit", actorId: "gm", combatantId: "Sun" });
    expect(cast(state).rejection?.message).toContain(ENTITY_ID);
    expect(areas(cast(state).finalState)).toEqual([]);
  });
});

describe("ms_accelerate — a grenade thrown onto a mark is pushed toward the other (ll1-readiness 2.8)", () => {
  /** A test grenade: 5 energy to every character within Blast 1 of the thrown site. */
  const GRENADE = { id: "test_grenade", effects: [{ kind: "action" as const, activation: "quick" as const, effect: [{ op: "for_each" as const, as: "target" as const, in: { origin: "site" as const, shape: "disk" as const, size: 1, select: "character" as const }, effect: [{ op: "extra_damage" as const, target: "target" as const, amount: 5, dtype: "energy" as const }] }] }] };
  const throwAt = (state: EncounterState, site: Cell) =>
    resolveActivate({ state, intent: { type: "request_activate", actor: "Sun", action: "test_grenade", site }, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: { ...OVERLAY, test_grenade: GRENADE } } });
  /** `marked()` plus a character beside each end and, optionally, a crate in the lane at (5,3). */
  function lane(opts: { crate?: boolean; marks?: boolean } = {}): EncounterState {
    let s = opts.marks === false ? command(field(), { type: "activate_unit", actorId: "gm", combatantId: "Sun" }) : marked();
    const add = (c: ReturnType<typeof combatant>) => (s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state);
    add(combatant("Near", { allegiance: "npc", pos: squareCell(2, 3) }));
    add(combatant("Far", { allegiance: "npc", pos: squareCell(8, 3) }));
    add(combatant("Mid", { allegiance: "npc", pos: squareCell(5, 4) }));
    if (opts.crate) add(combatant("Crate", { allegiance: "npc", kind: "object", pos: squareCell(5, 3) }));
    return s;
  }
  const damaged = (r: ReturnType<typeof throwAt>) => (r.kind === "resolved" ? r.steps.flatMap((st) => (st.op === "hp_delta" ? [st.target] : [])).sort() : []);

  test("a clear lane: the grenade thrown at A lands on B and hits the character beside B, not the one beside A", () => {
    const r = throwAt(lane(), A);
    expect(damaged(r)).toEqual(["Far"]);
    expect(r.kind === "resolved" && r.warnings.some((w) => w.includes("Accelerate mark"))).toBe(true);
  });

  test("a crate in the lane stops it early: it detonates at (4,3) and hits the character beside that space", () => {
    expect(damaged(throwAt(lane({ crate: true }), A))).toEqual(["Mid"]);
  });

  test("control: with no marks the grenade detonates where it was thrown", () => {
    expect(damaged(throwAt(lane({ marks: false }), A))).toEqual(["Near"]);
  });
});
