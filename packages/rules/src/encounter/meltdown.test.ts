/**
 * Reactor-meltdown tests: the pure primitives — the countdown **tick**, the **detonation-due
 * predicate**, the **meltdown blast**, and the **Self-Destruct arm**. Values verified against the
 * core book
 * p. 81 + COMP/CON's CombatController: BURST 2, 4d6 explosive, AGILITY save, half on a
 * successful save; the mech is vaporized (destroyed). Dice are scripted so the save +
 * damage are hand-checkable, and every step round-trips through `applyResolved`.
 *
 * **Timing note:** this file exercises the pure `resolveMeltdownTick`/`resolveMeltdownBlast`
 * resolvers directly, in isolation, so it makes no turn-start-vs-turn-end timing claim at all.
 * The turn-boundary ORCHESTRATION — tick at the melting-down mech's own turn START via
 * `applyActivation`, detonation check at THAT SAME turn's END via `applyEndTurn` +
 * {@link meltdownDue} — lives in `backend/src/encounterRoom.ts` and is covered by
 * `backend/src/encounterRoom.test.ts`'s reactor-meltdown suite.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  hexCell,
  emptyEncounter,
  applyEncounter,
  applyResolved,
  invertSteps,
  type Cell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { scriptedDiceSource, seededDiceSource } from "../dice";
import type { OverlayEntry } from "./effects/atoms";
import { SEED_OVERLAY } from "./effects/seed";
import { MELTDOWN_RESOURCE } from "./tables";
import {
  resolveMeltdownTick,
  resolveMeltdownBlast,
  meltdownDue,
  selfDestructSteps,
  MELTDOWN_BLAST_RANGE,
  MELTDOWN_BLAST_DICE,
  MELTDOWN_SAVE_DC,
} from "./meltdown";

type MechArgs = {
  id: string;
  pos: Cell | null;
  over?: Partial<Combatant["base"]>;
  cur?: Partial<Combatant["current"]>;
};
function mech(args: MechArgs): Combatant {
  const { id, pos, over = {}, cur = {} } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      saveTarget: 10, maxStructure: 4, maxStress: 4, allegiance: "pc", ...over,
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, ...cur },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("meltdown countdown tick (A5)", () => {
  test("a mech with a countdown decrements it by 1 at its turn start", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0), over: {}, cur: { resources: { [MELTDOWN_RESOURCE]: 2 } } }));
    const r = resolveMeltdownTick(s, "M");
    expect(r).not.toBeNull();
    expect(r!.steps).toEqual([{ op: "resource_delta", target: "M", key: MELTDOWN_RESOURCE, delta: -1 }]);
    const next = applyResolved(s, r!.steps);
    expect(next.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(1);
  });

  test("a mech with no countdown is a no-op (null)", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0) }));
    expect(resolveMeltdownTick(s, "M")).toBeNull();
  });

  test("the tick step round-trips through applyResolved + inverse", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0), over: {}, cur: { resources: { [MELTDOWN_RESOURCE]: 1 } } }));
    const r = resolveMeltdownTick(s, "M")!;
    const fwd = applyResolved(s, r.steps);
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });
});

describe("meltdown blast (A5) — BURST 2, 4d6 explosive, AGILITY save", () => {
  test("the melting-down mech is destroyed and its countdown cleared", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0), over: {}, cur: { resources: { [MELTDOWN_RESOURCE]: 0 } } }));
    const dice = scriptedDiceSource([]); // no targets in range → no saves/damage rolled
    const r = resolveMeltdownBlast({ state: s, combatantId: "M", dice: dice });
    expect(r.detonated).toBe(true);
    const next = applyResolved(s, r.steps);
    expect(next.combatants["M"]!.statuses.some((x) => x.name === "Destroyed")).toBe(true);
    expect(next.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(0);
  });

  test("a target in BURST 2 that FAILS the save takes full 4d6 explosive", () => {
    // M at (0,0); T at distance 2 (in range). Dice: d20=1 (fail save), then 4d6 = 3,3,3,3 = 12.
    const s = arena(
      mech({ id: "M", pos: hexCell(0, 0, 0), over: {}, cur: { resources: { [MELTDOWN_RESOURCE]: 0 } } }),
      mech({ id: "T", pos: hexCell(2, 0, -2) }),
    );
    const dice = scriptedDiceSource([1, 3, 3, 3, 3]);
    const r = resolveMeltdownBlast({ state: s, combatantId: "M", dice: dice });
    const next = applyResolved(s, r.steps);
    // Full 12 damage: 20 → 8 HP (no structure cascade — well above 0).
    expect(next.combatants["T"]!.current.hp).toBe(8);
    const save = r.steps.find((x) => x.op === "save");
    expect(save).toMatchObject({ against: "agility", result: "fail", dc: MELTDOWN_SAVE_DC });
  });

  test("a target that PASSES the save takes half (rounded up)", () => {
    // d20=20 (pass save: 20 >= DC 10), then 4d6 = 3,3,3,2 = 11 → half rounded up = 6.
    const s = arena(
      mech({ id: "M", pos: hexCell(0, 0, 0), over: {}, cur: { resources: { [MELTDOWN_RESOURCE]: 0 } } }),
      mech({ id: "T", pos: hexCell(1, 0, -1) }),
    );
    const dice = scriptedDiceSource([20, 3, 3, 3, 2]);
    const r = resolveMeltdownBlast({ state: s, combatantId: "M", dice: dice });
    const next = applyResolved(s, r.steps);
    expect(next.combatants["T"]!.current.hp).toBe(14); // 20 − ceil(11/2)=6 → 14
    const save = r.steps.find((x) => x.op === "save");
    expect(save).toMatchObject({ result: "pass" });
  });

  test("a target OUTSIDE BURST 2 is not affected", () => {
    // T at distance 3 — out of range. No save/damage rolled.
    const s = arena(
      mech({ id: "M", pos: hexCell(0, 0, 0), over: {}, cur: { resources: { [MELTDOWN_RESOURCE]: 0 } } }),
      mech({ id: "T", pos: hexCell(3, 0, -3) }),
    );
    const dice = scriptedDiceSource([]);
    const r = resolveMeltdownBlast({ state: s, combatantId: "M", dice: dice });
    const next = applyResolved(s, r.steps);
    expect(next.combatants["T"]!.current.hp).toBe(20); // untouched
    expect(r.steps.some((x) => x.op === "save")).toBe(false);
  });

  // RAW p.81 gives the blast no AP, so Armor and Resistance mitigate it like any other damage
  // (`effects/nonAttackResistance.ts`). Every case fails its save (d20=1) and rolls 4d6 = 3,3,3,3 = 12.
  const RESIST_MARKER: OverlayEntry = { id: "Resist Marker", effects: [{ kind: "modifier", mod: { resistance: "all" } }] };
  const RESIST_OVERLAY = { ...SEED_OVERLAY, [RESIST_MARKER.id]: RESIST_MARKER };
  const blastHp = (target: Combatant, overlay = RESIST_OVERLAY): number => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0), cur: { resources: { [MELTDOWN_RESOURCE]: 0 } } }), target);
    const r = resolveMeltdownBlast({ state: s, combatantId: "M", dice: scriptedDiceSource([1, 3, 3, 3, 3]), overlay });
    return applyResolved(s, r.steps).combatants["T"]!.current.hp;
  };
  const until = { kind: "until_removed" as const };

  test("an armored target subtracts its Armor from the blast (12 − 2 = 10)", () => {
    expect(blastHp(mech({ id: "T", pos: hexCell(1, 0, -1), over: { armor: 2 } }))).toBe(10);
  });

  test("a target with Resistance halves the blast (12 → 6)", () => {
    expect(blastHp({ ...mech({ id: "T", pos: hexCell(1, 0, -1) }), statuses: [{ name: RESIST_MARKER.id, expiry: until }] })).toBe(14);
  });

  test("Armor then Resistance compose: (12 − 2) halved = 5", () => {
    expect(blastHp({ ...mech({ id: "T", pos: hexCell(1, 0, -1), over: { armor: 2 } }), statuses: [{ name: RESIST_MARKER.id, expiry: until }] })).toBe(15);
  });

  test("a Shredded target gets neither: the full 12 lands", () => {
    const statuses = [{ name: RESIST_MARKER.id, expiry: until }, { name: "Shredded", expiry: until }];
    expect(blastHp({ ...mech({ id: "T", pos: hexCell(1, 0, -1), over: { armor: 2 } }), statuses })).toBe(8);
  });

  test("the blast values are pinned (BURST 2, 4d6, AGILITY DC 10)", () => {
    expect(MELTDOWN_BLAST_RANGE).toBe(2);
    expect(MELTDOWN_BLAST_DICE).toBe(4);
    expect(MELTDOWN_SAVE_DC).toBe(10);
  });
});

/**
 * A minimal on-foot `pilot`-kind combatant fixture (no structure/stress track).
 *
 * `saveBonus` is the RIGHT home for an on-foot pilot's save roll bonus and the only kind (with
 * the drone) that carries one: core book `:3970` — "unmounted characters make all attacks and
 * [rules text omitted] their triggers" — so it is flat and
 * axis-less, never a HASE read (`decisions/0163`). Defaults to a grit-0 rookie.
 */
