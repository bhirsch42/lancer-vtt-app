/**
 * Discharge-on-fire (RAW Core p.281 — Recharge): a
 * `tg_recharge`-tagged frozen weapon becomes **discharged** the moment it fires — hit or
 * miss, unconditional, exactly once per attack regardless of how many targets an AoE
 * template catches (mirroring `selfHeat`'s "once per fire" fold, `resolve.aoe.test.ts`'s
 * own Heat-(Self)-in-AoE describe block). The start-of-turn recharge roll itself
 * (`resolveRecharge`) is tested in `recharge.test.ts`; this file only proves the
 * attack-path emission (single-target + AoE) and its idempotence against an
 * already-discharged weapon.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyResolvedStep, emptyEncounter, invertStep, type Cell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";

/** A Recharge 4+ rifle — single-target, no other tags. */
const RECHARGE_RIFLE: WeaponProfile = {
  id: "w_recharge_rifle",
  name: "Recharge Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  recharge: 4,
  instanceId: "npc:0",
  range: [{ kind: "range", val: 10 }],
};

/** A plain rifle carrying NO Recharge tag — the common case, must never discharge. */
const PLAIN_RIFLE: WeaponProfile = {
  id: "w_plain_rifle",
  name: "Plain Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  instanceId: "npc:1",
  range: [{ kind: "range", val: 10 }],
};

/** A Recharge 5+ Blast weapon — to prove the AoE fan-out discharges ONCE, not per target. */
const RECHARGE_HOWITZER: WeaponProfile = {
  id: "w_recharge_howitzer",
  name: "Recharge Howitzer",
  damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  recharge: 5,
  instanceId: "npc:0",
  range: [{ kind: "range", val: 20 }, { kind: "blast", val: 2 }],
};

