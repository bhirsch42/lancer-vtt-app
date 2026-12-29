/**
 * **Weapon costs** (`event-engine-costs` 3.1–3.2, D1, D5): Recharge discharge, the Loading unload
 * and a Limited charge are cost events, raised at the fire and settled once at the action's end
 * (BC-027). Settlement skips one already spent, and the Limited floor lives there: a pool at its
 * limit spends nothing more, under the rules and under a GM force alike (`decisions/0209` §3).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, loadedResourceKey, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { createResolutionLedger } from "../effects/resolutionLedger";
import { diceInputSource, resolve } from "../resolve";
import { emitEvent, settleEvents, spendStepsNow, type WeaponCostEvent } from "./gameEvents";

function mech(id: string, current: Partial<Combatant["current"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons },
    current: { hp: 20, heat: 0, ...current },
    statuses: [],
    pos: squareCell(id === "A" ? 0 : 2, 0),
  };
}

function board(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const settle = (state: EncounterState, ...costs: WeaponCostEvent[]) => {
  const ledger = createResolutionLedger("settles");
  for (const c of costs) emitEvent(ledger, c);
  return settleEvents(ledger, { state, overlay: undefined }).steps;
};
const cost = (spend: WeaponCostEvent["spend"], limit?: number): WeaponCostEvent => ({ kind: "weapon", carrier: "A", key: "w:0", spend, ...(limit !== undefined ? { limit } : {}) });

describe("weapon costs ground against the state they settle over", () => {
  test("a discharge grounds once, and not at all when already discharged", () => {
    expect(settle(board(mech("A")), cost("discharge"), cost("discharge"))).toEqual([{ op: "discharge_set", target: "A", key: "w:0", discharged: true }]);
    expect(settle(board(mech("A", { affordanceState: { "w:0": { discharged: true } } })), cost("discharge"))).toEqual([]);
  });

  test("a Loading unload records true absence for undo, and is a no-op on an unloaded weapon", () => {
    expect(settle(board(mech("A")), cost("loading"))).toEqual([{ op: "resource_set", target: "A", key: loadedResourceKey("w:0"), val: 0, prev: 0, prevAbsent: true }]);
    expect(settle(board(mech("A", { resources: { [loadedResourceKey("w:0")]: 0 } })), cost("loading"))).toEqual([]);
  });

  test("Limited counts up and floors at its limit (D5): a pool at its limit spends nothing, forced or not", () => {
    expect(settle(board(mech("A")), cost("limited", 2), cost("limited", 2), cost("limited", 2))).toEqual([
      { op: "affordance_use_set", target: "A", key: "w:0", uses: 1 },
      { op: "affordance_use_set", target: "A", key: "w:0", uses: 2, prev: 1 },
    ]);
    expect(settle(board(mech("A", { affordanceState: { "w:0": { uses: 2 } } })), cost("limited", 2))).toEqual([]);
  });
});

describe("a fire's weapon costs settle at the end of the action (BC-027)", () => {
  test("a Limited Loading Recharge weapon's three spends follow its damage", () => {
    const GUN: WeaponProfile = { id: "w_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, limited: 3, loading: true, recharge: 5 };
    const state = board(mech("A", {}, [GUN]), mech("B"));
    const r = resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: GUN.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([15, 4])) });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta", "discharge_set", "resource_set", "affordance_use_set"]);
  });
});

describe("a consumed status is a cost settled once (3.3)", () => {
  test("Lock On consumed twice in one action clears once; Bolster's remove carries its instance", () => {
    const state = board(mech("A"));
    const lockOn = { kind: "consume_status" as const, carrier: "A", status: "Lock On" };
    const bolster = { kind: "consume_status" as const, carrier: "A", status: "Bolster", facets: { expiry: { kind: "until_removed" as const }, source: "B" } };
    expect(spendStepsNow([lockOn, lockOn, bolster], state, undefined)).toEqual([
      { op: "status_remove", target: "A", status: "Lock On" },
      { op: "status_remove", target: "A", status: "Bolster", expiry: { kind: "until_removed" }, source: "B" },
    ]);
  });
});

describe("counters and a charge read off an overlay (3.4)", () => {
  test("every counter use counts; a charge's read count stands in for the state's", () => {
    const state = board(mech("A", { affordanceState: { cpj: { uses: 5 } } }));
    expect(spendStepsNow([
      { kind: "counter", carrier: "A", key: "repair_cap", delta: -1 },
      { kind: "counter", carrier: "A", key: "repair_cap", delta: -1 },
      { kind: "expend_charges", carrier: "A", pool: "cpj", amount: 1, read: { uses: undefined } },
    ], state, undefined)).toEqual([
      { op: "resource_delta", target: "A", key: "repair_cap", delta: -1 },
      { op: "resource_delta", target: "A", key: "repair_cap", delta: -1 },
      { op: "affordance_use_set", target: "A", key: "cpj", uses: 1 },
    ]);
  });
});
