/**
 * Limited consume-on-fire tests (RAW Core p.105): a `tg_limited {N}`-tagged frozen weapon
 * spends ONE charge the moment it
 * fires — hit or miss, unconditional, exactly once per attack regardless of how many targets
 * an AoE template catches (mirroring Loading's consume-on-fire posture, `resolve.loading.
 * test.ts`, and Recharge's discharge-on-fire). The resolve-path fire gate (`checkLimited`) is
 * tested in `economy.test.ts`; the mech/NPC freeze (`tg_limited` → `limited: N`) in
 * `weaponProfile.test.ts`. This file proves the attack-path emission (single-target + AoE),
 * the UNCONDITIONAL-increment posture past the cap (no idempotent short-circuit — unlike
 * Loading's binary flip, a consumed-count keeps counting; `checkLimited` is what actually
 * stops a real fire once depleted), and the absence round-trip (undoing a pristine weapon's
 * first-ever fire must restore TRUE absence, not an explicit `limited:*=1` residue).
 *
 * REAL content: `mw_fuel_rod_gun` (GMS, Main mount — Range 3/Threat 3, 1d3+2 Energy,
 * `Limited {3}`), the same real weapon `weaponProfile.test.ts` and the CLI proof use.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  invertSteps,
  emptyEncounter,
  type Cell,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";

/** `mw_fuel_rod_gun` (real content, `Limited {3}`) — single-target. */
const FUEL_ROD_GUN: WeaponProfile = {
  id: "mw_fuel_rod_gun",
  name: "Fuel Rod Gun",
  damage: { count: 1, sides: 3, bonus: 2, type: "energy" },
  ap: false,
  overkill: false,
  reliable: 0,
  limited: 3,
  instanceId: "m:0",
  range: [{ kind: "range", val: 3 }, { kind: "threat", val: 3 }],
};

/** A plain rifle carrying NO Limited tag — the common case, must never consume `limited:*`. */
const PLAIN_RIFLE: WeaponProfile = {
  id: "w_plain_rifle",
  name: "Plain Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  instanceId: "m:1",
  range: [{ kind: "range", val: 10 }],
};

/** A synthetic Limited Blast weapon — to prove the AoE fan-out consumes ONCE, not per target. */
const LIMITED_HOWITZER: WeaponProfile = {
  id: "w_limited_howitzer",
  name: "Limited Howitzer",
  damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  limited: 2,
  instanceId: "m:0",
  range: [{ kind: "range", val: 20 }, { kind: "blast", val: 2 }],
};

function placed(id: string, pos: Cell, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      saveTarget: 10,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      weapons,
      allegiance: "pc",
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

/**
 * Seed a combatant's `current.affordanceState` consumed-use counts (a small post-build override,
 * kept out of `placed`'s own arg list per max-params-3). Keys are weapon INSTANCE keys here — the
 * ledger is one flat table with no prefixes (`decisions/0176` ruling 1).
 */
function withUses(c: Combatant, uses: Record<string, number>): Combatant {
  return { ...c, current: { ...c.current, affordanceState: Object.fromEntries(Object.entries(uses).map(([k, v]) => [k, { uses: v }])) } };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon,
  accuracy: 0,
  ...over,
});