function pilotFixture(args: { id: string; pos: Cell | null; hp?: number; saveBonus?: number }): Combatant {
  const { id, pos, hp = 7, saveBonus = 0 } = args;
  return {
    id,
    kind: "pilot",
    name: id,
    base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, saveBonus, maxStructure: undefined, destructionOutcome: "downAndOut", allegiance: "pc" },
    current: { hp, heat: 0 },
    statuses: [],
    pos,
  };
}

describe("meltdown blast hits on-foot pilots too (`pilots-on-foot-combat` Phase 3.3, D6 clause 3 — a PIN TEST, zero new blast code)", () => {
  test("resolveMeltdownBlast already iterates ALL placed combatants — a pilot within BURST 2 that fails its save is hit and cascades through resolveDamageCascade's pilot branch (Down and Out at 0 HP, never destroyed outright)", () => {
    const s = arena(
      mech({ id: "M", pos: hexCell(0, 0, 0), over: {}, cur: { resources: { [MELTDOWN_RESOURCE]: 0 } } }),
      pilotFixture({ id: "P", pos: hexCell(2, 0, -2), hp: 1, saveBonus: 0 }),
    );
    // d20=1 (fails: 1 + the pilot's grit-0 saveBonus = 1 < DC 10), then 4d6 = 3,3,3,3 = 12 full
    // damage (no halving on a fail).
    const dice = scriptedDiceSource([1, 3, 3, 3, 3]);
    const r = resolveMeltdownBlast({ state: s, combatantId: "M", dice: dice });
    const next = applyResolved(s, r.steps);
    expect(next.combatants["P"]!.current.hp).toBe(0);
    expect(next.combatants["P"]!.statuses.some((x) => x.name === "Down and Out")).toBe(true);
    expect(next.combatants["P"]!.statuses.some((x) => x.name === "Destroyed")).toBe(false);
    const save = r.steps.find((x) => x.op === "save" && x.actor === "P");
    expect(save).toMatchObject({ against: "agility", result: "fail", dc: MELTDOWN_SAVE_DC });
  });
});

