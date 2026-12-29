/**
 * **Damage that lands after a hit reads the state the hit left** (BC-016 in the workspace's
 * `projects/event-engine/behaviour-changes.md`). An on-hit `extra_damage` rider, and a weapon's own
 * second damage instance, both deal their damage to the target as the earlier damage left it: the
 * HP, Overshield and structure the hit already took. Overflow past 0 HP cascades into structure
 * exactly as one larger hit would (Core p.80, STRUCTURE: at 0 HP the mech takes 1 structure damage,
 * rolls the structure check, resets to full HP, then "[rules text omitted]
 * "), Overshield absorbs first (Core p.105), and undoing the attack restores
 * the exact starting state.
 *
 * Before the fix each rider was sized off the pre-hit state and emitted a bare `hp_delta`: a 3 HP
 * mech hit for 2 then ridden for 5 recorded `-2, -3`, parked at 0 HP with every structure point,
 * and undid to 5 HP. This file replaces `riderOverkill.characterization.test.ts`, which pinned that.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, OVERSHIELD_RESOURCE, type Cell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";
import { diceInputSource, resolve } from "./resolve";

const rider = (amount: number): OverlayEntry => ({
  id: `t_test_rider_${amount}`,
  effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "extra_damage", amount, dtype: "explosive", target: "target" }] }],
});

/** 2d6 kinetic, scripted to 1+1 = 2 on every hit below. */
const GUN: WeaponProfile = { id: "w", name: "w", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

/** A Blast 2 launcher with the same 2d6 pool. */
const LAUNCHER: WeaponProfile = { ...GUN, id: "w_blast", name: "Launcher", range: [{ kind: "range", val: 20 }, { kind: "blast", val: 2 }] };

function mech(id: string, hp: number, opts: { pos?: Cell; base?: Partial<Combatant["base"]>; overshield?: number } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    ...(opts.pos ? { pos: opts.pos } : {}),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, maxStructure: 4, maxStress: 4, allegiance: "pc", weapons: [GUN, LAUNCHER], ...opts.base },
    current: { hp, heat: 0, structure: 4, stress: 4, ...(opts.overshield !== undefined ? { resources: { [OVERSHIELD_RESOURCE]: opts.overshield } } : {}) },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

type Run = { start: EncounterState; steps: ResolvedStep[]; after: EncounterState; undone: EncounterState };

function run(start: EncounterState, opts: { riders: OverlayEntry[]; dice: number[]; weapon?: string; cell?: Cell; target?: string }): Run {
  const overlay = { ...SEED_OVERLAY, ...Object.fromEntries(opts.riders.map((r) => [r.id, r])) };
  const target = opts.cell ? { kind: "cell" as const, cell: opts.cell } : { kind: "unit" as const, id: opts.target ?? "B" };
  const r = resolve({ state: start, intent: { type: "request_attack", attacker: "A", target, accuracy: 0, ...(opts.weapon ? { weapon: opts.weapon } : {}) }, input: diceInputSource(scriptedDiceSource(opts.dice)), effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  const applied = unwrap(applyEncounter(start, { type: "apply_resolved", actorId: "gm", steps: [...r.steps], kind: "attack" }));
  const undone = unwrap(applyEncounter(applied.state, applied.inverse)).state;
  return { start, steps: r.steps, after: applied.state, undone };
}

const track = (s: EncounterState, id: string) => {
  const c = s.combatants[id]!.current;
  return { hp: c.hp, structure: c.structure, overshield: c.resources?.[OVERSHIELD_RESOURCE] ?? 0 };
};
const ops = (r: Run, id: string) => r.steps.filter((s) => "target" in s && s.target === id && s.op !== "damage" && s.op !== "to_hit").map((s) => ("delta" in s ? `${s.op} ${s.delta}` : s.op));

/** `A` carries `riders` and hits `B` (3 HP) for 1+1 = 2 kinetic; the structure check (if any) rolls a 6. */
function hitB(riders: OverlayEntry[], b: Combatant = mech("B", 3)): Run {
  return run(arena(mech("A", 20, { base: { pilotEffectIds: riders.map((r) => r.id) } }), b), { riders, dice: [8, 1, 1, 6] });
}

describe("an on-hit extra_damage rider reads the state the hit left (BC-016)", () => {
  test("the measured case: hit 2 then rider 5 on a 3 HP mech takes 1 to 0 HP and carries the 4 excess past structure", () => {
    const r = hitB([rider(5)]);
    // The hit's -2, then the rider's -1 to 0 HP, the structure point, the reset to full and the 4 excess.
    expect(ops(r, "B")).toEqual(["hp_delta -2", "hp_delta -1", "structure_delta -1", "table_check", "status_add", "hp_delta 20", "hp_delta -4"]);
  });

  test("a rider that crosses 0 HP takes a structure point and rolls the structure check", () => {
    const r = hitB([rider(5)]);
    expect(track(r.after, "B")).toEqual({ hp: 16, structure: 3, overshield: 0 });
    expect(r.steps.filter((s) => s.op === "table_check" && s.target === "B")).toHaveLength(1);
  });

  test("the result matches one larger hit: 7 on a 3 HP mech", () => {
    const one = run(arena(mech("A", 20), mech("B", 3)), { riders: [], dice: [8, 1, 6, 6] });
    // 1 + 6 = 7 kinetic in one hit, same structure-check face.
    expect(track(one.after, "B")).toEqual(track(hitB([rider(5)]).after, "B"));
  });

  test("undo restores the exact starting state", () => {
    const r = hitB([rider(5)]);
    expect(r.undone.combatants).toEqual(r.start.combatants);
  });

  test("two riders on one hit each read what the earlier damage left", () => {
    const r = hitB([rider(2), rider(5)]);
    // 3 - 2 (hit) = 1; the first rider's 2 reaches 0 with 1 over: structure lost, 20 - 1 = 19; the second rider's 5 leaves 14.
    expect(track(r.after, "B")).toEqual({ hp: 14, structure: 3, overshield: 0 });
    expect(r.undone.combatants).toEqual(r.start.combatants);
  });

  test("Overshield absorbs the rider after the hit drained part of it", () => {
    // 4 Overshield: the hit's 2 is absorbed (2 left); the rider's 6 drains the last 2 and 4 reaches HP: 3 → 0 with 1 excess.
    const r = hitB([rider(6)], mech("B", 3, { overshield: 4 }));
    expect(track(r.after, "B")).toEqual({ hp: 19, structure: 3, overshield: 0 });
    expect(r.undone.combatants).toEqual(r.start.combatants);
  });

  test("an area attack's rider cascades on every caught target", () => {
    const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });
    const riders = [rider(5)];
    const start = arena(mech("A", 20, { pos: sq(0, 0), base: { pilotEffectIds: riders.map((r) => r.id) } }), mech("V1", 3, { pos: sq(5, 5) }), mech("V2", 3, { pos: sq(6, 5) }));
    // Shared pool base [1,1] + crit [1,1]; V1 hits on 12 and rolls a 6 on its structure check, V2 hits on 14 and rolls a 6.
    const r = run(start, { riders, dice: [1, 1, 1, 1, 12, 6, 14, 6], weapon: "w_blast", cell: sq(5, 5) });
    expect(track(r.after, "V1")).toEqual({ hp: 16, structure: 3, overshield: 0 });
    expect(track(r.after, "V2")).toEqual({ hp: 16, structure: 3, overshield: 0 });
    expect(r.undone.combatants).toEqual(r.start.combatants);
  });
});

describe("a weapon's own second damage instance reads the state the first left", () => {
  test("2 kinetic then a 5 explosive instance on a 3 HP mech cascades and undoes exactly", () => {
    const twoPart: WeaponProfile = { ...GUN, id: "w_two", name: "Two-part", riders: [{ count: 0, sides: 0, bonus: 5, type: "explosive" }] };
    const start = arena(mech("A", 20, { base: { weapons: [twoPart] } }), mech("B", 3));
    const r = run(start, { riders: [], dice: [8, 1, 1, 6], weapon: "w_two" });
    expect(track(r.after, "B")).toEqual({ hp: 16, structure: 3, overshield: 0 });
    expect(r.undone.combatants).toEqual(r.start.combatants);
  });
});
