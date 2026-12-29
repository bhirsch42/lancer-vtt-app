/**
 * Entry test — `ms_sentinel_drone` (Gorgon LL1): "The sentinel drone can be deployed to any free
 * space within Sensors and line of sight, where it establishes a burst 2 security perimeter. Hostile
 * characters within the affected area take 3 kinetic damage from the drone's automatic fire before
 * making any attack. The sentinel drone can be redeployed to a new location or recalled as a quick
 * action." `deployables[0]`: Drone, Size 0.5, 5 HP, 10 Evasion, 10 E-Defense.
 *
 * **Scope** (`ll1-drones` 5.2): the deploy row off a hand-built `equippedSystems` carrier, and the
 * perimeter's fire through real attacks (`refereeIntent`): the worked example (a Barrage takes 3
 * before each of its two attacks, and neither is made if the first 3 destroys the attacker), and the
 * wrong carriers. The real `spawnMech` mint lives in
 * `packages/rules/src/encounter/sentinelDroneRealSpawn.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, freshActivation, hasStatus, squareCell, type Cell, type Combatant, type EncounterCommand, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, refereeIntent, resolveActivate, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestActivate, type RequestAttack, type RequestBarrage } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_sentinel_drone";
const ACTION_ID = `${ENTITY_ID}:0`;
const DRONE = "A:sentinel_drone:0";
const entry = loadEntry(ENTITY_ID);
const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: entry };
const rifle = (id: string): WeaponProfile => ({ id, name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 20 }] });

function carrier(systems = [{ id: ENTITY_ID, instanceId: "system:0", name: "Sentinel Drone" }]): Combatant {
  const c = combatant("A", { equippedSystems: systems, weapons: [rifle("w_a")], pos: squareCell(2, 2) });
  return { ...c, base: { ...c.base, sensors: 5 } };
}

function fire(state: EncounterState, args: { sites?: Cell[]; choices?: Record<string, string> }) {
  const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, ...args };
  const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected a resolution, got ${r.kind}`);
  return { ...r, state: unwrap(applyEncounter(state, r.command)).state };
}

/** A deploys the sentinel at (2,7): its Burst 2 covers x 0..4 on row 7. W, A's ally, stands far down the row. */
function perimeter(...others: Combatant[]): EncounterState {
  return fire(arena(carrier(), combatant("W", { pos: squareCell(14, 7) }), ...others), { sites: [squareCell(2, 7)] }).state;
}

const goblin = (pos: Cell, over: { hp?: number; lastStructure?: true } = {}): Combatant => {
  const g = combatant("G", { allegiance: "npc", weapons: [rifle("w_g1"), rifle("w_g2")], attackBonus: 0, pos, ...(over.hp !== undefined ? { hp: over.hp } : {}) });
  return over.lastStructure ? { ...g, base: { ...g.base, maxStructure: 1 }, current: { ...g.current, structure: 1 } } : g;
};