function placed(id: string, pos: Cell, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    pos,
    base: {
      maxHp: 20,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons,
      allegiance: "npc",
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/**
 * Seed a combatant's `current.affordanceState` discharge flags (a small post-build override, kept
 * out of `placed`'s own arg list). The per-affordance ledger is the ONE home for the flag since
 * `affordance-table` Phase 3.1 — `current.discharged` is deleted.
 */
function withDischarged(c: Combatant, keys: readonly string[]): Combatant {
  const affordanceState = Object.fromEntries(keys.map((k) => [k, { discharged: true as const }]));
  return { ...c, current: { ...c.current, affordanceState } };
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

describe("Recharge discharge-on-fire — single target", () => {
  test("a Recharge-tagged weapon that fires (a HIT) emits discharge_set { discharged: true }", () => {
    const s = arena(placed("A", sq(0, 0), [RECHARGE_RIFLE]), placed("B", sq(3, 0)));
    // d20=12 (hit) then the 1d6 damage draw (4) — the weapon's own damage roll.
    const r = resolved(resolve({ state: s, intent: ATTACK("npc:0"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "hit" });
    expect(r.steps.filter((x) => x.op === "discharge_set")).toEqual([
      { op: "discharge_set", target: "A", key: "npc:0", discharged: true },
    ]);
  });

  test("a Recharge-tagged weapon that fires and MISSES still discharges (unconditional on fire)", () => {
    const s = arena(placed("A", sq(0, 0), [RECHARGE_RIFLE]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("npc:0"), input: diceInputSource(scriptedDiceSource([1])) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(r.steps.filter((x) => x.op === "discharge_set")).toEqual([
      { op: "discharge_set", target: "A", key: "npc:0", discharged: true },
    ]);
  });

  test("a weapon carrying no Recharge tag never emits a discharge_set step", () => {
    const s = arena(placed("A", sq(0, 0), [PLAIN_RIFLE]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("npc:1"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    expect(r.steps.some((x) => x.op === "discharge_set")).toBe(false);
  });

  test("firing an ALREADY-discharged weapon is idempotent — no duplicate discharge_set (replay/undo safety)", () => {
    const s = arena(withDischarged(placed("A", sq(0, 0), [RECHARGE_RIFLE]), ["npc:0"]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("npc:0"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    expect(r.steps.some((x) => x.op === "discharge_set")).toBe(false);
  });
});

describe("Recharge discharge-on-fire — AoE (once per fire, not once per target)", () => {
  const blastAt = (cell: { x: number; y: number }, weapon = "npc:0"): RequestAttack => ({
    type: "request_attack",
    attacker: "A",
    target: { kind: "cell", cell: { grid: "square", x: cell.x, y: cell.y } },
    weapon,
    accuracy: 0,
  });

  test("a Blast hitting TWO targets records exactly ONE discharge_set on the attacker", () => {
    const state = arena(
      placed("A", sq(0, 0), [RECHARGE_HOWITZER]),
      placed("V1", sq(5, 5)),
      placed("V2", sq(7, 5)), // Chebyshev 2 from the aim — inside Blast 2, a SECOND target hit
    );
    // shared base 2d6=[3,3], crit-ext 2d6=[1,1]; V1 d20=12 (hit), V2 d20=14 (hit) — TWO targets caught.
    const r = resolved(resolve({ state, intent: blastAt({ x: 5, y: 5 }), input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12, 14])) }));
    const dischargeSteps = r.steps.filter((s) => s.op === "discharge_set");
    expect(dischargeSteps).toHaveLength(1); // NOT two (once per target would be a bug)
    expect(dischargeSteps[0]).toMatchObject({ target: "A", key: "npc:0", discharged: true });
  });
});

describe("the emit guard and the reducer guard read ONE ledger (`affordance-table` Phase 3.1)", () => {
  /**
   * **The undo bug this arm exists to catch, stated exactly.** Through Phases 1-2 the discharge
   * flag lived in TWO places — `current.discharged` and `current.affordanceState` — and the
   * reducer's `discharge_set` guard short-circuited only when BOTH agreed. Move an emit-side
   * idempotence guard onto one substrate while the reducer still short-circuits on the other and
   * the sequence is: the emit guard reads "not discharged" and pushes a `discharge_set{true}`;
   * the reducer reads "already discharged" and no-ops, so the FORWARD state is correct and every
   * forward-only assertion passes; then the step's inverse (`discharge_set{false}`) is a real
   * clear, and undoing that second fire wipes a discharge the FIRST fire put there and the second
   * fire never actually set.
   *
   * Phase 3.1 deletes `current.discharged`, so the four guards (this file's emit side, the AoE
   * copy in `attack.ts`, `resolveActivate`'s, and `applyResolved`'s reducer guard) all read
   * `current.affordanceState`. This arm is what reddens if any one of them is moved back off it.
   */
  test("fire, fire again into a STANDING discharge, undo the second — the weapon is still discharged", () => {
    const before = arena(placed("A", sq(0, 0), [RECHARGE_RIFLE]), placed("B", sq(3, 0)));
    expect(before.combatants.A!.current.affordanceState).toBeUndefined();

    // Fire 1: a real discharge lands in the ledger.
    const r1 = resolved(resolve({ state: before, intent: ATTACK("npc:0"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const first = unwrap(applyEncounter(before, r1.command));
    expect(first.state.combatants.A!.current.affordanceState).toEqual({ "npc:0": { discharged: true } });

    // Fire 2 into the standing discharge. The emit guard reads the SAME ledger the reducer guard
    // does, so it emits NO `discharge_set` at all — there is no step whose inverse could clear it.
    const r2 = resolved(resolve({ state: first.state, intent: ATTACK("npc:0"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    expect(r2.steps.some((x) => x.op === "discharge_set")).toBe(false);
    const second = unwrap(applyEncounter(first.state, r2.command));
    expect(second.state.combatants.A!.current.affordanceState).toEqual({ "npc:0": { discharged: true } });

    // Undo the second fire. THIS is the assertion that reddens under a split-substrate guard.
    const undoSecond = unwrap(applyEncounter(second.state, second.inverse));
    expect(undoSecond.state.combatants.A!.current.affordanceState).toEqual({ "npc:0": { discharged: true } });

    // Undo the first too — genuine absence back, byte-identical to the pristine state.
    const undoFirst = unwrap(applyEncounter(undoSecond.state, first.inverse));
    expect(undoFirst.state.combatants.A!.current.affordanceState).toBeUndefined();
    expect(undoFirst.state).toEqual(before);
  });

  test("the reducer's own guard: a redundant discharge_set{true} returns the IDENTICAL state, so an inverse can never be minted from a no-op", () => {
    const s = arena(withDischarged(placed("A", sq(0, 0), [RECHARGE_RIFLE]), ["npc:0"]), placed("B", sq(3, 0)));
    const step = { op: "discharge_set", target: "A", key: "npc:0", discharged: true } as const;
    expect(applyResolvedStep(s, step)).toBe(s); // reference equality — a true no-op
    // And the inverse of that no-op IS a real clear, which is exactly why the emit guard above
    // must never let the step be pushed in the first place.
    const cleared = applyResolvedStep(s, invertStep(step)!);
    expect(cleared.combatants.A!.current.affordanceState).toBeUndefined();
  });
});
