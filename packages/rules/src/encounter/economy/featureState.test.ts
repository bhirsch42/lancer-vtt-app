/**
 * `featureState` (`npc-command-menu` 1.2) on real units spawned off the purchased v3 NPC fixture.
 * The recharge states are driven by real activations (`resolveActivate`'s `discharge_set`) and the
 * real start-of-turn roll (`resolveRecharge`), so each assertion reads a ledger the engine wrote.
 * The Limited and round-rate arms use hand-built records (`grantedAffordance`) so each fact is read
 * alone and then together. Real NPC features driven through the room live in
 * `backend/src/npcLimitedCap.integration.test.ts` (Limited) and
 * `backend/src/npcFrequencyCap.integration.test.ts` (Strafe's 1/round, and Drop Bomb's 1/round plus Limited 3).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, destroyedItemResourceKey, emptyEncounter, grantedAffordance, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { diceInputSource, loadOverlay, parseOverlayEntry, resolveActivate, resolveRecharge, scriptedDiceSource, SEED_OVERLAY, spawnNpc, type LoadedOverlay, type NpcClassBlock } from "../../index";
import { featureState } from "./featureState";

const REPO = join(import.meta.dir, "..", "..", "..", "..", "..");
const pack = loadPackFromZip(new Uint8Array(readFileSync(join(REPO, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))));
const compendium = new Compendium([pack]);

const CHARGE = "npcf_charge_cataphract:0";
const IMPALE = "npcf_impale_cataphract:0";
const MICRO_MISSILES = "npcf_micro_missile_barrage_assault:0";

function spawn(classId: string, optionalFeatureIds: string[] = []): Combatant {
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === classId);
  if (!npcClass) throw new Error(`${classId} not in the v3 fixture`);
  const r = spawnNpc({ combatantId: "u", npcClass, tier: 1, compendium, optionalFeatureIds, templateIds: ["npct_elite"] });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: squareCell(0, 0) };
}

function arena(c: Combatant): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: c })).state;
}

/** The shipped Charge entry, plus a bodiless Full action for Impale (only its discharge is under test). */
const overlay: LoadedOverlay = {
  ...SEED_OVERLAY,
  ...loadOverlay([
    parseOverlayEntry(JSON.parse(readFileSync(join(REPO, "packs", "core-rulebook", "sidecar", "overlay", "npcf_charge_cataphract.json"), "utf8"))),
    parseOverlayEntry({ id: "npcf_impale_cataphract", effects: [{ kind: "action", activation: "full", effect: [] }] }),
  ].map((g) => {
    if (!g.success) throw new Error(String(g.error));
    return g.data;
  })),
};

function activate(state: EncounterState, action: string): EncounterState {
  const intent: RequestActivate = { type: "request_activate", actor: "u", action, toward: squareCell(9, 0) };
  const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return unwrap(applyEncounter(state, r.command)).state;
}

function state(s: EncounterState, key: string) {
  return featureState({ combatant: s.combatants["u"]!, state: s, key });
}

describe("featureState — Recharge", () => {
  test("an Elite Cataphract's Charge (5+) and Impale (6+) read charged at spawn", () => {
    const s = arena(spawn("npcc_cataphract", ["npcf_charge_cataphract"]));
    expect(state(s, CHARGE)).toEqual({ recharge: { on: 5, charged: true }, destroyed: false });
    expect(state(s, IMPALE)).toEqual({ recharge: { on: 6, charged: true }, destroyed: false });
  });

  test("Charge reads discharged after it activates, and Impale is untouched", () => {
    const s = activate(arena(spawn("npcc_cataphract", ["npcf_charge_cataphract"])), CHARGE);
    expect(state(s, CHARGE)).toEqual({ recharge: { on: 5, charged: false }, destroyed: false });
    expect(state(s, IMPALE).recharge).toEqual({ on: 6, charged: true });
  });

  test("the start-of-turn roll: a 3 leaves Charge and Impale discharged, a 5 recharges Charge only", () => {
    const fired = activate(activate(arena(spawn("npcc_cataphract", ["npcf_charge_cataphract"])), CHARGE), IMPALE);
    const roll = (face: number) => {
      const r = resolveRecharge(fired, "u", scriptedDiceSource([face]));
      if (!r) throw new Error("expected a recharge roll");
      return unwrap(applyEncounter(fired, { type: "apply_resolved", actorId: "gm", steps: r.steps })).state;
    };
    const three = roll(3);
    expect(state(three, CHARGE).recharge).toEqual({ on: 5, charged: false });
    expect(state(three, IMPALE).recharge).toEqual({ on: 6, charged: false });
    const five = roll(5);
    expect(state(five, CHARGE).recharge).toEqual({ on: 5, charged: true });
    expect(state(five, IMPALE).recharge).toEqual({ on: 6, charged: false });
  });

  test("an Assault's Micro-Missile Barrage reads its 6+ target", () => {
    const s = arena(spawn("npcc_assault", ["npcf_micro_missile_barrage_assault"]));
    expect(state(s, MICRO_MISSILES)).toEqual({ recharge: { on: 6, charged: true }, destroyed: false });
  });
});