describe("meltdownDue (Phase 3, decision 7 — the detonation-due predicate the room's applyEndTurn hand-chain reads)", () => {
  test("a mech that never carried a countdown is NOT due (absent, not 0)", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0) }));
    expect(meltdownDue(s, "M")).toBe(false);
  });

  test("a mech with countdown > 0 is NOT due", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0), cur: { resources: { [MELTDOWN_RESOURCE]: 2 } } }));
    expect(meltdownDue(s, "M")).toBe(false);
  });

  test("a mech with countdown PRESENT and exactly 0 IS due", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0), cur: { resources: { [MELTDOWN_RESOURCE]: 0 } } }));
    expect(meltdownDue(s, "M")).toBe(true);
  });

  test("an already-destroyed mech is NOT due again, even at countdown 0 (the blast's own resource_set leaves it at 0)", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0), cur: { resources: { [MELTDOWN_RESOURCE]: 0 } } }));
    const destroyed: EncounterState = {
      ...s,
      combatants: { ...s.combatants, M: { ...s.combatants["M"]!, statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] } },
    };
    expect(meltdownDue(destroyed, "M")).toBe(false);
  });

  test("an unknown combatant is NOT due", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0) }));
    expect(meltdownDue(s, "ghost")).toBe(false);
  });
});

describe("selfDestructSteps (Phase 3, Core Book pp.71-72 — the Self-Destruct arm/re-arm)", () => {
  test("arms a never-armed mech's countdown to `at` (prev 0)", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0) }));
    const steps = selfDestructSteps(s, "M", 1);
    expect(steps).toEqual([{ op: "resource_set", target: "M", key: MELTDOWN_RESOURCE, val: 1, prev: 0 }]);
    const next = applyResolved(s, steps);
    expect(next.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(1);
  });

  test("re-issuing OVERWRITES an already-armed countdown (re-arms, doesn't stack)", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0), cur: { resources: { [MELTDOWN_RESOURCE]: 1 } } }));
    const steps = selfDestructSteps(s, "M", 3);
    expect(steps).toEqual([{ op: "resource_set", target: "M", key: MELTDOWN_RESOURCE, val: 3, prev: 1 }]);
    const next = applyResolved(s, steps);
    expect(next.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(3);
  });

  test("a RE-ARM step round-trips through applyResolved + inverse", () => {
    // Starting from an ALREADY-armed countdown (the resource key already present) so the
    // inverse restores the exact prior state byte-for-byte — a fresh arm from an absent
    // resource is the well-known resource_set limitation documented on `ResourceSetStep`
    // (`packages/domain/src/encounter/steps.ts`): the inverse of a freshly-CREATED resource
    // restores it "present at 0," not "absent," since resource_set has no delete-the-key
    // shape. That's an accepted limitation of `resource_set`, not of Self-Destruct.
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0), cur: { resources: { [MELTDOWN_RESOURCE]: 1 } } }));
    const steps = selfDestructSteps(s, "M", 3);
    const fwd = applyResolved(s, steps);
    const back = applyResolved(fwd, invertSteps(steps));
    expect(back).toEqual(s);
  });

  test("an unknown actor is a no-op (empty steps)", () => {
    const s = arena(mech({ id: "M", pos: hexCell(0, 0, 0) }));
    expect(selfDestructSteps(s, "ghost", 1)).toEqual([]);
  });
});