describe("Limited consume-on-fire — single target", () => {
  test("a pristine (absent) Limited weapon that fires (a HIT) emits affordance_use_set uses = 1, with no `prev` (genuine absence)", () => {
    const s = arena(placed("A", sq(0, 0), [FUEL_ROD_GUN]), placed("B", sq(3, 0)));
    // Fuel Rod Gun dice throughout this file: d20 to-hit 12, then its 1d3+2 damage die (2).
    const r = resolved(resolve({ state: s, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 2])) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "hit" });
    expect(r.steps.filter((x) => x.op === "affordance_use_set")).toEqual([
      { op: "affordance_use_set", target: "A", key: "m:0", uses: 1 },
    ]);
    const after = applyResolved(s, r.steps);
    expect(after.combatants.A!.current.affordanceState?.["m:0"]?.uses).toBe(1);
  });

  test("a Limited weapon that fires and MISSES still consumes (unconditional on fire)", () => {
    const s = arena(placed("A", sq(0, 0), [FUEL_ROD_GUN]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([1])) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(r.steps.filter((x) => x.op === "affordance_use_set")).toEqual([
      { op: "affordance_use_set", target: "A", key: "m:0", uses: 1 },
    ]);
  });

  test("a weapon carrying no Limited tag never emits an affordance_use_set step", () => {
    const s = arena(placed("A", sq(0, 0), [PLAIN_RIFLE]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:1"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    expect(r.steps.some((x) => x.op === "affordance_use_set")).toBe(false);
  });

  test("firing a partially-spent Limited weapon (an explicit ledger entry of 1) consumes with val:2 prev:1, no prevAbsent", () => {
    const s = arena(withUses(placed("A", sq(0, 0), [FUEL_ROD_GUN]), { "m:0": 1 }), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 2])) }));
    expect(r.steps.filter((x) => x.op === "affordance_use_set")).toEqual([
      { op: "affordance_use_set", target: "A", key: "m:0", uses: 2, prev: 1 },
    ]);
  });

  test("firing an ALREADY-depleted Limited weapon (ledger 3, cap 3) spends nothing more — the count stops at the cap (decisions/0209: a GM-forced fire floors at zero); checkLimited is what stops a gameplay fire", () => {
    const s = arena(withUses(placed("A", sq(0, 0), [FUEL_ROD_GUN]), { "m:0": 3 }), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 2])) }));
    expect(r.steps.some((x) => x.op === "to_hit")).toBe(true);
    expect(r.steps.filter((x) => x.op === "affordance_use_set")).toEqual([]);
  });
});

describe("Limited consume-on-fire — AoE (once per fire, not once per target)", () => {
  const blastAt = (cell: { x: number; y: number }): RequestAttack => ({
    type: "request_attack",
    attacker: "A",
    target: { kind: "cell", cell: { grid: "square", x: cell.x, y: cell.y } },
    weapon: "m:0",
    accuracy: 0,
  });

  test("a Blast hitting TWO targets records exactly ONE affordance_use_set on the attacker", () => {
    const state = arena(
      placed("A", sq(0, 0), [LIMITED_HOWITZER]),
      placed("V1", sq(5, 5)),
      placed("V2", sq(7, 5)), // Chebyshev 2 from the aim — inside Blast 2, a SECOND target hit
    );
    const r = resolved(resolve({ state, intent: blastAt({ x: 5, y: 5 }), input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12, 14])) }));
    const limitedSteps = r.steps.filter((s) => s.op === "affordance_use_set");
    expect(limitedSteps).toHaveLength(1); // NOT two (once per target would be a bug)
    expect(limitedSteps[0]).toMatchObject({ target: "A", key: "m:0", uses: 1 });
  });
});

// ── the absence round-trip — undo must restore TRUE absence, not residue ──────────────────
describe("Limited absence round-trip", () => {
  test("absent → fire (1) → undo → byte-identical to the pre-fire state (true absence, not an explicit 1)", () => {
    const before = arena(placed("A", sq(0, 0), [FUEL_ROD_GUN]), placed("B", sq(3, 0)));
    expect(before.combatants.A!.current.resources).toBeUndefined();

    const r = resolved(resolve({ state: before, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 2])) }));
    const fired = applyResolved(before, r.steps);
    expect(fired.combatants.A!.current.affordanceState).toEqual({ "m:0": { uses: 1 } });

    // The command-level inverse (as `apply_resolved`'s reducer case computes it).
    const back = applyResolved(fired, invertSteps(r.steps));
    expect(back).toEqual(before); // byte-identical — not merely "reads as full"
    expect(back.combatants.A!.current.resources).toBeUndefined(); // TRUE absence, no residue key
  });

  test("the same round-trip through the full apply_resolved command (undo via the reducer's own inverse)", () => {
    const before = arena(placed("A", sq(0, 0), [FUEL_ROD_GUN]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: before, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 2])) }));
    const fwd = unwrap(applyEncounter(before, r.command));
    expect(fwd.state.combatants.A!.current.affordanceState).toEqual({ "m:0": { uses: 1 } });
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(before);
    expect(back.state.combatants.A!.current.resources).toBeUndefined();
  });

  test("two fires then undo the second: consumed drops back from 2 to 1, key stays present (NOT absent — only the first fire's undo restores absence)", () => {
    const before = arena(placed("A", sq(0, 0), [FUEL_ROD_GUN]), placed("B", sq(3, 0)));
    const r1 = resolved(resolve({ state: before, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 2])) }));
    const afterFirst = unwrap(applyEncounter(before, r1.command));
    expect(afterFirst.state.combatants.A!.current.affordanceState?.["m:0"]?.uses).toBe(1);

    const r2 = resolved(resolve({ state: afterFirst.state, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 2])) }));
    const afterSecond = unwrap(applyEncounter(afterFirst.state, r2.command));
    expect(afterSecond.state.combatants.A!.current.affordanceState?.["m:0"]?.uses).toBe(2);

    const back = unwrap(applyEncounter(afterSecond.state, afterSecond.inverse));
    expect(back.state.combatants.A!.current.affordanceState?.["m:0"]?.uses).toBe(1); // a real charge restored, not depleted
  });
});

