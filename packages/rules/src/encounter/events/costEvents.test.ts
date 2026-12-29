/**
 * Costs are loop events (`event-engine-kernel` 3.1, `decisions/0212` items 1 and 8): `emitEvent`
 * raises each cost into the action's loop, where it lands as pending on the resolution ledger and
 * settles once at the action's end, as `decisions/0211` settled it before.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { createResolutionLedger, SEED_OVERLAY, type LoadedOverlay } from "../effects";
import { diceInputSource, resolve } from "../resolve";
import { affordable, capUseSteps, chargesLeft, emitEvent, reactorsUsed, replacementOrder, settleEvents, useReaction } from "./gameEvents";
import type { BoundReplacement } from "../effects/loader";
import { createEventLoop } from "./loop";

describe("a cost raised into the loop", () => {
  test("lands in the loop's log and as pending on the ledger, and settles as before", () => {
    const loop = createEventLoop({ dice: scriptedDiceSource([]) });
    const ledger = createResolutionLedger("settles");
    ledger.loop = loop;
    emitEvent(ledger, { kind: "resource_cap_use", carrier: "A", key: "k" });
    expect(loop.log).toEqual([{ id: "e0", event: { kind: "cost", cost: { kind: "resource_cap_use", carrier: "A", key: "k" } }, cause: null }]);
    expect(ledger.events).toEqual([{ kind: "resource_cap_use", carrier: "A", key: "k" }]);
    expect(settleEvents(ledger).capSteps).toEqual([{ op: "resource_delta", target: "A", key: "consume_cap:k", delta: 1 }]);
  });

  test("a cost a fired clause raises is caused by the family event whose trigger fired it", () => {
    const CASE = "ms_cost_case";
    const GUN: WeaponProfile = { id: "w_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
    const overlay: LoadedOverlay = {
      ...SEED_OVERLAY,
      [CASE]: { id: CASE, effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: [{ op: "expend_charges", items: [CASE], count: 1 }] }] },
    };
    const a: Combatant = {
      id: "A",
      kind: "mech",
      name: "A",
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 1, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [GUN],
        equippedSystems: [{ id: CASE, instanceId: "s:0", name: "Case" }],
        affordances: [{ key: CASE, source: { kind: "effect", entityId: CASE }, limited: { max: 6, pool: CASE } }],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
      pos: squareCell(0, 0),
    };
    let state: EncounterState = emptyEncounter("enc", "Arena");
    for (const c of [a, { ...a, id: "B", name: "B", base: { ...a.base, equippedSystems: [], affordances: [] }, pos: squareCell(2, 0) }]) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    const loop = createEventLoop({ dice: scriptedDiceSource([10, 3]) });
    const r = resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: GUN.id, accuracy: 0 }, input: diceInputSource(loop.dice), effects: { overlay, loop } });
    expect(r.kind).toBe("resolved");
    const declared = loop.log.find((h) => h.event.kind === "family");
    const cost = loop.log.find((h) => h.event.kind === "cost");
    expect(cost?.event).toEqual({ kind: "cost", cost: { kind: "expend_charges", carrier: "A", pool: CASE, amount: 1 } });
    expect(cost?.cause).toEqual({ event: declared!.id });
  });
});

describe("cost replacements in the F2a order (kernel 3.2, decisions/0212 item 2)", () => {
  const r = (carrier: string, vector: string, name: string): BoundReplacement => ({ carrier, entityId: name, vector, clause: { kind: "replacement", name, on: "expend_charges", instead: { op: "prevent" } } });
  const board = (order: string[]): EncounterState => ({ ...emptyEncounter("e", "e"), order });

  test("the spender's own replacements first, then everyone else's by initiative, then gather order", () => {
    // Board walk order (map order, status → pilot → system per carrier), as gatherReplacements yields it.
    const walked = [r("X", "statuses", "X-status"), r("Y", "systems", "Y-system"), r("A", "statuses", "A-status"), r("A", "pilotEffects", "A-pilot"), r("Z", "statuses", "Z-status")];
    const ordered = replacementOrder(walked, "A", board(["Z", "A", "Y"]));
    expect(ordered.map((x) => x.clause.name)).toEqual(["A-pilot", "A-status", "Z-status", "Y-system", "X-status"]);
  });

  test("Efficiency (an own-only waiver) is unaffected: the spender's own clause is first either way", () => {
    const walked = [r("B", "systems", "B-case"), r("A", "systems", "A-case")];
    expect(replacementOrder(walked, "A", board(["B", "A"]))[0]!.carrier).toBe("A");
  });
});

describe("the affordable check reads the pending costs (event-engine-costs D2)", () => {
  const holder = (resources: Record<string, number>, uses?: number): EncounterState => {
    const base = emptyEncounter("e", "e");
    const c: Combatant = {
      id: "A",
      kind: "mech",
      name: "A",
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
      current: { hp: 10, heat: 0, resources, ...(uses !== undefined ? { affordanceState: { pool: { uses } } } : {}) },
      statuses: [],
    };
    return { ...base, combatants: { A: c } };
  };
  const pendingLedger = (...events: Parameters<typeof emitEvent>[1][]) => {
    const ledger = createResolutionLedger("settles");
    for (const e of events) emitEvent(ledger, e);
    return ledger;
  };
  const cap = { kind: "resource_cap_use" as const, carrier: "A", key: "k", max: 1 };

  test("a cap with room is affordable; one at its cadence max is not", () => {
    expect(affordable(cap, holder({}), undefined)).toBe(true);
    expect(affordable(cap, holder({ "consume_cap:k": 1 }), undefined)).toBe(false);
  });

  test("a cap use already pending in the action covers a second fire on the key (one declaration, one use)", () => {
    const ledger = pendingLedger({ kind: "resource_cap_use", carrier: "A", key: "k" });
    expect(affordable(cap, holder({ "consume_cap:k": 1 }), ledger)).toBe(true);
    expect(affordable({ ...cap, key: "other" }, holder({ "consume_cap:other": 1 }), ledger)).toBe(false);
    expect(affordable({ ...cap, carrier: "B" }, holder({}), ledger)).toBe(true);
  });

  test("charges count the spends pending on the pool, so two in one action can't overdraw", () => {
    const spend = { kind: "expend_charges" as const, carrier: "A", pool: "pool", amount: 2, max: 6 };
    expect(affordable(spend, holder({}, 2), undefined)).toBe(true);
    const ledger = pendingLedger({ kind: "expend_charges", carrier: "A", pool: "pool", amount: 2 }, { kind: "expend_charges", carrier: "A", pool: "other", amount: 4 });
    expect(chargesLeft(spend, holder({}, 2), ledger)).toBe(2);
    expect(affordable(spend, holder({}, 2), ledger)).toBe(true);
    expect(affordable({ ...spend, amount: 3 }, holder({}, 2), ledger)).toBe(false);
  });
  test("a pool use counts the uses pending on its slot (5.4), and a reaction the reactors pending", () => {
    const use = { kind: "action_use" as const, carrier: "A", key: "act", grain: "scene" as const, max: 4, pool: "pool" };
    expect(affordable(use, holder({}, 2), pendingLedger({ ...use, key: "other" }))).toBe(true);
    expect(affordable(use, holder({}, 2), pendingLedger({ ...use, key: "other" }, use))).toBe(false);
    expect(affordable({ ...use, pool: "elsewhere" }, holder({}, 2), pendingLedger(use, use))).toBe(true);
    const react = { kind: "reaction_use" as const, carrier: "A", name: "brace" };
    expect(affordable(react, holder({}), undefined)).toBe(true);
    expect(affordable(react, holder({}), pendingLedger(react))).toBe(false);
  });
});

describe("a fire site outside resolve() settles its cap uses through the loop (event-engine-costs 1.2)", () => {
  test("each use is a cost event in the intent's loop, grounded in raise order, one step per (carrier, key)", () => {
    const loop = createEventLoop({ dice: scriptedDiceSource([]) });
    const steps = capUseSteps([{ carrier: "A", key: "k" }, { carrier: "B", key: "j" }, { carrier: "A", key: "k" }], loop);
    expect(loop.log.map((h) => h.event)).toEqual([
      { kind: "cost", cost: { kind: "resource_cap_use", carrier: "A", key: "k" } },
      { kind: "cost", cost: { kind: "resource_cap_use", carrier: "B", key: "j" } },
      { kind: "cost", cost: { kind: "resource_cap_use", carrier: "A", key: "k" } },
    ]);
    expect(steps).toEqual([
      { op: "resource_delta", target: "A", key: "consume_cap:k", delta: 1 },
      { op: "resource_delta", target: "B", key: "consume_cap:j", delta: 1 },
    ]);
    expect(capUseSteps([], loop)).toEqual([]);
  });
});

describe("reaction use is one cost (event-engine-costs D8, 4.1)", () => {
  test("uses settle in raise order, undeduped, and every later gate reads the reactors pending", () => {
    const ledger = createResolutionLedger("settles");
    useReaction(ledger, [{ combatantId: "B", name: "brace" }]);
    expect(reactorsUsed(ledger)).toEqual(new Set(["B"]));
    useReaction(ledger, [{ combatantId: "C", name: "intercede" }, { combatantId: "B", name: "brace" }]);
    expect(settleEvents(ledger).reactions).toEqual([
      { combatantId: "B", name: "brace" },
      { combatantId: "C", name: "intercede" },
      { combatantId: "B", name: "brace" },
    ]);
  });
});
