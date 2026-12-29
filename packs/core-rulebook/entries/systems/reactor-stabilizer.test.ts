/**
 * Entry test — `ms_reactor_stabilizer`: "You may reroll overheating checks, but must keep the second
 * result, even if it's worse."
 *
 * A mech at its Heat Cap Overcharges (1 heat), takes stress, and rolls on the Overheating table: it
 * is asked keep-or-reroll. Rerolling a 3 (Destabilized Power Plant) into a 6 lands Emergency Shunt;
 * keeping lands the 3's row. Without the system nothing is asked. The wrong carriers fail: a
 * `pilotEffectIds` injection, and the entity out of the overlay.
 *
 * Any overheat asks, not only Overcharge's (ll1-readiness 2.5): an attack's own Heat (Self) on a hit
 * and on a miss asks the attacker, and Heat damage that overheats a target asks the target.
 */
import { describe, expect, test } from "bun:test";
import type { EncounterState, TableCheckStep, WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, resolveOvercharge, rerollPromptId, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type OverlayEntry } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_reactor_stabilizer";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
const PROMPT = rerollPromptId({ source: "ms_reactor_stabilizer", roller: "A", stat: "overheating" });

/** A at its Heat Cap with 4 Stress, carrying the system unless `bare`. */
function hot(bare = false): EncounterState {
  const c = combatant("A", bare ? {} : { equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Reactor Stabilizer" }] });
  return arena({ ...c, base: { ...c.base, maxHeat: 6, maxStress: 4 }, current: { ...c.current, heat: 6, stress: 4 } });
}
const overcharge = (args: { state: EncounterState; dice: number[]; choices?: Record<string, string>; overlay?: Record<string, OverlayEntry> }) =>
  resolveOvercharge({ state: args.state, intent: { type: "request_overcharge", actor: "A", ...(args.choices ? { choices: args.choices } : {}) }, dice: scriptedDiceSource(args.dice), overlay: args.overlay ?? OVERLAY, interactive: true });
const row = (r: ReturnType<typeof overcharge>) => {
  if (r.kind !== "resolved") throw new Error(r.kind);
  return r.command.steps.find((s): s is TableCheckStep => s.op === "table_check")!;
};

describe("ms_reactor_stabilizer — reroll the Overheating check, keep the second", () => {
  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: hot(), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("the Overheating roll asks the mech keep-or-reroll", () => {
    const r = overcharge({ state: hot(), dice: [3] });
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe(PROMPT);
    expect(r.who).toBe("A");
    expect(r.options.map((o) => o.id)).toEqual(["keep", "reroll"]);
  });

  test("reroll: the second roll stands (3 → 6, Emergency Shunt); keep: the first (Destabilized Power Plant)", () => {
    expect(row(overcharge({ state: hot(), dice: [3, 6], choices: { [PROMPT]: "reroll" } }))).toMatchObject({ dice: [6], row: "Emergency Shunt" });
    expect(row(overcharge({ state: hot(), dice: [3], choices: { [PROMPT]: "keep" } }))).toMatchObject({ dice: [3], row: "Destabilized Power Plant" });
  });

  test("without the system, or with the entity out of the overlay, nothing is asked", () => {
    expect(row(overcharge({ state: hot(true), dice: [3] }))).toMatchObject({ dice: [3] });
    expect(row(overcharge({ state: hot(), dice: [3], overlay: SEED_OVERLAY }))).toMatchObject({ dice: [3] });
  });
});

describe("ms_reactor_stabilizer — any overheat asks, not only Overcharge's", () => {
  const STABILIZER = [{ id: ENTITY_ID, instanceId: "system:0", name: "Reactor Stabilizer" }];
  /** 1d6+0 energy with Heat (Self) 1: firing it at the Heat Cap overheats the attacker. */
  const HOT_GUN: WeaponProfile = { id: "w_hot", name: "Hot Gun", damage: { count: 1, sides: 6, bonus: 0, type: "energy" }, ap: false, overkill: false, reliable: 0, selfHeat: 1, range: [{ kind: "range", val: 10 }] };
  /** 2 flat Heat damage: it overheats a target at its cap. */
  const HEAT_GUN: WeaponProfile = { id: "w_heat", name: "Heat Gun", damage: { count: 0, sides: 6, bonus: 2, type: "heat" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] };
  const atCap = (id: string, opts: { weapons?: WeaponProfile[]; stabilizer?: boolean }) => {
    const c = combatant(id, { weapons: opts.weapons ?? [], ...(opts.stabilizer ? { equippedSystems: STABILIZER } : {}) });
    return { ...c, base: { ...c.base, maxHeat: 6, maxStress: 4 }, current: { ...c.current, heat: 6, stress: 4 } };
  };
  const attack = (args: { state: EncounterState; weapon: string; dice: number[]; overlay?: Record<string, OverlayEntry> }) => {
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: args.weapon, accuracy: 0 };
    return resolve({ state: args.state, intent, input: diceInputSource(scriptedDiceSource(args.dice)), actorId: "authority", effects: { overlay: args.overlay ?? OVERLAY, interactive: true } });
  };

  test("an attacker's own Heat (Self) overheat asks the attacker, on a hit", () => {
    // d20 15 hits; the 1d6 damage; the overheat's d6.
    const r = attack({ state: arena(atCap("A", { weapons: [HOT_GUN], stabilizer: true }), combatant("B")), weapon: "w_hot", dice: [15, 3, 3] });
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe(PROMPT);
    expect(r.who).toBe("A");
  });

  test("an attacker's own Heat (Self) overheat asks the attacker, on a miss", () => {
    const r = attack({ state: arena(atCap("A", { weapons: [HOT_GUN], stabilizer: true }), combatant("B")), weapon: "w_hot", dice: [1, 3] });
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe(PROMPT);
  });

  test("Heat damage that overheats a target asks the target, and its reroll stands", () => {
    const state = arena(combatant("A", { weapons: [HEAT_GUN] }), atCap("B", { stabilizer: true }));
    const asked = attack({ state, weapon: "w_heat", dice: [15, 3] });
    if (asked.kind !== "needs_decision") throw new Error(asked.kind);
    const prompt = rerollPromptId({ source: "ms_reactor_stabilizer", roller: "B", stat: "overheating" });
    expect(asked.promptId).toBe(prompt);
    expect(asked.who).toBe("B");
    // The answered re-run draws the same d20 and first d6 again, then the reroll's d6.
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "w_heat", accuracy: 0, choices: { [prompt]: "reroll" } };
    const done = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 3, 6])), actorId: "authority", effects: { overlay: OVERLAY, interactive: true } });
    if (done.kind !== "resolved") throw new Error(done.kind);
    expect(done.steps.find((s): s is TableCheckStep => s.op === "table_check" && s.target === "B")).toMatchObject({ dice: [6], row: "Emergency Shunt" });
  });

  test("control: without the system the attack's overheat asks nothing", () => {
    const r = attack({ state: arena(atCap("A", { weapons: [HOT_GUN] }), combatant("B")), weapon: "w_hot", dice: [15, 3, 3] });
    expect(r.kind).toBe("resolved");
  });
});
