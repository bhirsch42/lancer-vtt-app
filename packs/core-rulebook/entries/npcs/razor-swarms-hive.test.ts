/**
 * Entry test — `npcf_razor_swarms_hive` (Hive, base System, Drone, Recharge 4+, Quick Action), Core
 * p.301: "[rules text omitted]
 *
 *
 *
 * ."
 *
 * The carrier is a REAL Hive spawned off the purchased v3 fixture (the fielded `hangar-bay` SPINDLE
 * is a tier-1 Hive). Razor Swarms is a base System, so it rides `base.equippedSystems`, and the spawn
 * freezes its deploy affordance `npcf_razor_swarms_hive:0` with Recharge 4. The deploy goes through
 * `resolveActivate`; the swarm's soft cover through a real ranged attack; its Burn through real
 * turns (`refereeCommand`) and a real move (`refereeMove`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, findAffordance, squareCell, type Cell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import {
  diceInputSource,
  enumerateActions,
  refereeCommand,
  refereeMove,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type NpcTier,
  type OverlayEntry,
} from "@lancer-vtt/rules";
import { unwrap, type RequestActivate, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_razor_swarms_hive";
const ACTION_ID = `${ENTITY_ID}:0`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const ADVISORY = "RAZOR SWARMS: a swarm lasts the scene; when the Hive is destroyed, remove its swarms by hand.";
const SWARM = "hive:razor_swarm:0:0";

const entry = loadEntry(ENTITY_ID);
const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: entry };

const v3 = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const hiveClass = (v3.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_hive")!;

function spawnHive(tier: NpcTier = 1, pos: Cell = squareCell(2, 2)): Combatant {
  const r = spawnNpc({ combatantId: "hive", npcClass: hiveClass, tier, compendium: new Compendium([v3]) });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos };
}

function deploy(state: EncounterState, site: Cell): { state: EncounterState; warnings: readonly string[] } {
  const intent: RequestActivate = { type: "request_activate", actor: "hive", action: ACTION_ID, sites: [site] };
  const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }));
  return { state: unwrap(applyEncounter(state, r.command)).state, warnings: r.warnings };
}

/** Clears the affordance's discharge, as a Recharge roll of 4+ would. */
function recharged(state: EncounterState): EncounterState {
  const hive = state.combatants["hive"]!;
  return { ...state, combatants: { ...state.combatants, hive: { ...hive, current: { ...hive.current, affordanceState: {} } } } };
}

