/**
 * Loading consume-on-fire tests (RAW Core p.105):
 * a `tg_loading`-tagged frozen weapon becomes UNLOADED the moment it fires — hit or miss,
 * unconditional, exactly once per attack regardless of how many targets an AoE template
 * catches (mirroring Recharge's discharge-on-fire posture — `resolve.recharge.test.ts` — and
 * Heat (Self)'s "once per fire" fold). The Stabilize reload (the inverse direction) is tested in
 * `stabilize.test.ts`; the resolve-path fire gate (`checkLoaded`) in `economy.test.ts`. This file
 * proves the attack-path emission (single-target + AoE), idempotence against an already-unloaded
 * weapon, and the absence round-trip — undoing a pristine weapon's first-ever fire
 * must restore TRUE absence, not an explicit `loaded:*=1` residue.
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

/** A Loading weapon — single-target, no other tags. */
const LOADING_RIFLE: WeaponProfile = {
  id: "w_loading_rifle",
  name: "Thumper Cannon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  loading: true,
  instanceId: "m:0",
  range: [{ kind: "range", val: 10 }],
};

/** A plain rifle carrying NO Loading tag — the common case, must never consume `loaded:*`. */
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

/** A Loading Blast weapon — to prove the AoE fan-out consumes ONCE, not per target. */
const LOADING_HOWITZER: WeaponProfile = {
  id: "w_loading_howitzer",
  name: "Loading Howitzer",
  damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  loading: true,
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

/** Seed a combatant's `current.resources` (a small post-build override, kept out of `placed`'s own arg list per max-params-3). */
function withResources(c: Combatant, resources: Record<string, number>): Combatant {
  return { ...c, current: { ...c.current, resources } };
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

describe("Loading consume-on-fire — single target", () => {
  test("a pristine (absent) Loading weapon that fires (a HIT) emits resource_set loaded:<key> = 0, prevAbsent", () => {
    const s = arena(placed("A", sq(0, 0), [LOADING_RIFLE]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "hit" });
    expect(r.steps.filter((x) => x.op === "resource_set")).toEqual([
      { op: "resource_set", target: "A", key: "loaded:m:0", val: 0, prev: 0, prevAbsent: true },
    ]);
    const after = applyResolved(s, r.steps);
    expect(after.combatants.A!.current.resources?.["loaded:m:0"]).toBe(0);
  });

  test("a Loading weapon that fires and MISSES still consumes (unconditional on fire)", () => {
    const s = arena(placed("A", sq(0, 0), [LOADING_RIFLE]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([1])) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(r.steps.filter((x) => x.op === "resource_set")).toEqual([
      { op: "resource_set", target: "A", key: "loaded:m:0", val: 0, prev: 0, prevAbsent: true },
    ]);
  });

  test("a weapon carrying no Loading tag never emits a loaded:* resource_set step", () => {
    const s = arena(placed("A", sq(0, 0), [PLAIN_RIFLE]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:1"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    expect(r.steps.some((x) => x.op === "resource_set")).toBe(false);
  });

  test("firing an already-loaded weapon (explicit loaded:*=1) consumes with prev:1, no prevAbsent", () => {
    const s = arena(withResources(placed("A", sq(0, 0), [LOADING_RIFLE]), { "loaded:m:0": 1 }), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    expect(r.steps.filter((x) => x.op === "resource_set")).toEqual([
      { op: "resource_set", target: "A", key: "loaded:m:0", val: 0, prev: 1 },
    ]);
  });

  test("firing an ALREADY-unloaded weapon is idempotent — no duplicate resource_set (replay/undo safety)", () => {
    const s = arena(withResources(placed("A", sq(0, 0), [LOADING_RIFLE]), { "loaded:m:0": 0 }), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    expect(r.steps.some((x) => x.op === "resource_set")).toBe(false);
  });
});

describe("Loading consume-on-fire — AoE (once per fire, not once per target)", () => {
  const blastAt = (cell: { x: number; y: number }): RequestAttack => ({
    type: "request_attack",
    attacker: "A",
    target: { kind: "cell", cell: { grid: "square", x: cell.x, y: cell.y } },
    weapon: "m:0",
    accuracy: 0,
  });

  test("a Blast hitting TWO targets records exactly ONE loaded:* resource_set on the attacker", () => {
    const state = arena(
      placed("A", sq(0, 0), [LOADING_HOWITZER]),
      placed("V1", sq(5, 5)),
      placed("V2", sq(7, 5)), // Chebyshev 2 from the aim — inside Blast 2, a SECOND target hit
    );
    const r = resolved(resolve({ state, intent: blastAt({ x: 5, y: 5 }), input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12, 14])) }));
    const loadSteps = r.steps.filter((s) => s.op === "resource_set");
    expect(loadSteps).toHaveLength(1); // NOT two (once per target would be a bug)
    expect(loadSteps[0]).toMatchObject({ target: "A", key: "loaded:m:0", val: 0 });
  });
});

// ── the absence round-trip — undo must restore TRUE absence, not residue ──────────────────────
describe("Loading absence round-trip (`weapon-tag-mechanics` Phase 1, checkbox 1.6)", () => {
  test("absent → fire (0) → undo → byte-identical to the pre-fire state (true absence, not loaded:*=1)", () => {
    const before = arena(placed("A", sq(0, 0), [LOADING_RIFLE]), placed("B", sq(3, 0)));
    expect(before.combatants.A!.current.resources).toBeUndefined();

    const r = resolved(resolve({ state: before, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const fired = applyResolved(before, r.steps);
    expect(fired.combatants.A!.current.resources).toEqual({ "loaded:m:0": 0 });

    // The command-level inverse (as `apply_resolved`'s reducer case computes it).
    const back = applyResolved(fired, invertSteps(r.steps));
    expect(back).toEqual(before); // byte-identical — not merely "reads as loaded"
    expect(back.combatants.A!.current.resources).toBeUndefined(); // TRUE absence, no residue key
  });

  test("the same round-trip through the full apply_resolved command (undo via the reducer's own inverse)", () => {
    const before = arena(placed("A", sq(0, 0), [LOADING_RIFLE]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: before, intent: ATTACK("m:0"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const fwd = unwrap(applyEncounter(before, r.command));
    expect(fwd.state.combatants.A!.current.resources).toEqual({ "loaded:m:0": 0 });
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(before);
    expect(back.state.combatants.A!.current.resources).toBeUndefined();
  });
});
