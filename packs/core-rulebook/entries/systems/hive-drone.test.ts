/**
 * Entry test — `ms_hive_drone` (Balor LL1): "This hive drone can be deployed to a free space within
 * Sensors and line of sight … The drone can be deployed to a different space or recalled as a quick
 * action." `deployables[0]`: Drone, Size 0.5, 5 HP, 10 Evasion, 10 E-Defense.
 *
 * **Scope.** The clause content off a hand-built `equippedSystems` carrier (checked by
 * `verifyEntryCarrier`): the deploy within Sensors and line of sight, the refused out-of-Sensors and
 * out-of-sight cells, Redeploy and Recall, and the wrong carrier. The real `spawnMech` mint, the
 * destroyed-drone system loss and Drone Commander 1's +5 HP live in
 * `packages/rules/src/encounter/hiveDroneRealSpawn.test.ts`, since this pack can't load the
 * compendium. The swarm's soft cover (3.3) is proven here through real ranged attacks, and its
 * 1 AP tick (4.3) through real turns and moves (`refereeCommand`, `refereeMove`).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Cell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import {
  diceInputSource,
  refereeCommand,
  refereeMove,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  verifyEntryCarrier,
  type OverlayEntry,
} from "@lancer-vtt/rules";
import { unwrap, type RequestActivate, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_hive_drone";
const ACTION_ID = `${ENTITY_ID}:0`;
const DRONE = "A:hive_drone:0";
const entry = loadEntry(ENTITY_ID);
const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: entry };

function carrier(systems = [{ id: ENTITY_ID, instanceId: "system:0", name: "Hive Drone" }]): Combatant {
  const c = combatant("A", { equippedSystems: systems, pos: squareCell(2, 2) });
  return { ...c, base: { ...c.base, sensors: 5 } };
}

/** A sight-blocking wall one column east of the carrier, rows 1..3. */
const wall = (): Combatant[] =>
  [1, 2, 3].map((y) => {
    const w = combatant(`wall${y}`, { kind: "object", allegiance: "npc", pos: squareCell(3, y) });
    return { ...w, base: { ...w.base, objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" as const } } };
  });

function fire(state: EncounterState, args: { sites?: Cell[]; choices?: Record<string, string>; actor?: string }) {
  const { actor = "A", ...rest } = args;
  const intent: RequestActivate = { type: "request_activate", actor, action: ACTION_ID, ...rest };
  const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected a resolution, got ${r.kind}`);
  return { ...r, state: unwrap(applyEncounter(state, r.command)).state };
}

describe("ms_hive_drone — the deploy / recall / redeploy row (ll1-drones 2.3)", () => {
  test("reachability: the carrier holds the system in equippedSystems", () => {
    expect(verifyEntryCarrier({ state: arena(carrier()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("deploy within Sensors and line of sight: the RAW drone, on the deployer's side", () => {
    const { state } = fire(arena(carrier()), { sites: [squareCell(2, 7)] });
    expect(state.combatants[DRONE]).toMatchObject({ kind: "drone", pos: squareCell(2, 7), current: { hp: 5 } });
    expect(state.combatants[DRONE]!.base).toMatchObject({ size: 0.5, maxHp: 5, evasion: 10, edef: 10, armor: 0, allegiance: "pc" });
  });

  test("a cell outside Sensors and a cell behind a wall are both refused", () => {
    for (const site of [squareCell(2, 8), squareCell(5, 2)]) {
      const r = fire(arena(carrier(), ...wall()), { sites: [site] });
      expect(r.state.combatants[DRONE]).toBeUndefined();
      expect(r.warnings.join("\n")).toContain("within Sensors and line of sight");
    }
  });

  test("deployed, Redeploy moves the drone to the picked space; Recall removes it", () => {
    const out = fire(arena(carrier()), { sites: [squareCell(2, 7)] }).state;
    const moved = fire(out, { choices: { [ENTITY_ID]: "redeploy", "redeploy_object:hive_drone": "6,4" } }).state;
    expect(moved.combatants[DRONE]?.pos).toEqual(squareCell(6, 4));
    expect(fire(moved, { choices: { [ENTITY_ID]: "recall" } }).state.combatants[DRONE]).toBeUndefined();
  });

  test("Redeploy asks for a board cell when none is recorded", () => {
    const out = fire(arena(carrier()), { sites: [squareCell(2, 7)] }).state;
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, choices: { [ENTITY_ID]: "redeploy" } };
    const r = resolveActivate({ state: out, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay, interactive: true } });
    expect(r.kind).toBe("needs_decision");
    if (r.kind === "needs_decision") expect(r.answerKind).toBe("cell");
  });

  test("wrong carrier: a mech without the system is refused by the carrier check", () => {
    expect(verifyEntryCarrier({ state: arena(carrier([])), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });
});

describe("ms_hive_drone — the swarm's allied soft cover (ll1-drones 3.3)", () => {
  const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 20 }] };

  /** A deploys the hive at (2,7): its Burst 2 covers x 0..4 on row 7. E, a hostile rifle, sits far down the row. */
  function swarm(...others: Combatant[]): EncounterState {
    const c = carrier();
    const a = { ...c, base: { ...c.base, weapons: [RIFLE] } };
    const e = combatant("E", { allegiance: "npc", weapons: [RIFLE], pos: squareCell(14, 7) });
    return fire(arena(a, e, ...others), { sites: [squareCell(2, 7)] }).state;
  }

  function coverOn(state: EncounterState, attacker: string, target: string) {
    const intent: RequestAttack = { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: "w_rifle", accuracy: 0 };
    return toHitStepOf(resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([12, 5, 4])), actorId: "authority", effects: { overlay } }))).cover;
  }

  test("the deployed drone carries the Burst 2 aura", () => {
    expect(swarm().combatants[DRONE]?.auraProfile).toEqual({ radius: 2, facets: ["ally_soft_cover"] });
  });

  test("an ally half inside the field has soft cover against a ranged attack, and so does the hive drone", () => {
    const state = swarm(combatant("B", { size: 2, pos: squareCell(4, 7) }));
    expect(coverOn(state, "E", "B")).toBe("soft");
    expect(coverOn(state, "E", DRONE)).toBe("soft");
  });

  test("wrong carrier: an ally outside the field, a hostile inside it, and any ally once the drone is destroyed or recalled get none", () => {
    const state = swarm(combatant("B", { size: 2, pos: squareCell(4, 7) }), combatant("O", { pos: squareCell(6, 7) }), combatant("H", { allegiance: "npc", pos: squareCell(3, 7) }));
    expect(coverOn(state, "E", "O")).toBeUndefined();
    expect(coverOn(state, "A", "H")).toBeUndefined();
    const drone = state.combatants[DRONE]!;
    const destroyed = { ...state, combatants: { ...state.combatants, [DRONE]: { ...drone, statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" as const } }] } } };
    expect(coverOn(destroyed, "E", "B")).toBeUndefined();
    const recalled = fire(state, { choices: { [ENTITY_ID]: "recall" } }).state;
    expect(coverOn(recalled, "E", "B")).toBeUndefined();
  });
});

describe("ms_hive_drone — the swarm's 1 AP tick at turn start and first entry (ll1-drones 4.3)", () => {
  const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay };
  const run = (state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState => {
    const plan = refereeCommand(state, command, ctx);
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };
  const turn = (state: EncounterState, id: string) => run(state, { type: "activate_unit", actorId: "gm", combatantId: id });
  const endTurn = (state: EncounterState, id: string) => run(state, { type: "end_turn", actorId: "gm", combatantId: id });
  const walk = (state: EncounterState, id: string, route: { to: Cell; path?: Cell[] }): EncounterState => {
    const { to, path } = route;
    const plan = refereeMove(state, { type: "request_move", combatantId: id, to, ...(path ? { path } : {}) }, { ...ctx, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };
  const hp = (state: EncounterState, id: string) => state.combatants[id]!.current.hp;
  const row = (y: number, from: number, to: number): Cell[] => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => squareCell(from + (to > from ? i : -i), y));

  /** A deploys the hive at (2,7), a Burst 2 over x 0..4 on row 7, then spends its turn. The Goblin (armor 1) stands at `goblinAt`. */
  function goblinsTurn(goblinAt: Cell, ...others: Combatant[]): EncounterState {
    const g = combatant("G", { allegiance: "npc", armor: 1, speed: 20, pos: goblinAt });
    const deployed = fire(arena(carrier(), g, ...others), { sites: [squareCell(2, 7)] }).state;
    return turn(endTurn(turn(deployed, "A"), "A"), "G");
  }

  test("the worked example: 1 AP at turn start, 1 on the first re-entry this round, 0 on the second", () => {
    let s = goblinsTurn(squareCell(3, 7));
    expect(hp(s, "G")).toBe(19);
    s = walk(s, "G", { to: squareCell(8, 7) });
    expect(hp(s, "G")).toBe(19);
    s = walk(s, "G", { to: squareCell(4, 7) });
    expect(hp(s, "G")).toBe(18);
    s = walk(walk(s, "G", { to: squareCell(8, 7) }), "G", { to: squareCell(4, 7) });
    expect(hp(s, "G")).toBe(18);
  });

  test("crossing the swarm and ending past it is an entry", () => {
    let s = goblinsTurn(squareCell(8, 6));
    expect(hp(s, "G")).toBe(20);
    s = walk(s, "G", { to: squareCell(8, 8), path: [squareCell(8, 6), squareCell(7, 6), ...row(7, 6, 4), ...row(8, 4, 8)] });
    expect(hp(s, "G")).toBe(19);
  });

  test("wrong carrier: an ally entering and an ally starting its turn in the swarm take nothing", () => {
    const b = combatant("B", { speed: 20, pos: squareCell(3, 7) });
    let s = fire(arena(carrier(), b), { sites: [squareCell(2, 7)] }).state;
    s = turn(endTurn(turn(s, "A"), "A"), "B");
    expect(hp(s, "B")).toBe(20);
    s = walk(walk(s, "B", { to: squareCell(9, 7) }), "B", { to: squareCell(3, 7) });
    expect(hp(s, "B")).toBe(20);
  });

  test("wrong carrier: a destroyed drone deals nothing", () => {
    const g = combatant("G", { allegiance: "npc", armor: 1, pos: squareCell(3, 7) });
    const deployed = fire(arena(carrier(), g), { sites: [squareCell(2, 7)] }).state;
    const drone = deployed.combatants[DRONE]!;
    const destroyed = { ...deployed, combatants: { ...deployed.combatants, [DRONE]: { ...drone, statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" as const } }] } } };
    expect(hp(turn(endTurn(turn(destroyed, "A"), "A"), "G"), "G")).toBe(20);
  });

  test("wrong carrier: a second owner's hive over the same Goblin does not stack", () => {
    const c = { ...carrier(), id: "C", pos: squareCell(2, 12) };
    const twoHives = (s: EncounterState) => fire(s, { sites: [squareCell(3, 8)], actor: "C" }).state;
    const g = combatant("G", { allegiance: "npc", armor: 1, pos: squareCell(3, 7) });
    let s = twoHives(fire(arena(carrier(), c, g), { sites: [squareCell(2, 7)] }).state);
    expect(Object.values(s.combatants).filter((x) => x.auraProfile !== undefined)).toHaveLength(2);
    s = turn(endTurn(turn(s, "A"), "A"), "G");
    expect(hp(s, "G")).toBe(19);
  });
});