/**
 * Replay determinism of the BURST 2 target sweep (`silent-equipment-autopick` Phase 1 step 3).
 *
 * `resolveMeltdownBlast`'s per-target loop draws an AGILITY save + 4d6 + a structure cascade off
 * ONE shared `DiceSource`, so the sweep's ITERATION ORDER decides which target gets which draws.
 * `Object.entries`/`Object.keys` yields string keys in insertion order, and insertion order is not
 * a semantic property of `EncounterState` — two states that are equal as game state can carry
 * their `combatants` map in different orders (rebuilt from a different command history, round-
 * tripped through a different serializer). An unsorted sweep therefore deals different damage to
 * different mechs on a replay of the same encounter, silently.
 *
 * `resolveMineDetonation` (`mine.ts`) and `bulldozeSweep` (`bulldoze.ts`) both `.sort()` their
 * sweeps for exactly this reason. This pins the same guarantee for meltdown.
 */
describe("meltdown blast target sweep is order-deterministic (replay)", () => {
  /** Per-target draw record: which combatant rolled which d20, in sweep order. */
  function saveDraws(steps: readonly { op: string }[]): { actor: string; d20: number }[] {
    return steps
      .filter((s): s is { op: "save"; actor: string; d20: number } => s.op === "save")
      .map((s) => ({ actor: s.actor, d20: s.d20 }));
  }

  test("two semantically identical states whose combatants map differs only in INSERTION ORDER produce identical per-target draws", () => {
    // Four targets, all inside BURST 2 of M at (0,0), ids chosen so insertion order and sorted
    // order disagree on every position.
    const targets: { id: string; pos: Cell }[] = [
      { id: "t_delta", pos: hexCell(1, 0, -1) },
      { id: "t_alpha", pos: hexCell(2, 0, -2) },
      { id: "t_charlie", pos: hexCell(0, 1, -1) },
      { id: "t_bravo", pos: hexCell(0, 2, -2) },
    ];
    const melter = () => mech({ id: "M", pos: hexCell(0, 0, 0), cur: { resources: { [MELTDOWN_RESOURCE]: 0 } } });

    const insertionOrder = arena(melter(), ...targets.map((t) => mech({ id: t.id, pos: t.pos })));
    const sortedOrder = arena(melter(), ...[...targets].sort((a, b) => (a.id < b.id ? -1 : 1)).map((t) => mech({ id: t.id, pos: t.pos })));

    // Precondition: the two states really do differ in key order and ONLY in key order.
    expect(Object.keys(insertionOrder.combatants)).not.toEqual(Object.keys(sortedOrder.combatants));
    expect([...Object.keys(insertionOrder.combatants)].sort()).toEqual([...Object.keys(sortedOrder.combatants)].sort());

    // Same seed on both runs: any divergence is the sweep's own iteration order, nothing else.
    const a = resolveMeltdownBlast({ state: insertionOrder, combatantId: "M", dice: seededDiceSource(4242) });
    const b = resolveMeltdownBlast({ state: sortedOrder, combatantId: "M", dice: seededDiceSource(4242) });

    expect(saveDraws(a.steps)).toHaveLength(targets.length);
    expect(saveDraws(a.steps)).toEqual(saveDraws(b.steps));
    expect(a.warnings).toEqual(b.warnings);
  });

  test("the sweep visits targets in sorted id order regardless of how they were added", () => {
    const s = arena(
      mech({ id: "M", pos: hexCell(0, 0, 0), cur: { resources: { [MELTDOWN_RESOURCE]: 0 } } }),
      mech({ id: "t_delta", pos: hexCell(1, 0, -1) }),
      mech({ id: "t_alpha", pos: hexCell(2, 0, -2) }),
      mech({ id: "t_charlie", pos: hexCell(0, 1, -1) }),
    );
    const r = resolveMeltdownBlast({ state: s, combatantId: "M", dice: seededDiceSource(7) });
    expect(saveDraws(r.steps).map((d) => d.actor)).toEqual(["t_alpha", "t_charlie", "t_delta"]);
  });
});