function attack(state: EncounterState, intent: RequestAttack | RequestBarrage, dice: number[]) {
  return refereeIntent(state, intent, { actorId: "gm", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: [] });
}
const shot = (attacker: string, target: string, weapon: string): RequestAttack => ({ type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon, accuracy: 0 });
/** A Barrage shot by G at W, W declining to Brace. The opener commits both rifles (no mounts, so each weapon is its own mount key). */
const barrageShot = (weapon: string, opener = false): RequestBarrage => ({ type: "request_barrage", attacker: "G", target: { kind: "unit", id: "W" }, weapon, accuracy: 0, choices: { "brace:W": "decline" }, ...(opener ? { mounts: ["w_g1", "w_g2"] } : {}) });
/** G's turn: the NPC side's activation, G activated. */
const goblinsTurn = (state: EncounterState) =>
  unwrap(applyEncounter(unwrap(applyEncounter(state, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state, { type: "activate_unit", actorId: "gm", combatantId: "G" })).state;
const hp = (state: EncounterState, id: string) => state.combatants[id]!.current.hp;
const flat = (c: EncounterCommand): EncounterCommand[] => (c.type === "batch" ? c.commands.flatMap(flat) : [c]);
const attacked = (plan: ReturnType<typeof attack>) => plan.entries.flatMap((e) => flat(e.command)).some((c) => c.type === "apply_resolved" && c.steps.some((s) => s.op === "to_hit"));

describe("ms_sentinel_drone — the deploy row (ll1-drones 5.2)", () => {
  test("reachability: the carrier holds the system in equippedSystems", () => {
    expect(verifyEntryCarrier({ state: arena(carrier()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("deploy within Sensors: the RAW drone, on the deployer's side, carrying the Burst 2 perimeter", () => {
    const drone = perimeter().combatants[DRONE]!;
    expect(drone).toMatchObject({ kind: "drone", pos: squareCell(2, 7), current: { hp: 5 }, auraProfile: { radius: 2 } });
    expect(drone.base).toMatchObject({ size: 0.5, maxHp: 5, evasion: 10, edef: 10, allegiance: "pc" });
  });

  test("Redeploy moves the drone; Recall removes it; a cell outside Sensors is refused", () => {
    const moved = fire(perimeter(), { choices: { [ENTITY_ID]: "redeploy", "redeploy_object:sentinel_drone": "6,4" } }).state;
    expect(moved.combatants[DRONE]?.pos).toEqual(squareCell(6, 4));
    expect(fire(moved, { choices: { [ENTITY_ID]: "recall" } }).state.combatants[DRONE]).toBeUndefined();
    expect(fire(arena(carrier()), { sites: [squareCell(2, 8)] }).state.combatants[DRONE]).toBeUndefined();
  });

  test("wrong carrier: a mech without the system is refused by the carrier check", () => {
    expect(verifyEntryCarrier({ state: arena(carrier([])), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });
});

describe("ms_sentinel_drone — 3 kinetic before each attack (ll1-drones 5.2)", () => {
  test("the worked example: a Goblin in the perimeter Barrages W and takes 3 before each of the two attacks", () => {
    const first = attack(goblinsTurn(perimeter(goblin(squareCell(3, 7)))), barrageShot("w_g1", true), [15, 4]);
    expect(first.rejection).toBeUndefined();
    expect(hp(first.finalState, "G")).toBe(17);
    expect(attacked(first)).toBe(true);
    const second = attack(first.finalState, barrageShot("w_g2"), [15, 4]);
    expect(second.rejection).toBeUndefined();
    expect(hp(second.finalState, "G")).toBe(14);
    expect(hp(second.finalState, "W")).toBe(12);
  });

  test("if the first 3 destroys the Goblin, the attack is not made", () => {
    const plan = attack(goblinsTurn(perimeter(goblin(squareCell(3, 7), { hp: 3, lastStructure: true }))), barrageShot("w_g1", true), [15, 4]);
    expect(plan.rejection).toBeUndefined();
    expect(hasStatus(plan.finalState.combatants.G!.statuses, "Destroyed")).toBe(true);
    expect(attacked(plan)).toBe(false);
    expect(hp(plan.finalState, "W")).toBe(20);
  });

  test("wrong carrier: an allied attacker in the perimeter, and a hostile outside it, take nothing", () => {
    const ally = combatant("B", { weapons: [rifle("w_b")], pos: squareCell(1, 7) });
    const s = perimeter(ally, goblin(squareCell(8, 7)));
    expect(hp(attack(s, shot("B", "G", "w_b"), [15, 4]).finalState, "B")).toBe(20);
    expect(hp(attack(s, shot("G", "W", "w_g1"), [15, 4]).finalState, "G")).toBe(20);
  });

  test("wrong carrier: a recalled or destroyed drone fires nothing", () => {
    const s = perimeter(goblin(squareCell(3, 7)));
    const recalled = fire(s, { choices: { [ENTITY_ID]: "recall" } }).state;
    expect(hp(attack(recalled, shot("G", "W", "w_g1"), [15, 4]).finalState, "G")).toBe(20);
    const drone = s.combatants[DRONE]!;
    const destroyed = { ...s, combatants: { ...s.combatants, [DRONE]: { ...drone, statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" as const } }] } } };
    expect(hp(attack(destroyed, shot("G", "W", "w_g1"), [15, 4]).finalState, "G")).toBe(20);
  });
});
