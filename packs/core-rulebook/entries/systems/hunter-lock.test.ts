/**
 * Entry test — `ms_hunter_lock`, [rules text omitted]
 * the scene, your first successful ranged or melee attack against them each round deals +3 bonus
 * damage. You cannot choose a new target until your current target is destroyed or the scene
 * ends."
 *
 * Proves: (1) the shipped shape, (2) reachability via a real `equippedSystems` carrier, never
 * `pilotEffectIds`, (3) the quick action plants the mark, (4) a second activation is blocked while
 * the mark sits on a target still standing, and allowed once that target is Destroyed or the mark
 * is gone, (5) the ranged and melee on-hit clauses each fire +3 against a marked
 * target, (6) the shared 1/round cap composes across the two clauses (`t_crack_shot:2`'s
 * shared-key precedent), (7) an unmarked target draws no bonus, and (8) a second carrier gets no
 * bonus from the first carrier's mark.
 */
import { describe, expect, test } from "bun:test";
import { resourceCapKey, type Cell, type Combatant, type DamageStep, type ResolvedStep, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  verifyEntryCarrier,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, type CombatantFixtureOptions } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_hunter_lock";
const MARK = "Hunter Lock Mark";
/** The mark A's own action plants (`source` is the applying combatant, as the activation test shows). */
const MARKED_BY_A = { name: MARK, expiry: { kind: "scene" as const }, source: "A" };

