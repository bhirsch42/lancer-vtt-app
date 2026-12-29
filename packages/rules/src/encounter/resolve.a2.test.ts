/**
 * Typed-damage + mitigation tests. Drives
 * `resolve` / `resolveBurnTick` with `scriptedDiceSource` against hand-computed
 * fixtures: each damage type, armor reduction, AP bypassing armor, resistance
 * halving (via the `mitigate` math), AP+resistance composition, overkill
 * reroll→heat-to-wielder, reliable-floor-on-miss, and burn tick at turn start.
 * Every recorded step round-trips through `applyResolved`, and undo restores prior
 * state (HP, heat, burn). Mech-vs-mech, the ratified v1 cut.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  emptyEncounter,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, resolveBurnTick, diceInputSource, type Resolved } from "./resolve";

// ── fixtures ──────────────────────────────────────────────────────────────────

const KINETIC_2D6: WeaponProfile = {
  id: "w_kinetic",
  name: "Kinetic 2d6",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function weaponed(over: Partial<WeaponProfile>): WeaponProfile {
  return { ...KINETIC_2D6, ...over };
}

/**
 * A mech with attackBonus 0 (so the d20 face *is* the to-hit total) and a single
 * frozen weapon. attackBonus 0 keeps the dice script readable: a d20 of `8` hits
 * evasion 8 exactly.
 */
function mech(
  id: string,
  over: Partial<Combatant["base"]> = {},
  weapons: WeaponProfile[] = [KINETIC_2D6],
): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons,
      allegiance: "pc",
      ...over,
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(attacker: Combatant, target: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [attacker, target]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  accuracy: 0,
  ...over,
});

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function dmgStep(r: Resolved): DamageStep {
  const d = r.steps.find((s) => s.op === "damage");
  if (!d || d.op !== "damage") throw new Error("no damage step");
  return d;
}

/** Resolve a hit: d20=8 (≥ evasion 8, attackBonus 0), then the scripted damage dice. */
function hit(state: EncounterState, damageDice: number[], over: Partial<RequestAttack> = {}) {
  return resolved(resolve({ state, intent: ATTACK(over), input: diceInputSource(scriptedDiceSource([8, ...damageDice])) }));
}

// ── 2.1 typed damage ──────────────────────────────────────────────────────────

describe("2.1 typed damage", () => {
  for (const type of ["kinetic", "energy", "explosive"] as const) {
    test(`${type} damage records its type and drops HP by the rolled total`, () => {
      const a = mech("A", {}, [weaponed({ damage: { count: 2, sides: 6, bonus: 0, type } })]);
      const state = arena(a, mech("B"));
      const r = hit(state, [3, 4]); // 3+4 = 7
      const d = dmgStep(r);
      expect(d.dtype).toBe(type);
      expect(d.dice).toEqual([3, 4]);
      expect(d.preMitigation).toBe(7);
      expect(d.final).toBe(7);
      const applied = unwrap(applyEncounter(state, r.command));
      expect(applied.state.combatants.B!.current.hp).toBe(13); // 20 - 7
    });
  }

  test("a flat damage bonus (1d3+3) is added to the dice total", () => {
    const a = mech("A", {}, [weaponed({ damage: { count: 1, sides: 3, bonus: 3, type: "energy" } })]);
    const state = arena(a, mech("B"));
    const r = hit(state, [2]); // 2 + 3 = 5
    const d = dmgStep(r);
    expect(d.bonus).toBe(3);
    expect(d.preMitigation).toBe(5);
    expect(d.final).toBe(5);
  });
});

// ── multi-profile weapon selection ────────────────────────────────────────────────

