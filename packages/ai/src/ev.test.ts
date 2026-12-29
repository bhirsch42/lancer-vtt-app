/**
 * `evaluateAttackEv` proofs. Three tiers:
 *   1. An **engine-fidelity** brute-force cross-check — enumerates the FULL d20 x damage-die
 *      space through the REAL `resolve()` engine (`@lancer-vtt/rules`, `scriptedDiceSource`) and
 *      asserts the closed form matches its exact average, proving the composition (not just the
 *      pure math already proven in `probability.test.ts`) is engine-faithful.
 *   2. Fixture wiring checks for cover, Smart and Invisible, plus the deterministic damage
 *      pipeline (AP, Resistance, Reliable).
 *   3. **The differential guard** (`evaluateAttackEv / toHitInputsFor — overlay-modifier
 *      fold agrees with the real referee`): for each folded modifier (Braced, Impaired,
 *      Lock On, Stunned, Exposed), drives the REAL `resolve()` over the SAME state (`effects: {}`
 *      opts into the SEED_OVERLAY fold) and asserts `toHitInputsFor`'s own netAcc/defense/bonus —
 *      or, for Exposed, `evaluateAttackEv`'s damage output — agrees with what the referee's own
 *      `to_hit`/`damage` step actually recorded. **This is what keeps `ev.ts`'s analytic fold
 *      from silently drifting from the referee** — an unfolded `Braced` once accounted for 42% of
 *      the search's chance-node degrades.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hasStatus,
  INVISIBLE_STATUS,
  squareCell,
  type AreaEffect,
  type Combatant,
  type EncounterState,
  type ResolvedStep,
  type WeaponProfile,
  customTerrainCell,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { diceInputSource, resolve, scriptedDiceSource } from "@lancer-vtt/rules";
import { evaluateAttackEv, toHitInputsFor } from "./ev";

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = squareCell(0, 0)): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

const RIFLE: WeaponProfile = {
  id: "rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

describe("evaluateAttackEv — engine-fidelity brute force (real resolve(), no cover/overlay)", () => {
  /**
   * `resolve()`'s exact dice-consumption contract (verified against a live trace): one d20
   * draw, then — on a CRIT (`total >= 20`, `resolve/damage.ts`'s `rollInstanceDice`) — the primary
   * damage instance draws `2 * count` dice and keeps the top `count` (crit's own doubled pool);
   * a plain hit draws exactly `count`. So a faithful brute-force enumeration must weight a crit
   * d20 by 6^2 damage-die outcomes and a plain-hit d20 by 6^1 — never a flat `[d20, dmg]` pair
   * (that under-scripts every crit branch, which is exactly what an earlier version of this test
   * caught: `scriptedDiceSource` throws "exhausted" the moment a crit tries to draw its second die).
   */
  function bruteForceAttack(args: { state: EncounterState; attackIntent: RequestAttack; bonus: number; defense: number }): { pHit: number; pCrit: number; expectedDamage: number } {
    const { state, attackIntent, bonus, defense } = args;
    // Common denominator: 36 equally-weighted "slots" per d20 face (20*36 = 720 total) — a miss
    // fills all 36 with damage 0, a plain hit's 6 damage-die outcomes each fill 6 slots, a crit's
    // 36 (d1,d2) outcomes each fill exactly 1 (its own natural weight, since `resolve()` keeps
    // `max(d1,d2)` internally). This makes every d20 face contribute identically (1/20) regardless
    // of how many raw dice its branch happened to draw.
    const SLOTS = 36;
    let hits = 0;
    let crits = 0;
    let totalDamage = 0;
    for (let d20 = 1; d20 <= 20; d20++) {
      const total = d20 + bonus;
      const isHit = total >= defense;
      const isCrit = isHit && total >= 20;
      if (isHit) hits += SLOTS;
      if (isCrit) crits += SLOTS;
      if (!isHit) continue; // damage is 0 for every one of its 36 slots — nothing to add.
      const combos = isCrit ? [1, 2, 3, 4, 5, 6].flatMap((d1) => [1, 2, 3, 4, 5, 6].map((d2) => [d1, d2])) : [1, 2, 3, 4, 5, 6].map((d) => [d]);
      const slotsPerCombo = SLOTS / combos.length; // 1 for a 36-combo crit, 6 for a 6-combo plain hit
      for (const dmg of combos) {
        const r = resolve({ state, intent: attackIntent, input: diceInputSource(scriptedDiceSource([d20, ...dmg])) });
        if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
        const dealt = -r.steps.filter((s) => s.op === "hp_delta" && s.target === "B").reduce((sum, s) => sum + (s.op === "hp_delta" ? s.delta : 0), 0);
        totalDamage += dealt * slotsPerCombo;
      }
    }
    const denom = 20 * SLOTS;
    return { pHit: hits / denom, pCrit: crits / denom, expectedDamage: totalDamage / denom };
  }

  test("bonus +2 vs evasion 8, 1d6 kinetic, no armor: pHit/pCrit/E[damage] match the full resolve() enumeration", () => {
    const attacker = mech("A", {}, squareCell(0, 0));
    const target = mech("B", { armor: 0 }, squareCell(3, 0));
    const state = arena(attacker, target);
    const attackIntent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0 };

    const bruteForce = bruteForceAttack({ state, attackIntent, bonus: 2, defense: 8 });
    const ev = evaluateAttackEv({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });

    expect(ev.pHit).toBeCloseTo(bruteForce.pHit, 9);
    expect(ev.pCrit).toBeCloseTo(bruteForce.pCrit, 9);
    expect(ev.expectedDamage).toBeCloseTo(bruteForce.expectedDamage, 9);
  });

  test("armor 2 mitigates: E[damage] matches the brute-force enumeration with armor subtracted", () => {
    const attacker = mech("A", {}, squareCell(0, 0));
    const target = mech("B", { armor: 2 }, squareCell(3, 0));
    const state = arena(attacker, target);
    const attackIntent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0 };

    const bruteForce = bruteForceAttack({ state, attackIntent, bonus: 2, defense: 8 });
    const ev = evaluateAttackEv({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });
    expect(ev.expectedDamage).toBeCloseTo(bruteForce.expectedDamage, 9);
  });
});