describe("featureState — counted allowances", () => {
  const withRecords = () => {
    const c = spawn("npcc_cataphract");
    return arena({
      ...c,
      base: {
        ...c.base,
        affordances: [
          ...(c.base.affordances ?? []),
          grantedAffordance("test_limited", 0, { limited: { max: 3, pool: "test_limited" } }),
          grantedAffordance("test_round", 0, { cap: { grain: "round", max: 1 } }),
          grantedAffordance("test_bomb", 0, { cap: { grain: "round", max: 1 }, limited: { max: 3, pool: "test_bomb" } }),
        ],
      },
    });
  };

  test("a Limited 3 item with one charge spent reads 2 of 3 left, counted on its pool", () => {
    const s = withRecords();
    expect(state(s, "test_limited:0")).toEqual({ uses: { left: 3, max: 3, per: "scene" }, destroyed: false });
    const u = s.combatants["u"]!;
    const spent = { ...s, combatants: { ...s.combatants, u: { ...u, current: { ...u.current, affordanceState: { test_limited: { uses: 1 } } } } } };
    expect(state(spent, "test_limited:0")).toEqual({ uses: { left: 2, max: 3, per: "scene" }, destroyed: false });
  });

  test("a 1/round cap reads used this round once the round ledger holds a use, and no other key does", () => {
    const s = withRecords();
    expect(state(s, "test_round:0")).toEqual({ uses: { left: 1, max: 1, per: "round" }, roundRate: 1, destroyed: false });
    const used = { ...s, activation: { ...s.activation, actionRoundUses: { u: { "test_round:0": 1 } } } };
    expect(state(used, "test_round:0")).toEqual({ uses: { left: 0, max: 1, per: "round" }, roundRate: 1, usedThisRound: true, destroyed: false });
    expect(state(used, IMPALE).usedThisRound).toBeUndefined();
  });

  // `decisions/0202`: a record carrying a 1/round rate and a Limited 3 pool reports both — the pool
  // as `uses` (counted on its pool slot) and the rate as `roundRate`/`usedThisRound` (on its key).
  test("a 1/round rate beside a Limited 3 pool, one use spent this round, reads 2 of 3 left AND used this round", () => {
    const s = withRecords();
    expect(state(s, "test_bomb:0")).toEqual({ uses: { left: 3, max: 3, per: "scene" }, roundRate: 1, destroyed: false });
    const u = s.combatants["u"]!;
    const spent: EncounterState = {
      ...s,
      combatants: { ...s.combatants, u: { ...u, current: { ...u.current, affordanceState: { test_bomb: { uses: 1 } } } } },
      activation: { ...s.activation, actionRoundUses: { u: { "test_bomb:0": 1 } } },
    };
    expect(state(spent, "test_bomb:0")).toEqual({ uses: { left: 2, max: 3, per: "scene" }, roundRate: 1, usedThisRound: true, destroyed: false });
    // Next round the rate is fresh and the pool keeps its count.
    const nextRound = { ...spent, activation: { ...spent.activation, actionRoundUses: {} } };
    expect(state(nextRound, "test_bomb:0")).toEqual({ uses: { left: 2, max: 3, per: "scene" }, roundRate: 1, destroyed: false });
  });

  test("a Loading weapon with no Limited or Recharge tag reads no state (the Sniper's rifle)", () => {
    const s = arena(spawn("npcc_sniper"));
    const rifle = s.combatants["u"]!.base.weapons![0]!;
    expect(featureState({ combatant: s.combatants["u"]!, state: s, key: rifle.instanceId! })).toEqual({ destroyed: false });
  });
});

describe("featureState — destroyed", () => {
  test("System Trauma on Impale's system reads destroyed on its action; Charge (a Trait) is not a system", () => {
    const c = spawn("npcc_cataphract", ["npcf_charge_cataphract"]);
    const impaleSystem = c.base.equippedSystems!.find((sys) => sys.id === "npcf_impale_cataphract")!;
    const s = arena({ ...c, current: { ...c.current, resources: { ...c.current.resources, [destroyedItemResourceKey(impaleSystem.instanceId)]: 1 } } });
    expect(state(s, IMPALE)).toEqual({ recharge: { on: 6, charged: true }, destroyed: true });
    expect(state(s, CHARGE).destroyed).toBe(false);
  });

  test("a destroyed weapon reads destroyed on its instance key", () => {
    const c = spawn("npcc_cataphract");
    const ram = c.base.weapons![0]!.instanceId!;
    const s = arena({ ...c, current: { ...c.current, resources: { ...c.current.resources, [destroyedItemResourceKey(ram)]: 1 } } });
    expect(state(s, ram)).toEqual({ destroyed: true });
  });

  test("a key naming nothing reads no state", () => {
    expect(state(arena(spawn("npcc_cataphract")), "nothing:0")).toEqual({ destroyed: false });
  });
});