describe("D6 multi-profile weapon selection", () => {
  /** Assault-Cannon-shaped weapon: default Standard (kinetic 2d6) + a Spin-Up alternate (explosive 4d6, AP). */
  const ASSAULT_CANNON: WeaponProfile = {
    id: "mw_assault_cannon",
    name: "Assault Cannon (Standard)",
    damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    profiles: [
      {
        id: "mw_assault_cannon_spinup",
        name: "Assault Cannon (Spin-Up)",
        damage: { count: 4, sides: 6, bonus: 0, type: "explosive" },
        ap: true,
        overkill: false,
        reliable: 0,
      },
    ],
  };

  test("no profile selection resolves the weapon's DEFAULT profile (Standard)", () => {
    const a = mech("A", {}, [ASSAULT_CANNON]);
    const state = arena(a, mech("B"));
    const r = hit(state, [3, 4], { weapon: "mw_assault_cannon" }); // 2 dice
    const d = dmgStep(r);
    expect(d.dtype).toBe("kinetic");
    expect(d.dice).toEqual([3, 4]); // exactly 2 dice consumed
    expect(d.ap).toBe(false);
  });

  test("a recorded profile selection resolves the ALTERNATE profile (Spin-Up)", () => {
    const a = mech("A", { armor: 0 }, [ASSAULT_CANNON]);
    const state = arena(a, mech("B", { armor: 3 }));
    // Spin-Up is 4d6 explosive + AP, so armor 3 is bypassed.
    const r = hit(state, [2, 5, 1, 6], { weapon: "mw_assault_cannon", profile: "mw_assault_cannon_spinup" });
    const d = dmgStep(r);
    expect(d.dtype).toBe("explosive");
    expect(d.dice).toEqual([2, 5, 1, 6]); // 4 dice consumed
    expect(d.ap).toBe(true); // AP profile bypasses armor
    expect(d.armor).toBe(0); // armor 3 skipped by AP
    expect(d.preMitigation).toBe(14);
    expect(d.final).toBe(14);
  });

  test("an unknown profile id falls back to the default profile", () => {
    const a = mech("A", {}, [ASSAULT_CANNON]);
    const state = arena(a, mech("B"));
    const r = hit(state, [3, 4], { weapon: "mw_assault_cannon", profile: "no_such_profile" });
    const d = dmgStep(r);
    expect(d.dtype).toBe("kinetic"); // default
    expect(d.dice).toEqual([3, 4]);
  });
});

// ── 2.2 mitigation: armor / AP / resistance ──────────────────────────────────────

describe("2.2 mitigation", () => {
  test("armor subtracts flat from the damage total", () => {
    const state = arena(mech("A"), mech("B", { armor: 2 }));
    const r = hit(state, [3, 4]); // 7 - 2 armor = 5
    const d = dmgStep(r);
    expect(d.armor).toBe(2);
    expect(d.preMitigation).toBe(7);
    expect(d.final).toBe(5);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(15); // 20 - 5
  });

  test("AP ignores armor entirely (armor recorded as 0)", () => {
    const a = mech("A", {}, [weaponed({ ap: true })]);
    const state = arena(a, mech("B", { armor: 2 }));
    const r = hit(state, [3, 4]); // AP → armor 0 → full 7
    const d = dmgStep(r);
    expect(d.ap).toBe(true);
    expect(d.armor).toBe(0);
    expect(d.final).toBe(7);
  });

  test("armor never reduces below 0", () => {
    const state = arena(mech("A"), mech("B", { armor: 4 }));
    const r = hit(state, [1, 1]); // 2 - 4 armor → floored at 0
    expect(dmgStep(r).final).toBe(0);
    // No hp_delta when nothing changes.
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(false);
  });
});

// ── 2.3 overkill (reroll 1s → heat to wielder) ────────────────────────────────────