describe("evaluateAttackEv — Smart (defense swap to E-DEFENSE)", () => {
  test("a Smart weapon rolls vs E-DEFENSE, not Evasion", () => {
    const attacker = mech("A", {}, squareCell(0, 0));
    const target = mech("B", { evasion: 30, edef: 5 }, squareCell(3, 0));
    const state = arena(attacker, target);
    const smartRifle: WeaponProfile = { ...RIFLE, smart: true };
    const evSmart = evaluateAttackEv({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: smartRifle, weaponRef: "rifle" });
    const evPlain = evaluateAttackEv({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });
    // Evasion 30 is unbeatable (max total 20+2=22) — a plain attack never hits; E-DEFENSE 5 is
    // trivial — Smart swaps the defense stat and must land almost every time.
    expect(evPlain.pHit).toBe(0);
    expect(evSmart.pHit).toBeCloseTo(0.9, 9); // bonus 2 vs edef 5: hits on d20 >= 3, 18/20
  });
});

describe("evaluateAttackEv — Invisible (pre-roll 50% miss chance)", () => {
  test("an Invisible target halves pHit/pCrit relative to the same fight without it", () => {
    const attacker = mech("A", {}, squareCell(0, 0));
    const visibleTarget = mech("B", {}, squareCell(3, 0));
    const invisibleTarget: Combatant = { ...mech("B", {}, squareCell(3, 0)), statuses: [{ name: INVISIBLE_STATUS, expiry: { kind: "until_removed" } }] };
    expect(hasStatus(invisibleTarget.statuses, INVISIBLE_STATUS)).toBe(true);

    const baseState = arena(attacker, visibleTarget);
    const invisState = arena(attacker, invisibleTarget);

    const baseline = evaluateAttackEv({ state: baseState, attacker: baseState.combatants["A"]!, target: baseState.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });
    const invisible = evaluateAttackEv({ state: invisState, attacker: invisState.combatants["A"]!, target: invisState.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });

    expect(invisible.pHit).toBeCloseTo(baseline.pHit * 0.5, 9);
    expect(invisible.pCrit).toBeCloseTo(baseline.pCrit * 0.5, 9);
  });
});