const RANGED_WEAPON = {
  id: "mw_test_rifle",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  range: [{ kind: "range" as const, val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

const MELEE_WEAPON = {
  id: "mw_test_sword",
  name: "Test Sword",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  range: [{ kind: "threat" as const, val: 1 }],
  type: "Melee",
  ap: false,
  overkill: false,
  reliable: 0,
};

/** The Hunter Lock carrier — WHERE A SYSTEM REALLY LIVES: `equippedSystems`, never `pilotEffectIds`. */
function carrier(id: string, over: Partial<CombatantFixtureOptions> = {}): Combatant {
  return combatant(id, {
    equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Hunter Lock" }],
    ...over,
  });
}

function damageStepsOf(r: Resolved): DamageStep[] {
  return r.steps.filter((s): s is DamageStep => s.op === "damage");
}

describe("ms_hunter_lock — the mark-placing action + the shared-cap ranged/melee on-hit bonus", () => {
  const shipped = loadEntry(ENTITY_ID);
  const OVERLAY = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as the lock-gated action + the two ranged/melee on-hit clause-pairs", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          reach: "sensors",
          condition: {
            op: "not",
            pred: { op: "has_status", who: "self", status: MARK, source: { actor: "self" }, scope: "any_live" },
          },
          effect: [{ op: "add_status", status: MARK, until: { kind: "scene" }, target: "target" }],
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, ranged: true },
          condition: { op: "has_status", who: "target", status: MARK, source: { actor: "self" } },
          consumeResourceOnApply: { key: "ms_hunter_lock", max: 1 },
          effect: [{ op: "extra_damage", amount: 3, bonusDamage: true, target: "target" }],
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, weaponType: "Melee" },
          condition: { op: "has_status", who: "target", status: MARK, source: { actor: "self" } },
          consumeResourceOnApply: { key: "ms_hunter_lock", max: 1 },
          effect: [{ op: "extra_damage", amount: 3, bonusDamage: true, target: "target" }],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(carrier("A"), combatant("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const hacked = combatant("A", { pilotEffectIds: [ENTITY_ID] });
    const state = arena(hacked, combatant("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("the quick action: a first activation plants the scene-duration mark on the chosen target", () => {
    const state = arena(carrier("A"), combatant("B"));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(r.steps).toEqual([{ op: "status_add", target: "B", status: MARK, expiry: { kind: "scene" }, source: "A" }] satisfies ResolvedStep[]);
  });

  test("the lock: a second activation is blocked while A's mark sits on a target still standing, and allowed once that target is Destroyed or unmarked", () => {
    const retarget = (b: Combatant) => {
      const state = arena(carrier("A"), b, combatant("C"));
      const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "C" };
      return resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
    };
    const locked = retarget(combatant("B", { statuses: [MARKED_BY_A] }));
    expect(locked.steps).toEqual([]);
    expect(locked.warnings.some((w) => w.includes("condition unmet"))).toBe(true);
    const destroyed = retarget(combatant("B", { statuses: [MARKED_BY_A, { name: "Destroyed", expiry: { kind: "until_removed" } }] }));
    expect(destroyed.steps).toEqual([{ op: "status_add", target: "C", status: MARK, expiry: { kind: "scene" }, source: "A" }]);
    // Another carrier's mark on a live target does not lock A.
    expect(retarget(combatant("B", { statuses: [{ ...MARKED_BY_A, source: "Z" }] })).steps).toHaveLength(1);
  });

  test("RANGED on-hit: a hit against a MARKED target deals the base weapon damage PLUS a separate +3 flat bonus", () => {
    const state = arena(carrier("A", { weapons: [RANGED_WEAPON] }), combatant("B", { statuses: [MARKED_BY_A] }));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RANGED_WEAPON.id, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "authority", effects: { overlay: OVERLAY } }));
    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(2);
    expect(damages[0]).toMatchObject({ dtype: "kinetic", final: 3 });
    expect(damages[1]).toMatchObject({ dtype: "kinetic", final: 3 }); // the flat +3 bonus, its own damage step
    const hpDeltas = r.steps.filter((s) => s.op === "hp_delta");
    expect(hpDeltas).toEqual([
      { op: "hp_delta", target: "B", delta: -3 },
      { op: "hp_delta", target: "B", delta: -3 },
    ]);
  });

  test("MELEE on-hit (the weaponType:'Melee' arm, not the ranged arm): the SAME +3 flat bonus against a marked target", () => {
    const state = arena(carrier("A", { weapons: [MELEE_WEAPON] }), combatant("B", { statuses: [MARKED_BY_A] }));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: MELEE_WEAPON.id, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "authority", effects: { overlay: OVERLAY } }));
    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(2);
    expect(damages[1]).toMatchObject({ dtype: "kinetic", final: 3 });
  });

  test("SHARED 1/round cap: a ranged hit spends the cap; a LATER qualifying melee hit against the SAME marked target this round draws no bonus", () => {
    const marked = combatant("B", { statuses: [MARKED_BY_A] });
    // First: a ranged hit spends the shared `ms_hunter_lock` cap (pre-seed the consumed count,
    // mirroring the cap's own persisted-count convention rather than re-deriving room-layer state).
    const state1 = arena(carrier("A", { weapons: [RANGED_WEAPON] }), marked);
    const r1 = resolvedOrThrow(resolve({ state: state1, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RANGED_WEAPON.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(damageStepsOf(r1)).toHaveLength(2); // base + the ranged bonus fired

    // Second: the SAME round, a melee hit against the SAME marked target — the shared key is
    // now spent (simulate the room-layer persisted consume by seeding the counter at max).
    const state2 = arena(carrier("A", { weapons: [MELEE_WEAPON], resources: { "consume_cap:ms_hunter_lock": 1 } }), marked);
    const r2 = resolvedOrThrow(resolve({ state: state2, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: MELEE_WEAPON.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(damageStepsOf(r2)).toHaveLength(1); // base weapon damage only — the shared cap already spent
    expect(damageStepsOf(r2)[0]).toMatchObject({ dtype: "kinetic", final: 3 });
  });

  test("WHOSE MARK: a second Hunter Lock carrier attacking A's target draws no bonus — the gate reads the mark's source, not just its name", () => {
    const state = arena(carrier("A"), carrier("C", { weapons: [RANGED_WEAPON] }), combatant("B", { statuses: [MARKED_BY_A] }));
    const r = resolvedOrThrow(resolve({ state, intent: { type: "request_attack", attacker: "C", target: { kind: "unit", id: "B" }, weapon: RANGED_WEAPON.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(damageStepsOf(r)).toHaveLength(1);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("control: an UNMARKED target draws base weapon damage only — no bonus, no bonus damage step", () => {
    const state = arena(carrier("A", { weapons: [RANGED_WEAPON] }), combatant("B"));
    const r = resolvedOrThrow(resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RANGED_WEAPON.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(damageStepsOf(r)).toHaveLength(1);
    expect(damageStepsOf(r)[0]).toMatchObject({ dtype: "kinetic", final: 3 });
  });

  // ── RAW's area halving (Core p.67 BONUS DAMAGE sidebar; restated in COMBAT TERMINOLOGY,
  // p.78): "If an attack that targets more than one character deals bonus damage, the bonus
  // damage is halved." Hunter Lock's +3 IS bonus damage — RAW prints the words — so both
  // on-hit clauses carry `bonusDamage: true` and the engine halves them on an area fan-out.
  // The ranged/melee on-hit tests above are the un-halved single-target control (a plain
  // Range-10 rifle, no template at all): +3 lands whole there.
  describe("area halving — a Blast catching TWO marked characters", () => {
    /** The same 1d6-kinetic Rifle profile, but Blast 2 — the `ranged:true` arm still matches. */
    const BLAST_WEAPON: WeaponProfile = {
      id: "mw_test_blast_rifle",
      name: "Test Blast Rifle",
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
      range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
      ap: false,
      overkill: false,
      reliable: 0,
    };
    const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });
    const marked = (id: string, pos: Cell): Combatant =>
      combatant(id, { pos, statuses: [MARKED_BY_A] });

    /**
     * Every `damage` step attributed to a target, in step order — the fan-out emits one
     * contiguous run per caught target, and a `damage` step carries no `target` of its own, so
     * the enclosing `to_hit` is what says whose damage it is (`resolve.aoe.test.ts`'s own
     * attribution convention, mirrored).
     */
    function damageStepsFor(r: Resolved, target: string): DamageStep[] {
      const out: DamageStep[] = [];
      let seen = false;
      for (const step of r.steps) {
        if (step.op === "to_hit") seen = (step as ToHitStep).target === target;
        if (step.op === "damage" && seen) out.push(step as DamageStep);
      }
      return out;
    }

    /** A(0,0) fires at (5,5); V1 sits on the aim, V2 is Chebyshev 2 away — both inside Blast 2. */
    function twoCaught(over: Partial<CombatantFixtureOptions> = {}): ReturnType<typeof arena> {
      return arena(carrier("A", { weapons: [BLAST_WEAPON], pos: sq(0, 0), ...over }), marked("V1", sq(5, 5)), marked("V2", sq(7, 5)));
    }

    const blastAt55: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "cell", cell: { grid: "square", x: 5, y: 5 } },
      weapon: BLAST_WEAPON.id,
      accuracy: 0,
    };
    // The area spine's draw order, verified live: the shared pool's base 1d6, then its crit
    // extension 1d6, then per caught target a d20 to-hit. Hunter Lock's rider is FLAT (+3), so
    // it draws nothing of its own.
    const DICE = [3, 5, 12, 14] as const;

    test("the +3 lands HALVED (ceil(3/2) = 2) on BOTH characters the Blast catches, while the weapon's own damage stays whole", () => {
      const r = resolvedOrThrow(
        resolve({ state: twoCaught(), intent: blastAt55, input: diceInputSource(scriptedDiceSource([...DICE])), actorId: "authority", effects: { overlay: OVERLAY } }),
      );
      expect(r.steps.filter((s): s is ToHitStep => s.op === "to_hit").map((s) => s.target)).toEqual(["V1", "V2"]); // two characters targeted

      for (const v of ["V1", "V2"]) {
        const [weaponDamage, rider] = damageStepsFor(r, v);
        expect(weaponDamage).toMatchObject({ dtype: "kinetic", dice: [3], final: 3 }); // untouched
        // The rider: `bonus: 3` keeps the raw authored addend; the halving lands in
        // `preMitigation`/`final` only, exactly as the `half: true` save branch behaves.
        // Never assert on `dice`/`bonus` for the halved value.
        expect(rider).toMatchObject({ bonus: 3, preMitigation: 2, final: 2 });
      }
      expect(r.steps.filter((s) => s.op === "hp_delta")).toEqual([
        { op: "hp_delta", target: "V1", delta: -3 },
        { op: "hp_delta", target: "V1", delta: -2 },
        { op: "hp_delta", target: "V2", delta: -3 },
        { op: "hp_delta", target: "V2", delta: -2 },
      ]);
      // The 1/round cap spends ONCE for the whole Blast, not once per caught target
      // (`decisions/0173`): one use of Hunter Lock, one write against the one pre-call read the
      // test below pins. The room folds this field into the committed command
      // (`refereeIntent.ts`), which is why the counter is only ever driven from here.
      expect(r.resourceCapConsumeSteps).toEqual([
        { op: "resource_delta", target: "A", key: resourceCapKey("ms_hunter_lock"), delta: 1 },
      ]);
    });

    // DISCLOSED, and NOT what the plan predicted: the shared 1/round `ms_hunter_lock` cap does
    // NOT stop the rider firing on the second caught target. Every fire in one `resolve()` call
    // gates off the SAME pre-call persisted counter (the same read the two sibling clauses
    // already share, per the cap-coupling test above), so within one Blast the gate is either
    // open for every caught target or shut for every caught target.
    //
    // That shared read is half of a settled ruling: the area fan-out collects every
    // sub-resolution's spends and collapses them to one per (carrier, key) — one read that
    // authorises the fan-out produces one write (`decisions/0173`). The assertion added to
    // the halving test above is the write half; this test stays as the read half, unchanged.
    test("the SPENT cap shuts the rider off for EVERY caught target, not just one — the gate is one pre-call read, shared across the fan-out", () => {
      const r = resolvedOrThrow(
        resolve({
          state: twoCaught({ resources: { "consume_cap:ms_hunter_lock": 1 } }),
          intent: blastAt55,
          input: diceInputSource(scriptedDiceSource([...DICE])),
          actorId: "authority",
          effects: { overlay: OVERLAY },
        }),
      );
      for (const v of ["V1", "V2"]) {
        expect(damageStepsFor(r, v)).toHaveLength(1); // the weapon's own damage only
        expect(damageStepsFor(r, v)[0]).toMatchObject({ dice: [3], final: 3 });
      }
    });
  });

  test("control: the attack MISSES a marked target — no damage step at all, no bonus", () => {
    const state = arena(carrier("A", { weapons: [RANGED_WEAPON] }), combatant("B", { statuses: [MARKED_BY_A] }));
    const r = resolvedOrThrow(resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RANGED_WEAPON.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([1, 3])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(damageStepsOf(r)).toHaveLength(0);
  });
});