describe("2.3 overkill", () => {
  test("overkill rerolls 1s, deals heat to the WIELDER, and sums settled faces", () => {
    const a = mech("A", {}, [
      weaponed({ overkill: true, damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" } }),
    ]);
    const state = arena(a, mech("B"));
    // d20=8 hit; then two overkill dice: first rolls 1→1→4 (2 rerolls), second rolls 5.
    // settled faces [4, 5] = 9 damage; heat to wielder = 2 rerolls.
    const r = resolved(
      resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 1, 1, 4, 5])) }),
    );
    const d = dmgStep(r);
    expect(d.dice).toEqual([4, 5]);
    expect(d.final).toBe(9);
    const heatStep = r.steps.find((s) => s.op === "heat_delta");
    expect(heatStep).toMatchObject({ op: "heat_delta", target: "A", delta: 2 });

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(11); // 20 - 9
    expect(applied.state.combatants.A!.current.heat).toBe(2); // wielder took heat

    // Undo restores BOTH HP and heat.
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(state);
  });

  test("overkill on a crit doubles the pool, keeps the better half, heat counts every reroll", () => {
    const a = mech("A", {}, [
      weaponed({ overkill: true, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" } }),
    ]);
    const state = arena(a, mech("B"));
    // d20=20 → crit. count 1 → crit pool 2 overkill dice:
    //   die1: 1→5 (1 reroll), die2: 6 (0 rerolls). settled [5,6], keep 1 highest → [6].
    //   heat = 1 reroll (counts even though that die was dropped by keep-highest).
    const r = resolved(
      resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([20, 1, 5, 6])) }),
    );
    const d = dmgStep(r);
    expect(d.crit).toBe(true);
    expect(d.dice).toEqual([6]);
    expect(d.final).toBe(6);
    expect(r.steps.find((s) => s.op === "heat_delta")).toMatchObject({ target: "A", delta: 1 });
  });

  test("overkill heat clamps to the wielder's heat cap and records the effective delta", () => {
    const a = mech("A", { maxHeat: 1 }, [weaponed({ overkill: true })]);
    a.current.heat = 0;
    const state = arena(a, mech("B"));
    // one die: 1→1→4 (2 rerolls) so heat would be 2, but cap is 1 → effective +1.
    const a1 = mech("A", { maxHeat: 1 }, [
      weaponed({ overkill: true, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" } }),
    ]);
    const s2 = arena(a1, mech("B"));
    const r = resolved(resolve({ state: s2, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 1, 1, 4])) }));
    const heatStep = r.steps.find((s) => s.op === "heat_delta");
    expect(heatStep).toMatchObject({ delta: 1 }); // clamped to cap
    const applied = unwrap(applyEncounter(s2, r.command));
    expect(applied.state.combatants.A!.current.heat).toBe(1);
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(s2);
  });
});

// ── Heat (Self) (`tg_heat_self {N}`, RAW Core pp.104–106) ─────────────────────────────────