describe("npcf_razor_swarms_hive — deploy", () => {
  test("reachability: a real Hive carries Razor Swarms in equippedSystems, and the spawn freezes its deploy affordance with Recharge 4", () => {
    const hive = spawnHive();
    expect(hive.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(hive.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(verifyEntryCarrier({ state: arena(hive), combatantId: "hive", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
    expect(findAffordance(hive.base.affordances, ACTION_ID)?.recharge).toBe(4);
  });

  test("a deploy places a Size-½ drone on the Hive's side at the picked space, with a Blast 1 allied-soft-cover aura, discharges Razor Swarms, and names the unautomated clause", () => {
    const { state, warnings } = deploy(arena(spawnHive()), squareCell(2, 6));
    const swarm = state.combatants[SWARM]!;
    expect(swarm).toMatchObject({ kind: "drone", pos: squareCell(2, 6), auraProfile: { radius: 1, facets: ["ally_soft_cover"] } });
    expect(swarm.base).toMatchObject({ size: 0.5, maxHp: 5, evasion: 10, allegiance: "npc" });
    expect(state.combatants["hive"]!.current.affordanceState).toEqual({ [ACTION_ID]: { discharged: true } });
    expect(warnings).toContain(ADVISORY);
  });

  test("any number of swarms: a second deploy after a recharge adds a second swarm and leaves the first", () => {
    const first = deploy(arena(spawnHive()), squareCell(2, 6)).state;
    const second = deploy(recharged(first), squareCell(6, 2)).state;
    expect(second.combatants[SWARM]?.pos).toEqual(squareCell(2, 6));
    expect(second.combatants["hive:razor_swarm:1:0"]?.pos).toEqual(squareCell(6, 2));
  });

  test("the Hive's action row names the swarm, costs a Quick action, and resolves through the entry", () => {
    const rows = enumerateActions({ combatant: spawnHive(), compendium: new Compendium([v3]), overlay });
    expect(rows.find((r) => r.id === ACTION_ID)).toMatchObject({ name: "Razor Swarm", sourceName: "Razor Swarms", cost: "Quick", resolvable: true, targeting: "sites" });
  });

  test("control: without the entry the deploy row has no body, so activating is refused", () => {
    const intent: RequestActivate = { type: "request_activate", actor: "hive", action: ACTION_ID, sites: [squareCell(2, 6)] };
    expect(() => resolveActivate({ state: arena(spawnHive()), intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } })).toThrow(/has no overlay action/);
  });
});

describe("npcf_razor_swarms_hive — the swarm's allied soft cover", () => {
  const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 20 }] };

  function coverOn(state: EncounterState, attacker: string, target: string) {
    const intent: RequestAttack = { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: "w_rifle", accuracy: 0 };
    return toHitStepOf(resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([12, 5, 4])), actorId: "authority", effects: { overlay } }))).cover;
  }

  test("an allied NPC inside the Blast 1 has soft cover against a PC's rifle; a PC inside it and an ally outside it have none", () => {
    const ally = combatant("ally", { allegiance: "npc", weapons: [RIFLE], pos: squareCell(3, 6) });
    const far = combatant("far", { allegiance: "npc", pos: squareCell(5, 6) });
    const pc = combatant("pc", { weapons: [RIFLE], pos: squareCell(14, 6) });
    const inside = combatant("in", { pos: squareCell(1, 6) });
    const state = deploy(arena(spawnHive(), ally, far, pc, inside), squareCell(2, 6)).state;
    expect(coverOn(state, "pc", "ally")).toBe("soft");
    expect(coverOn(state, "pc", "far")).toBeUndefined();
    expect(coverOn(state, "ally", "in")).toBeUndefined();
  });
});

describe("npcf_razor_swarms_hive — {2/4/6} Burn to hostiles at turn start and on first entry", () => {
  const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay };
  const run = (state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState => {
    const plan = refereeCommand(state, command, ctx);
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };
  const turn = (state: EncounterState, id: string) => run(state, { type: "activate_unit", actorId: "gm", combatantId: id });
  const endTurn = (state: EncounterState, id: string) => run(state, { type: "end_turn", actorId: "gm", combatantId: id });
  const walk = (state: EncounterState, id: string, to: Cell): EncounterState => {
    const plan = refereeMove(state, { type: "request_move", combatantId: id, to }, { ...ctx, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };
  const burn = (state: EncounterState, id: string) => state.combatants[id]!.current.burn ?? 0;

  for (const [tier, amount] of [[1, 2], [2, 4], [3, 6]] as const) {
    test(`tier ${tier}: a PC starting its turn in the swarm takes ${amount} Burn`, () => {
      const pc = combatant("pc", { pos: squareCell(3, 6) });
      let s = deploy(arena(spawnHive(tier), pc), squareCell(2, 6)).state;
      s = turn(s, "pc");
      expect(burn(s, "pc")).toBe(amount);
    });
  }

  test("entering the swarm burns once a round: in, out, in again is one Burn", () => {
    const pc = combatant("pc", { speed: 20, pos: squareCell(8, 6) });
    let s = deploy(arena(spawnHive(), pc), squareCell(2, 6)).state;
    s = turn(s, "pc");
    expect(burn(s, "pc")).toBe(0);
    s = walk(s, "pc", squareCell(3, 6));
    expect(burn(s, "pc")).toBe(2);
    s = walk(walk(s, "pc", squareCell(8, 6)), "pc", squareCell(3, 6));
    expect(burn(s, "pc")).toBe(2);
  });

  test("control: an allied NPC starting its turn in the swarm takes no Burn", () => {
    const ally = combatant("ally", { allegiance: "npc", pos: squareCell(3, 6) });
    const pc = combatant("pc", { pos: squareCell(12, 12) });
    let s = deploy(arena(spawnHive(), ally, pc), squareCell(2, 6)).state;
    s = turn(endTurn(turn(s, "pc"), "pc"), "ally");
    expect(burn(s, "ally")).toBe(0);
  });
});