// ── the per-affordance ledger (`affordance-table` Phase 2.1, contracted in 3.1) ───────────────
describe("Limited consume-on-fire — the affordanceState ledger", () => {
  test("a pristine Limited weapon that fires emits one affordance_use_set, keyed by the weapon's INSTANCE key", () => {
    // `decisions/0176` ruling 1: a weapon's *state* lives in the one per-affordance ledger, keyed
    // by `weaponInstanceKey`, so "used or discharged" has one shape whatever the thing is. The key
    // is BARE `m:0` — the ledger has no prefixes, which is what makes the namespace flat and is
    // why Phase 3.1 could delete the `limited:` `current.resources` prefix outright.
    const s = arena(placed("A", sq(0, 0), [FUEL_ROD_GUN]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 2])) }));
    expect(r.steps.filter((x) => x.op === "affordance_use_set")).toEqual([
      { op: "affordance_use_set", target: "A", key: "m:0", uses: 1 }, // no `prev` — presence-carrying, so the inverse restores TRUE absence
    ]);
    const after = applyResolved(s, r.steps);
    expect(after.combatants.A!.current.affordanceState).toEqual({ "m:0": { uses: 1 } });
  });

  test("a MISS consumes too — unconditional on fire", () => {
    const s = arena(placed("A", sq(0, 0), [FUEL_ROD_GUN]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([1])) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(r.steps.filter((x) => x.op === "affordance_use_set")).toHaveLength(1);
  });

  test("a weapon carrying no Limited tag emits no ledger write", () => {
    const s = arena(placed("A", sq(0, 0), [PLAIN_RIFLE]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:1"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    expect(r.steps.some((x) => x.op === "affordance_use_set")).toBe(false);
  });

  test("a Blast catching TWO targets writes exactly ONE ledger entry — once per FIRE", () => {
    const state = arena(
      placed("A", sq(0, 0), [LIMITED_HOWITZER]),
      placed("V1", sq(5, 5)),
      placed("V2", sq(7, 5)),
    );
    const r = resolved(resolve({
      state,
      intent: { type: "request_attack", attacker: "A", target: { kind: "cell", cell: { grid: "square", x: 5, y: 5 } }, weapon: "m:0", accuracy: 0 } as RequestAttack,
      input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12, 14])),
    }));
    expect(r.steps.filter((x) => x.op === "affordance_use_set")).toHaveLength(1);
  });

  test("fire → fire → undo → undo: the count walks back down and the first fire's undo restores TRUE absence", () => {
    // The commit extractor reads this ledger (`limitedUsedCounts`), so a count that did not walk
    // back down on undo would silently persist the wrong charge across a redeploy.
    const before = arena(placed("A", sq(0, 0), [FUEL_ROD_GUN]), placed("B", sq(3, 0)));
    expect(before.combatants.A!.current.affordanceState).toBeUndefined();

    const r1 = resolved(resolve({ state: before, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 2])) }));
    const first = unwrap(applyEncounter(before, r1.command));
    expect(first.state.combatants.A!.current.affordanceState).toEqual({ "m:0": { uses: 1 } });

    const r2 = resolved(resolve({ state: first.state, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 2])) }));
    const second = unwrap(applyEncounter(first.state, r2.command));
    expect(second.state.combatants.A!.current.affordanceState).toEqual({ "m:0": { uses: 2 } });

    const undoSecond = unwrap(applyEncounter(second.state, second.inverse));
    expect(undoSecond.state.combatants.A!.current.affordanceState).toEqual({ "m:0": { uses: 1 } });

    const undoFirst = unwrap(applyEncounter(undoSecond.state, first.inverse));
    expect(undoFirst.state).toEqual(before); // byte-identical, back to genuine absence
    expect(undoFirst.state.combatants.A!.current.affordanceState).toBeUndefined();
  });
});