describe("Heat (Self) — a weapon that damages its OWN wielder every time it fires", () => {
  test("a HIT deals selfHeat to the wielder, cascading into the A3 heat table like Overkill's heat", () => {
    const a = mech("A", {}, [weaponed({ selfHeat: 3 })]);
    const state = arena(a, mech("B"));
    // d20=8 hit, damage dice [2,3] (kinetic 2d6) — selfHeat has no die of its own, it's a flat cost.
    const r = hit(state, [2, 3]);
    const heatStep = r.steps.find((s) => s.op === "heat_delta");
    expect(heatStep).toMatchObject({ op: "heat_delta", target: "A", delta: 3 });
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.A!.current.heat).toBe(3); // wielder took the self-heat
    expect(applied.state.combatants.B!.current.hp).toBe(15); // 20 - 5 (2+3), unaffected by self-heat
    // Undo restores both HP and heat.
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(state);
  });

  test("a MISS still deals selfHeat — UNCONDITIONAL on hit/miss, unlike Overkill", () => {
    const a = mech("A", {}, [weaponed({ selfHeat: 2 })]);
    const state = arena(a, mech("B"));
    // d20=1 (attackBonus 0) → total 1 < evasion 8 → MISS. No damage dice drawn, but the
    // self-heat die-free cost still lands.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])) }));
    const toHit = r.steps.find((s) => s.op === "to_hit");
    expect(toHit).toMatchObject({ result: "miss" });
    const heatStep = r.steps.find((s) => s.op === "heat_delta");
    expect(heatStep).toMatchObject({ op: "heat_delta", target: "A", delta: 2 });
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.A!.current.heat).toBe(2);
    expect(applied.state.combatants.B!.current.hp).toBe(20); // the miss dealt no damage
  });

  test("selfHeat clamps to the wielder's heat cap and records the effective delta, exactly like Overkill's heat", () => {
    // maxHeat 1, selfHeat 5 → would be 5 but clamps to the cap → effective +1 (this
    // fixture file's `mech()` sets no `maxStress`, so `resolveHeatCascade` takes its
    // plain-clamp branch — the SAME shape the "overkill heat clamps..." test above uses).
    const a = mech("A", { maxHeat: 1 }, [weaponed({ selfHeat: 5 })]);
    const state = arena(a, mech("B"));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])) }));
    const heatStep = r.steps.find((s) => s.op === "heat_delta");
    expect(heatStep).toMatchObject({ delta: 1 }); // clamped to cap
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.A!.current.heat).toBe(1);
  });

  test("a weapon with NO selfHeat tag is unaffected — no heat_delta at all (the common case)", () => {
    const state = arena(mech("A"), mech("B")); // KINETIC_2D6 default — no selfHeat
    const r = hit(state, [2, 3]);
    expect(r.steps.some((s) => s.op === "heat_delta")).toBe(false);
  });

  test("selfHeat + Overkill BOTH fire (independent mechanisms) and their heat adds up", () => {
    const a = mech("A", {}, [weaponed({ selfHeat: 1, overkill: true, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" } })]);
    const state = arena(a, mech("B"));
    // d20=8 hit; overkill die: 1→1→4 (2 rerolls → 2 heat). selfHeat adds a flat 1. Total heat = 3.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 1, 1, 4])) }));
    const heatStep = r.steps.find((s) => s.op === "heat_delta");
    expect(heatStep).toMatchObject({ delta: 3 });
  });
});

// ── 2.3 reliable (floor on miss) ──────────────────────────────────────────────────

describe("2.3 reliable", () => {
  test("a miss with Reliable N still deals N damage (mitigated)", () => {
    const a = mech("A", {}, [weaponed({ reliable: 2 })]);
    const state = arena(a, mech("B"));
    // d20=1 → total 1 < evasion 8 → miss. No damage dice rolled (reliable is a fixed floor).
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])) }));
    const toHit = r.steps.find((s) => s.op === "to_hit");
    expect(toHit).toMatchObject({ result: "miss" });
    const d = dmgStep(r);
    expect(d.dice).toEqual([]);
    expect(d.preMitigation).toBe(2);
    expect(d.final).toBe(2);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(18); // 20 - 2
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(state);
  });

  test("Reliable floor is mitigated by armor too", () => {
    const a = mech("A", {}, [weaponed({ reliable: 2 })]);
    const state = arena(a, mech("B", { armor: 1 }));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])) }));
    expect(dmgStep(r).final).toBe(1); // 2 - 1 armor
  });

  test("Reliable AP floor ignores armor", () => {
    const a = mech("A", {}, [weaponed({ reliable: 3, ap: true })]);
    const state = arena(a, mech("B", { armor: 2 }));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])) }));
    expect(dmgStep(r).final).toBe(3);
  });

  test("a non-reliable miss still produces only a to_hit (no damage step)", () => {
    const state = arena(mech("A"), mech("B"));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])) }));
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit"]);
  });
});

// ── 2.3 burn ──────────────────────────────────────────────────────────────────────