describe("evaluateAttackEv — cover fold", () => {
  // Mirrors `resolve.cover.test.ts`'s own fixture: attacker(0,0), target(2,0), a cover cell at
  // (1,0) — ADJACENT to the target, which is RAW's hard-cover-degree clause (`resolve.cover.test.ts`:
  // "adjacent to B(2,0) — RAW's hard-cover adjacency clause"; a non-adjacent cover cell degrades
  // to soft even if authored `cover: "hard"`).
  function withCover(cover: "soft" | "hard"): EncounterState {
    const state = arena(mech("A", {}, squareCell(0, 0)), mech("B", {}, squareCell(2, 0)));
    return unwrap(applyEncounter(state, { type: "set_terrain", actorId: "gm", cell: squareCell(1, 0), terrain: customTerrainCell({ cover }) })).state;
  }

  test("hard cover (adjacent to the target) reduces pHit vs the same fight with none", () => {
    const open = arena(mech("A", {}, squareCell(0, 0)), mech("B", {}, squareCell(2, 0)));
    const covered = withCover("hard");

    const evOpen = evaluateAttackEv({ state: open, attacker: open.combatants["A"]!, target: open.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });
    const evCovered = evaluateAttackEv({ state: covered, attacker: covered.combatants["A"]!, target: covered.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });

    expect(evCovered.cover).toBe("hard");
    expect(evOpen.cover).toBe("none");
    expect(evCovered.pHit).toBeLessThan(evOpen.pHit);
  });

  test("soft cover reduces pHit less than hard cover", () => {
    const soft = withCover("soft");
    const hard = withCover("hard");
    const evSoft = evaluateAttackEv({ state: soft, attacker: soft.combatants["A"]!, target: soft.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });
    const evHard = evaluateAttackEv({ state: hard, attacker: hard.combatants["A"]!, target: hard.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });
    expect(evSoft.cover).toBe("soft");
    expect(evSoft.pHit).toBeGreaterThan(evHard.pHit);
  });

  test("a melee-action attack (Ram) ignores cover — mirrors resolve/attackModifiers.ts's isActionAttack gate", () => {
    const state = unwrap(
      applyEncounter(arena(mech("A", {}, squareCell(0, 0)), mech("B", {}, squareCell(1, 0))), {
        type: "set_terrain",
        actorId: "gm",
        cell: squareCell(1, 0),
        terrain: customTerrainCell({ cover: "hard" }),
      }),
    ).state;
    const ramProfile: WeaponProfile = { id: "act_ram", name: "Ram", damage: { count: 0, sides: 0, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 };
    const ev = evaluateAttackEv({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: ramProfile, weaponRef: "act_ram" });
    expect(ev.cover).toBe("none");
  });

  // `expiring-cell-effects` D9: `coverBetween` (`ev.ts`) calls the SAME `terrainVisibility` seam
  // `resolve/attackModifiers.ts`'s `foldAttackCover` does, so once that call is threaded with `state.areaEffects` the AI's EV model
  // picks up a live area cloud "for free" — no AI-specific area code. Pinned here at the public
  // `evaluateAttackEv` seam (which folds `coverBetween`'s result into `.cover`/`pHit`) rather than
  // calling the private `coverBetween` directly, and built via a real `area_add` step through the
  // reducer (not a hand-assigned `state.areaEffects` slice), mirroring `resolve.cover.test.ts`'s
  // own reachability pin for the referee side of this same seam.
  test("a live area effect (built via `area_add` through the reducer) reduces pHit — the AI's EV model stays in sync with resolve()", () => {
    const open = arena(mech("A", {}, squareCell(0, 0)), mech("B", {}, squareCell(2, 0)));
    const cloud: AreaEffect = { id: "cloud-1", origin: squareCell(2, 0), shape: "disk", size: 2, grants: "soft_cover", source: "thrower", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 0 };
    const withArea = unwrap(
      applyEncounter(open, { type: "apply_resolved", actorId: "gm", steps: [{ op: "area_add", area: cloud } satisfies ResolvedStep] }),
    ).state;

    const evOpen = evaluateAttackEv({ state: open, attacker: open.combatants["A"]!, target: open.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });
    const evArea = evaluateAttackEv({ state: withArea, attacker: withArea.combatants["A"]!, target: withArea.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });

    expect(evArea.cover).toBe("soft");
    expect(evOpen.cover).toBe("none");
    expect(evArea.pHit).toBeLessThan(evOpen.pHit);
  });
});

describe("evaluateAttackEv — AP ignores armor entirely", () => {
  test("an AP weapon's expected damage matches an unarmored target's plain (non-AP) expected damage", () => {
    const armoredState = arena(mech("A", {}, squareCell(0, 0)), mech("B", { armor: 5 }, squareCell(3, 0)));
    const unarmoredState = arena(mech("A", {}, squareCell(0, 0)), mech("B", { armor: 0 }, squareCell(3, 0)));
    const apRifle: WeaponProfile = { ...RIFLE, ap: true };

    const withAp = evaluateAttackEv({ state: armoredState, attacker: armoredState.combatants["A"]!, target: armoredState.combatants["B"]!, weapon: apRifle, weaponRef: "rifle" });
    const unarmoredBaseline = evaluateAttackEv({ state: unarmoredState, attacker: unarmoredState.combatants["A"]!, target: unarmoredState.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });
    expect(withAp.expectedDamage).toBeCloseTo(unarmoredBaseline.expectedDamage, 9);
  });
});

describe("evaluateAttackEv — Reliable floors a hit as well as a miss", () => {
  test("Reliable 6 on a 1d6 weapon: every hit and every miss deals 6", () => {
    const state = arena(mech("A", {}, squareCell(0, 0)), mech("B", {}, squareCell(3, 0)));
    const ev = evaluateAttackEv({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: { ...RIFLE, reliable: 6 }, weaponRef: "rifle" });
    expect(ev.expectedDamageGivenHit).toBeCloseTo(6, 9);
    expect(ev.expectedDamage).toBeCloseTo(6, 9);
  });
});

describe("evaluateAttackEv / toHitInputsFor — overlay-modifier fold agrees with the real referee (Phase 4.2c differential guard)", () => {
  /**
   * Drive the REAL `resolve()` over `state` with the SEED_OVERLAY fold enabled (`effects: {}`)
   * and return the recorded `to_hit` step — the referee's own ground truth for netAcc/defense/
   * bonus/evasionCap. The scripted d20/damage dice are arbitrary (10, 1) — this helper only reads
   * the step's *inputs*, never its hit/miss/crit outcome, so any legal roll works.
   */
  function realToHitStep(state: EncounterState, weaponRef: string) {
    const r = resolve({
      state,
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weaponRef, accuracy: 0 },
      input: diceInputSource(scriptedDiceSource([10, 1, 1])),
      effects: {},
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const toHit = r.steps.find((s): s is Extract<ResolvedStep, { op: "to_hit" }> => s.op === "to_hit");
    if (!toHit) throw new Error("expected a to_hit step");
    const sa = toHit.statusAccuracy;
    if (!sa) throw new Error("expected statusAccuracy to be recorded with the overlay fold enabled");
    return { bonus: toHit.bonus, defense: toHit.defense, netAcc: sa.intent + sa.attacker + sa.target + (sa.cover ?? 0), evasionCap: toHit.evasionCap };
  }

  test("Braced target: toHitInputsFor's netAcc/defense/bonus match the referee's to_hit context", () => {
    const attacker = mech("A", { weapons: [RIFLE] }, squareCell(0, 0));
    const target: Combatant = { ...mech("B", {}, squareCell(3, 0)), statuses: [{ name: "Braced", expiry: { kind: "until_removed" } }] };
    const state = arena(attacker, target);

    const real = realToHitStep(state, "rifle");
    const inputs = toHitInputsFor({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });

    expect(inputs.netAcc).toBe(real.netAcc);
    expect(inputs.defense).toBe(real.defense);
    expect(inputs.bonus).toBe(real.bonus);
    expect(inputs.netAcc).toBe(-1); // sanity: Braced's own RAW value (+1 Difficulty = -1 net accuracy)
  });

  test("Impaired attacker: toHitInputsFor's netAcc matches the referee's to_hit context", () => {
    const target = mech("B", {}, squareCell(3, 0));
    const attacker: Combatant = { ...mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), statuses: [{ name: "Impaired", expiry: { kind: "until_removed" } }] };
    const state = arena(attacker, target);

    const real = realToHitStep(state, "rifle");
    const inputs = toHitInputsFor({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });

    expect(inputs.netAcc).toBe(real.netAcc);
    expect(inputs.netAcc).toBe(-1); // Impaired: -1 attacker accuracy (RAW "+1 Difficulty on all attacks")
  });

  test("Lock On target: toHitInputsFor's netAcc matches the referee's to_hit context", () => {
    const attacker = mech("A", { weapons: [RIFLE] }, squareCell(0, 0));
    const target: Combatant = { ...mech("B", {}, squareCell(3, 0)), statuses: [{ name: "Lock On", expiry: { kind: "until_removed" } }] };
    const state = arena(attacker, target);

    const real = realToHitStep(state, "rifle");
    const inputs = toHitInputsFor({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });

    expect(inputs.netAcc).toBe(real.netAcc);
    expect(inputs.netAcc).toBe(1); // Lock On: +1 accuracy to attackers vs the carrier
  });

  test("Stunned target: toHitInputsFor's evasionCap-capped defense matches the referee's to_hit context", () => {
    const attacker = mech("A", { weapons: [RIFLE] }, squareCell(0, 0));
    const target: Combatant = { ...mech("B", { evasion: 12 }, squareCell(3, 0)), statuses: [{ name: "Stunned", expiry: { kind: "until_removed" } }] };
    const state = arena(attacker, target);

    const real = realToHitStep(state, "rifle");
    const inputs = toHitInputsFor({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });

    expect(real.evasionCap).toBe(5); // sanity: the referee itself recorded Stunned's cap
    expect(inputs.defense).toBe(real.defense);
    expect(inputs.defense).toBe(5); // 12 capped down to Stunned's max-5 Evasion
  });

  test("a Smart attack vs a Stunned target is UNCAPPED (E-DEFENSE, not Evasion) — matches the referee", () => {
    const smartRifle: WeaponProfile = { ...RIFLE, smart: true };
    const attacker = mech("A", { weapons: [smartRifle] }, squareCell(0, 0));
    const target: Combatant = { ...mech("B", { evasion: 12, edef: 9 }, squareCell(3, 0)), statuses: [{ name: "Stunned", expiry: { kind: "until_removed" } }] };
    const state = arena(attacker, target);

    const real = realToHitStep(state, "rifle");
    const inputs = toHitInputsFor({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: smartRifle, weaponRef: "rifle" });

    // `resolve/toHit.ts` records Stunned's `evasionCap` on the `to_hit` step whenever the modifier is
    // present and the attack isn't tech (an informational fact about the carrier), regardless of
    // whether THIS attack's own defense read actually used it — Smart's `defense` field is what
    // proves the cap was correctly NOT applied (E-DEFENSE, untouched by an Evasion-only facet).
    expect(real.defense).toBe(9); // the referee itself checked E-DEFENSE, uncapped
    expect(inputs.defense).toBe(real.defense);
    expect(inputs.defense).toBe(9); // E-DEFENSE, untouched by Stunned's Evasion-only cap
  });

  test("Exposed target: evaluateAttackEv's damage doubling matches the referee's damage step (armor 0, so doubling is exact)", () => {
    const attacker = mech("A", { weapons: [RIFLE] }, squareCell(0, 0));
    const baseline = mech("B", { armor: 0 }, squareCell(3, 0));
    const exposed: Combatant = { ...baseline, statuses: [{ name: "Exposed", expiry: { kind: "until_removed" } }] };
    const baseState = arena(attacker, baseline);
    const exposedState = arena(attacker, exposed);

    // The referee's own concrete-roll cross-check: a scripted hit (d20=10, total=12>=8) with a
    // scripted damage die (4) deals double (8) against Exposed vs plain (4) against the baseline —
    // armor 0 makes the doubling exact, no floor/rounding to obscure it.
    const plainRoll = resolve({
      state: baseState,
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0 },
      input: diceInputSource(scriptedDiceSource([10, 4])),
      effects: {},
    });
    const exposedRoll = resolve({
      state: exposedState,
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0 },
      input: diceInputSource(scriptedDiceSource([10, 4])),
      effects: {},
    });
    if (plainRoll.kind !== "resolved" || exposedRoll.kind !== "resolved") throw new Error("expected both resolved");
    const plainDmg = plainRoll.steps.find((s): s is Extract<ResolvedStep, { op: "damage" }> => s.op === "damage");
    const exposedDmg = exposedRoll.steps.find((s): s is Extract<ResolvedStep, { op: "damage" }> => s.op === "damage");
    if (!plainDmg || !exposedDmg) throw new Error("expected damage steps");
    expect(exposedDmg.final).toBe(plainDmg.final * 2);

    // `evaluateAttackEv`'s own EV-level fold agrees: with armor 0, doubling is linear, so the
    // Exposed target's expectedDamage is exactly 2x the baseline's.
    const evBaseline = evaluateAttackEv({ state: baseState, attacker: baseState.combatants["A"]!, target: baseState.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });
    const evExposed = evaluateAttackEv({ state: exposedState, attacker: exposedState.combatants["A"]!, target: exposedState.combatants["B"]!, weapon: RIFLE, weaponRef: "rifle" });
    expect(evExposed.expectedDamage).toBeCloseTo(evBaseline.expectedDamage * 2, 9);
  });
});

describe("evaluateAttackEv — variable damage type requires an override", () => {
  test("throws without damageTypeOverride, resolves cleanly with one", () => {
    const attacker = mech("A", {}, squareCell(0, 0));
    const target = mech("B", {}, squareCell(3, 0));
    const state = arena(attacker, target);
    const variableWeapon: WeaponProfile = { ...RIFLE, damage: { count: 1, sides: 6, bonus: 0, type: "variable" } };
    expect(() => evaluateAttackEv({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: variableWeapon, weaponRef: "rifle" })).toThrow();
    const ev = evaluateAttackEv({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, weapon: variableWeapon, weaponRef: "rifle", damageTypeOverride: "energy" });
    expect(ev.expectedDamage).toBeGreaterThan(0);
  });
});