describe("2.3 burn", () => {
  test("burn damage ignores armor, is dealt immediately, and is marked", () => {
    const a = mech("A", {}, [
      weaponed({ damage: { count: 1, sides: 6, bonus: 0, type: "burn" } }),
    ]);
    const state = arena(a, mech("B", { armor: 2 }));
    const r = hit(state, [4]); // burn ignores armor → 4 dealt + 4 marked
    const d = dmgStep(r);
    expect(d.dtype).toBe("burn");
    expect(d.armor).toBe(0); // burn ignores armor
    expect(d.final).toBe(4);
    const burnStep = r.steps.find((s) => s.op === "burn_set");
    expect(burnStep).toMatchObject({ op: "burn_set", target: "B", burn: 4, prev: 0 });

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(16); // immediate 4
    expect(applied.state.combatants.B!.current.burn).toBe(4); // marked
  });

  test("burn from a second source adds to the mark", () => {
    const a = mech("A", {}, [weaponed({ damage: { count: 1, sides: 6, bonus: 0, type: "burn" } })]);
    let state = arena(a, mech("B"));
    state = unwrap(applyEncounter(state, hit(state, [3]).command)).state; // mark 3
    const r2 = hit(state, [2]); // adds to existing 3
    const burnStep = r2.steps.find((s) => s.op === "burn_set");
    expect(burnStep).toMatchObject({ burn: 5, prev: 3 });
  });

  test("A6 burn tick — ENGINEERING save FAILS: deals marked burn, mark PERSISTS", () => {
    // save 0 → d20 1 + 0 = 1 < DC 10 → fail.
    const b = mech("B");
    b.current.burn = 5;
    b.current.hp = 20;
    const state = arena(mech("A"), b);
    const tick = resolveBurnTick({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([1])) });
    expect(tick).not.toBeNull();
    // The recorded steps: a `save` (engineering, fail) + the burn damage hp_delta. No
    // burn_set — the mark persists on a fail.
    const save = tick!.steps.find((s) => s.op === "save");
    expect(save).toMatchObject({ op: "save", against: "engineering", dc: 10, result: "fail" });
    expect(tick!.steps.some((s) => s.op === "burn_set")).toBe(false);
    const applied = unwrap(applyEncounter(state, tick!.command));
    expect(applied.state.combatants.B!.current.hp).toBe(15); // 20 - 5
    expect(applied.state.combatants.B!.current.burn).toBe(5); // PERSISTS on a fail

    // Undo restores HP (the mark never changed).
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state.combatants.B!.current.hp).toBe(20);
    expect(undone.state.combatants.B!.current.burn).toBe(5);
    expect(undone.state).toEqual(state);
  });

  test("A6 burn tick — ENGINEERING save PASSES: clears the mark, NO damage", () => {
    // RE-DERIVED for `decisions/0163`: the burn tick reads ENGINEERING, the axis it names.
    // ENGINEERING 10 → d20 1 + 10 = 11 ≥ DC 10 → pass.
    const b = mech("B", { engineering: 10 });
    b.current.burn = 5;
    b.current.hp = 20;
    const state = arena(mech("A"), b);
    const tick = resolveBurnTick({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([1])) });
    expect(tick).not.toBeNull();
    const save = tick!.steps.find((s) => s.op === "save");
    expect(save).toMatchObject({ op: "save", against: "engineering", dc: 10, result: "pass" });
    // A pass clears the mark (burn_set 0) and deals NO damage (no hp_delta).
    expect(tick!.steps.some((s) => s.op === "hp_delta")).toBe(false);
    const burnStep = tick!.steps.find((s) => s.op === "burn_set");
    expect(burnStep).toMatchObject({ op: "burn_set", burn: 0, prev: 5 });
    const applied = unwrap(applyEncounter(state, tick!.command));
    expect(applied.state.combatants.B!.current.hp).toBe(20); // no damage
    expect(applied.state.combatants.B!.current.burn).toBe(0); // cleared

    // Undo restores the burn mark.
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state.combatants.B!.current.burn).toBe(5);
    expect(undone.state).toEqual(state);
  });

  test("burn tick on a combatant with no marked burn is null (nothing to tick)", () => {
    const state = arena(mech("A"), mech("B"));
    expect(resolveBurnTick({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([])) })).toBeNull();
  });
});

// ── the shared ×0.5 damage-scaling op ────────────────────────────────────────────────
// `RequestAttack.damageScale` — Covering Fire's RAW "half damage, Heat, or Burn"
// (`t_heavy_gunner:1`). This suite pins the resolve/damageApply.ts application ONLY — the field is set
// directly on the intent here, exactly as if the room had already stamped it; the
// server-stamp/room-gate itself is proven at the room-level integration seam
// (`backend/src/encounterRoom.reactionDamageScale.test.ts`).

describe("the shared ×0.5 damage-scaling op (RequestAttack.damageScale)", () => {
  test("damageScale: 'half' halves a hit's kinetic damage total, rounded UP (Golden Rule II)", () => {
    const state = arena(mech("A"), mech("B"));
    // 2d6 [3,4] = 7 total; halved rounded up = ceil(7/2) = 4.
    const r = hit(state, [3, 4], { damageScale: "half" });
    const d = dmgStep(r);
    expect(d.preMitigation).toBe(7);
    expect(d.final).toBe(4);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(16); // 20 - 4
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(state);
  });

  test("halves BEFORE Armor (Core p.67 step 1, R4): 10 kinetic at half vs Armor 2 lands 3, not (10 − 2) / 2 = 4", () => {
    const a = mech("A", {}, [weaponed({ damage: { count: 0, sides: 0, bonus: 10, type: "kinetic" } })]);
    const state = arena(a, mech("B", { armor: 2 }));
    const r = resolved(resolve({ state, intent: ATTACK({ damageScale: "half" }), input: diceInputSource(scriptedDiceSource([8])) }));
    expect(dmgStep(r)).toMatchObject({ preMitigation: 10, armor: 2, final: 3 });
    expect(unwrap(applyEncounter(state, r.command)).state.combatants.B!.current.hp).toBe(17);
  });

  test("no damageScale (absent) leaves an ordinary attack fully unaffected — the v1 default", () => {
    const state = arena(mech("A"), mech("B"));
    const r = hit(state, [3, 4]); // no damageScale field at all
    expect(dmgStep(r).final).toBe(7); // unhalved
  });

  test("a reaction attack with NO damageScale stamped is unaffected — `reaction: true` alone never halves", () => {
    // Mirrors a plain manual/built-in Overwatch reaction the room did NOT recognize as a
    // Covering-Fire-granted shot: `reaction: true` is necessary but not sufficient — only a
    // server-set `damageScale` triggers the halve (the room gate proof lives at the room seam).
    const state = arena(mech("A"), mech("B"));
    const r = hit(state, [3, 4], { reaction: true });
    expect(dmgStep(r).final).toBe(7);
  });

  test("halves a heat-typed weapon's Heat delta dealt TO THE TARGET, rounded up", () => {
    const a = mech(
      "A",
      {},
      [
        {
          id: "w_heat",
          name: "Heat Gun",
          damage: { count: 0, sides: 0, bonus: 5, type: "heat" },
          ap: false,
          overkill: false,
          reliable: 0,
        },
      ],
    );
    const state = arena(a, mech("B"));
    // Flat bonus weapon draws no damage dice — only the d20 to-hit.
    const r = resolved(resolve({ state, intent: ATTACK({ damageScale: "half" }), input: diceInputSource(scriptedDiceSource([8])) }));
    const d = dmgStep(r);
    expect(d.dtype).toBe("heat");
    expect(d.preMitigation).toBe(5);
    expect(d.final).toBe(3); // ceil(5/2)
    const heatStep = r.steps.find((s) => s.op === "heat_delta");
    expect(heatStep).toMatchObject({ op: "heat_delta", target: "B", delta: 3 });
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(false); // heat never touches HP.
  });

  test("halves a burn-typed weapon's Burn delta, rounded up — the SAME halved value lands on both the immediate HP hit AND the mark", () => {
    const a = mech("A", {}, [weaponed({ damage: { count: 1, sides: 6, bonus: 0, type: "burn" } })]);
    const state = arena(a, mech("B"));
    const r = hit(state, [5], { damageScale: "half" }); // 5 burn → ceil(5/2) = 3
    const d = dmgStep(r);
    expect(d.dtype).toBe("burn");
    expect(d.preMitigation).toBe(5);
    expect(d.final).toBe(3);
    const burnStep = r.steps.find((s) => s.op === "burn_set");
    expect(burnStep).toMatchObject({ op: "burn_set", target: "B", burn: 3, prev: 0 });
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(17); // 20 - 3 (the same halved 3, dealt now)
    expect(applied.state.combatants.B!.current.burn).toBe(3); // marked at the SAME halved value
  });

  test("each damage instance halves INDEPENDENTLY, each with its own round-up — a kinetic primary + a differently-typed burn rider", () => {
    const a = mech("A", {}, [
      {
        id: "w_primary_rider",
        name: "Twin Cannon",
        damage: { count: 0, sides: 0, bonus: 5, type: "kinetic" }, // ceil(5/2) = 3
        riders: [{ count: 0, sides: 0, bonus: 3, type: "burn" }], // ceil(3/2) = 2
        ap: false,
        overkill: false,
        reliable: 0,
      },
    ]);
    const state = arena(a, mech("B"));
    const r = resolved(resolve({ state, intent: ATTACK({ damageScale: "half" }), input: diceInputSource(scriptedDiceSource([8])) }));
    const dmg = r.steps.filter((s): s is DamageStep => s.op === "damage");
    expect(dmg).toHaveLength(2);
    expect(dmg[0]).toMatchObject({ dtype: "kinetic", preMitigation: 5, final: 3 });
    expect(dmg[1]).toMatchObject({ dtype: "burn", preMitigation: 3, final: 2 });
  });

  test("composes with Reliable: the miss-floor damage is halved too, rounded up", () => {
    const a = mech("A", {}, [weaponed({ reliable: 3 })]);
    const state = arena(a, mech("B")); // no armor
    // d20=1 → miss; Reliable floor 3, unmitigated (no armor) → final 3 without the scale; halved
    // → ceil(3/2) = 2.
    const r = resolved(resolve({ state, intent: ATTACK({ damageScale: "half" }), input: diceInputSource(scriptedDiceSource([1])) }));
    const toHit = r.steps.find((s) => s.op === "to_hit");
    expect(toHit).toMatchObject({ result: "miss" });
    expect(dmgStep(r).final).toBe(2);
  });

  test("composes with crit + Overkill: halves the SETTLED post-crit/Overkill total, rounded up — the wielder's OWN reroll heat is untouched (a self-cost, not damage/Heat/Burn dealt to the target)", () => {
    const a = mech("A", {}, [
      weaponed({ overkill: true, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" } }),
    ]);
    const state = arena(a, mech("B"));
    // Same script as "overkill on a crit doubles the pool" above: d20=20 crit, count 1 → crit
    // pool of 2 overkill dice: die1 1→5 (1 reroll), die2 6 (0 rerolls); settled [5,6], keep 1
    // highest → [6] → final 6 without the scale; halved → ceil(6/2) = 3.
    const r = resolved(
      resolve({ state, intent: ATTACK({ damageScale: "half" }), input: diceInputSource(scriptedDiceSource([20, 1, 5, 6])) }),
    );
    const d = dmgStep(r);
    expect(d.crit).toBe(true);
    expect(d.dice).toEqual([6]); // the settled dice are recorded unhalved — only `final` scales.
    expect(d.final).toBe(3);
    // Overkill's reroll-driven heat lands on the WIELDER regardless of damageScale — it's the
    // cost of firing an Overkill weapon, not part of what this attack deals to the target.
    expect(r.steps.find((s) => s.op === "heat_delta")).toMatchObject({ target: "A", delta: 1 });
  });
});

// ── replay + round-trip across all A2 paths ───────────────────────────────────────

describe("A2 draw-and-record: replay + undo round-trip", () => {
  test("a typed+armored hit replays rules-free to the same HP", () => {
    const state = arena(mech("A"), mech("B", { armor: 1 }));
    const r = hit(state, [3, 4]); // 7 - 1 = 6
    const applied = unwrap(applyEncounter(state, r.command));
    const replayed = applyResolved(state, r.steps);
    expect(replayed).toEqual(applied.state);
    expect(replayed.combatants.B!.current.hp).toBe(14);
  });

  test("a crit doubles the dice pool (keep higher half) and mitigates", () => {
    const state = arena(mech("A"), mech("B", { armor: 1 }));
    // d20=20 → crit. 2d6 doubled = 4 dice [1,6,2,5], keep 2 highest [6,5]=11, -1 armor = 10.
    const r = resolved(
      resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([20, 1, 6, 2, 5])) }),
    );
    const d = dmgStep(r);
    expect(d.crit).toBe(true);
    expect(d.dice).toEqual([6, 5]);
    expect(d.preMitigation).toBe(11);
    expect(d.final).toBe(10);
  });
});

// ── per-weapon to-hit preference ──────────────────────────────────────────────────

describe("per-weapon attackBonus preference (npc-spawn-loadout)", () => {
  function toHitStep(r: Resolved) {
    const s = r.steps.find((x) => x.op === "to_hit");
    if (!s || s.op !== "to_hit") throw new Error("no to_hit step");
    return s;
  }

  test("an NPC weapon's frozen attackBonus is added to the d20 and overrides the base bonus", () => {
    // attacker base attackBonus 0 (NPC stat block carries none); the WEAPON carries +3
    // (a tier-resolved NPC attack_bonus). d20=5: base-only would be 5 < evasion 8 = MISS;
    // the weapon's +3 makes 8 ≥ 8 = HIT — so the preference is load-bearing here.
    const weapon = weaponed({ id: "npc_launcher", attackBonus: 3 });
    const a = mech("A", { attackBonus: 0 }, [weapon]);
    const state = arena(a, mech("B")); // evasion 8
    const r = resolved(
      resolve({ state, intent: ATTACK({ weapon: "npc_launcher" }), input: diceInputSource(scriptedDiceSource([5, 3, 4])) }),
    );
    const t = toHitStep(r);
    expect(t.bonus).toBe(3); // the weapon's bonus, not the base 0
    expect(t.total).toBe(8); // d20 5 + 3
    expect(t.result).toBe("hit");
  });

  test("a weapon with no attackBonus falls back to the attacker's base bonus (a mech's Grit)", () => {
    // KINETIC_2D6 carries no per-weapon bonus; base attackBonus 2. d20=6 → 6+2=8 = HIT.
    // A regression that read only `weapon.attackBonus ?? 0` would total 6 < 8 = MISS.
    const a = mech("A", { attackBonus: 2 }, [KINETIC_2D6]);
    const state = arena(a, mech("B"));
    const r = resolved(
      resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([6, 3, 4])) }),
    );
    const t = toHitStep(r);
    expect(t.bonus).toBe(2);
    expect(t.total).toBe(8);
    expect(t.result).toBe("hit");
  });

  test("a flat-damage weapon ({count:0, sides:0, bonus:N}) deals exactly N and rolls no dice", () => {
    // An NPC weapon's frozen per-tier damage is flat (no dice). The damage roller must NOT
    // be handed a 0-sided descriptor (it throws); the bonus IS the damage.
    const flat = weaponed({ id: "npc_flat", damage: { count: 0, sides: 0, bonus: 4, type: "explosive" }, attackBonus: 1 });
    const a = mech("A", { attackBonus: 0 }, [flat]);
    const state = arena(a, mech("B")); // evasion 8, armor 0
    // d20=15 + weapon +1 = 16 ≥ 8 → HIT. NO damage dice are drawn (only the d20 in the stream).
    const r = resolved(
      resolve({ state, intent: ATTACK({ weapon: "npc_flat" }), input: diceInputSource(scriptedDiceSource([15])) }),
    );
    const d = dmgStep(r);
    expect(d.dice).toEqual([]); // no dice rolled
    expect(d.bonus).toBe(4);
    expect(d.preMitigation).toBe(4);
    expect(d.final).toBe(4); // armor 0
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(16); // 20 - 4
  });
});
