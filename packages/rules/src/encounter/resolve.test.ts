/**
 * Attack-resolution tests. Drives
 * `resolve` with a `scriptedDiceSource` against hand-computed fixtures: hit/miss/crit
 * thresholds at the Evasion boundary, accuracy/difficulty effect on the roll, the
 * recorded step list round-tripping through `applyResolved` to the same state, and
 * undo restoring the prior state. Mech-vs-mech, the ratified v1 cut.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  emptyEncounter,
  invertSteps,
  type Combatant,
  type EncounterState,
  type ToHitStep,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, ResolveError, selectWeapon, type Resolved } from "./resolve";

// ── fixtures ──────────────────────────────────────────────────────────────────

/** A mech combatant: maxHp 10, evasion 8, attackBonus +2 (grit). */
function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      allegiance: "pc",
      ...over,
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** An encounter with attacker + target deployed. */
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

/** Pull the `to_hit` step out of a resolved result. */
function toHit(r: Resolved): ToHitStep {
  const s = r.steps.find((x) => x.op === "to_hit");
  if (!s || s.op !== "to_hit") throw new Error("no to_hit step");
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

// ── hit / miss / crit thresholds at the Evasion boundary ──────────────────────────

describe("to-hit vs Evasion (meet-or-beat)", () => {
  // attacker bonus +2, target evasion 8 → need d20 >= 6 for total 8 (a hit).
  test("d20 below the boundary → miss (total < evasion)", () => {
    const state = arena(mech("A"), mech("B"));
    // d20=5 → total 5+2 = 7 < 8 → miss. (No damage die drawn on a miss.)
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([5])) }));
    const t = toHit(r);
    expect(t.total).toBe(7);
    expect(t.result).toBe("miss");
    // A miss records only the to_hit step (no damage, no hp_delta).
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit"]);
  });

  test("d20 exactly at the boundary → hit (total == evasion)", () => {
    const state = arena(mech("A"), mech("B"));
    // d20=6 → total 8 == evasion 8 → hit (meet-or-beat). Damage die=4.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([6, 4])) }));
    const t = toHit(r);
    expect(t.total).toBe(8);
    expect(t.result).toBe("hit");
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });

  test("d20 just above the boundary → hit", () => {
    const state = arena(mech("A"), mech("B"));
    // d20=7 → total 9 > 8 → hit.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([7, 3])) }));
    expect(toHit(r).result).toBe("hit");
  });
});

describe("crit threshold (total >= 20 and a hit)", () => {
  test("total reaching 20 → crit", () => {
    const state = arena(mech("A"), mech("B"));
    // d20=18 + bonus 2 = 20 → crit. Crit damage double-rolls 1 die, keeps higher:
    // script two faces [2,6] → keep 6.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([18, 2, 6])) }));
    const t = toHit(r);
    expect(t.total).toBe(20);
    expect(t.result).toBe("crit");
    const dmg = r.steps.find((s) => s.op === "damage");
    expect(dmg).toMatchObject({ op: "damage", crit: true, dice: [6], preMitigation: 6, final: 6 });
  });

  test("total 19 → ordinary hit, not crit", () => {
    const state = arena(mech("A"), mech("B"));
    // d20=17 + 2 = 19 → hit (< 20). Single (non-crit) damage die.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([17, 5])) }));
    const t = toHit(r);
    expect(t.total).toBe(19);
    expect(t.result).toBe("hit");
    expect(r.steps.find((s) => s.op === "damage")).toMatchObject({ crit: false });
  });

  test("nat-20-but-would-miss can't happen, but a high total below evasion still misses", () => {
    // evasion 100, d20=20 → total 22 < 100 → miss (a crit requires a hit).
    const state = arena(mech("A"), mech("B", { evasion: 100 }));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([20])) }));
    expect(toHit(r).result).toBe("miss");
  });

  test("npc-turn-control decision #5: a base.noCrits attacker's nat-20 resolves as a plain hit, never a crit", () => {
    const state = arena(mech("A", { noCrits: true }), mech("B"));
    // Same script as the "total reaching 20 → crit" case above — d20=18+2=20 — but the
    // attacker is a no-crit carrier, so this must resolve "hit", not "crit", and the damage
    // step must NOT be flagged `crit: true` (a single non-crit die, not the double-rolled pool).
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([18, 6])) }));
    const t = toHit(r);
    expect(t.total).toBe(20);
    expect(t.result).toBe("hit");
    expect(r.steps.find((s) => s.op === "damage")).toMatchObject({ crit: false });
  });

  test("absence of base.noCrits leaves a mech's crit untouched (regression pin)", () => {
    const state = arena(mech("A"), mech("B"));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([18, 2, 6])) }));
    expect(toHit(r).result).toBe("crit");
  });
});

// ── damage provenance (`resolution-narration` 1.2) ─────────────────────────────────

describe("DamageStep provenance — target + source", () => {
  test("a plain weapon attack's damage step carries the target and the firing weapon's own source", () => {
    const state = arena(mech("A"), mech("B"));
    // `mech()` fixtures carry no `weapons`, so `selectWeapon` falls back to the built-in
    // `FALLBACK_WEAPON` ("Unarmed strike", id "__fallback__") — a real weapon stamps its own
    // name/id the same way (`packages/rules/src/encounter/resolve/weapons.ts`).
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])) }));
    const dmg = r.steps.find((s) => s.op === "damage");
    expect(dmg).toMatchObject({ target: "B", source: { kind: "weapon", name: "Unarmed strike", id: "__fallback__" } });
  });
});

// ── accuracy / difficulty effect on the roll ──────────────────────────────────────

describe("accuracy / difficulty", () => {
  test("accuracy adds the highest extra d6 to the total", () => {
    const state = arena(mech("A"), mech("B"));
    // d20=4 (+2 bonus = 6), accuracy +1 → roll 1 extra d6 = 5 → total 11. Hit. dmg=2.
    const r = resolved(
      resolve({ state, intent: ATTACK({ accuracy: 1 }), input: diceInputSource(scriptedDiceSource([4, 5, 2])) }),
    );
    const t = toHit(r);
    expect(t.d20).toBe(4);
    expect(t.accuracy).toBe(5);
    expect(t.bonus).toBe(2);
    expect(t.total).toBe(11);
    expect(t.result).toBe("hit");
  });

  test("difficulty subtracts the highest extra d6 from the total", () => {
    const state = arena(mech("A"), mech("B"));
    // d20=10 (+2 = 12), difficulty -1 → 1 extra d6 = 6 → total 6 < 8 → miss.
    const r = resolved(
      resolve({ state, intent: ATTACK({ accuracy: -1 }), input: diceInputSource(scriptedDiceSource([10, 6])) }),
    );
    const t = toHit(r);
    expect(t.accuracy).toBe(-6);
    expect(t.total).toBe(6);
    expect(t.result).toBe("miss");
  });

  test("accuracy keeps the single highest of multiple extra d6", () => {
    const state = arena(mech("A"), mech("B"));
    // d20=3 (+2 = 5), accuracy +2 → 2 extra d6 [1,6], keep 6 → total 11. Hit. dmg=4.
    const r = resolved(
      resolve({ state, intent: ATTACK({ accuracy: 2 }), input: diceInputSource(scriptedDiceSource([3, 1, 6, 4])) }),
    );
    expect(toHit(r).accuracy).toBe(6);
    expect(toHit(r).total).toBe(11);
  });
});

// ── attackBonus defaulting ────────────────────────────────────────────────────────

test("missing attackBonus on a frozen base resolves as +0", () => {
  const a = mech("A");
  delete a.base.attackBonus;
  const state = arena(a, mech("B"));
  // d20=8, bonus 0 → total 8 == evasion 8 → hit.
  const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 1])) }));
  expect(toHit(r).bonus).toBe(0);
  expect(toHit(r).total).toBe(8);
  expect(toHit(r).result).toBe("hit");
});

// ── step list round-trips through applyResolved + undo ────────────────────────────

describe("draw-and-record: applyResolved replay + inverse round-trip", () => {
  test("a hit's recorded steps replay to the same HP drop, rules-free", () => {
    const state = arena(mech("A"), mech("B"));
    // d20=10 (+2 = 12 ≥ 8) hit; dmg=4 → B drops 10 → 6.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])) }));

    // Apply through the reducer (the authority's commit).
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(6);

    // applyResolved on a *fresh* copy of the pre-attack state reproduces it exactly,
    // with no dice and no rules — version/order stable.
    const replayed = applyResolved(state, r.steps);
    expect(replayed.combatants.B!.current.hp).toBe(6);
    expect(replayed).toEqual(applied.state);
  });

  test("inverse step list restores the prior HP (undo)", () => {
    const state = arena(mech("A"), mech("B"));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])) }));
    const applied = unwrap(applyEncounter(state, r.command));

    // The reducer's inverse (apply_resolved with inverted steps) round-trips.
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(state);

    // And the raw inverted-step fold does too (the step layer is where inverses live).
    const back = applyResolved(applied.state, invertSteps(r.steps));
    expect(back.combatants.B!.current.hp).toBe(10);
  });

  test("a kill clamps HP to 0 and the recorded delta still round-trips", () => {
    // B has 3 HP; a 4-damage hit clamps to 0. The resolver records the *effective*
    // delta (-3), so undo restores exactly 3.
    const a = mech("A");
    const b = mech("B");
    b.current.hp = 3;
    const state = arena(a, b);
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])) }));
    const hpStep = r.steps.find((s) => s.op === "hp_delta");
    expect(hpStep).toMatchObject({ op: "hp_delta", delta: -3 });

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(0);
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state.combatants.B!.current.hp).toBe(3);
    expect(undone.state).toEqual(state);
  });

  test("a miss produces a no-op-on-HP resolution that still round-trips", () => {
    const state = arena(mech("A"), mech("B"));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])) }));
    expect(toHit(r).result).toBe("miss");
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(10);
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(state);
  });
});

// ── rejections ────────────────────────────────────────────────────────────────────

describe("resolve rejections", () => {
  test("unknown attacker throws ResolveError", () => {
    const state = arena(mech("A"), mech("B"));
    expect(() =>
      resolve({ state, intent: ATTACK({ attacker: "ghost" }), input: diceInputSource(scriptedDiceSource([10])) }),
    ).toThrow(ResolveError);
  });

  test("unknown target throws ResolveError", () => {
    const state = arena(mech("A"), mech("B"));
    expect(() =>
      resolve({ state, intent: ATTACK({ target: { kind: "unit", id: "ghost" } }), input: diceInputSource(scriptedDiceSource([10])) }),
    ).toThrow(ResolveError);
  });
});

// ── the input seam shape (additive-not-refactor) ──────────────────────────────────

test("resolve sources dice only through the InputSource (no direct DiceSource use)", () => {
  // Driving resolve with an under-scripted source surfaces the exhaustion loudly —
  // proving every draw goes through the injected seam, not Math.random.
  const state = arena(mech("A"), mech("B"));
  expect(() =>
    resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([])) }),
  ).toThrow(/exhausted/);
});

// ── selectWeapon excludes destroyed weapons ─────────────────────────────────────────

describe("selectWeapon excludes destroyed weapon instance keys (System Trauma participation gate)", () => {
  const wA = { id: "wpn_a", instanceId: "0:0", name: "Weapon A", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, ap: false, overkill: false, reliable: 0 };
  const wB = { id: "wpn_b", instanceId: "1:0", name: "Weapon B", damage: { count: 1, sides: 6, bonus: 0, type: "energy" as const }, ap: false, overkill: false, reliable: 0 };

  test("naming a destroyed weapon's instance key THROWS, never swapping in another live weapon", () => {
    const attacker = mech("A", { weapons: [wA, wB] });
    attacker.current.resources = { "destroyed:0:0": 1 }; // wA destroyed
    expect(() => selectWeapon(attacker, "0:0", undefined)).toThrow(ResolveError);
    expect(() => selectWeapon(attacker, "0:0", undefined)).toThrow(/destroyed/);
    expect(selectWeapon(attacker, "1:0", undefined).id).toBe("wpn_b"); // the live sibling still resolves by name
    expect(selectWeapon(attacker, undefined, undefined).id).toBe("wpn_b"); // and is the no-id auto-select
  });

  test("a mech whose ONLY weapon is destroyed fights unarmed (FALLBACK_WEAPON), not the destroyed weapon", () => {
    const attacker = mech("A", { weapons: [wA] });
    attacker.current.resources = { "destroyed:0:0": 1 };
    const selected = selectWeapon(attacker, undefined, undefined);
    expect(selected.id).toBe("__fallback__");
    expect(selected.name).toBe("Unarmed strike");
  });

  test("an intact weapon is unaffected — selects normally", () => {
    const attacker = mech("A", { weapons: [wA, wB] });
    expect(selectWeapon(attacker, "0:0", undefined).id).toBe("wpn_a");
    expect(selectWeapon(attacker, undefined, undefined).id).toBe("wpn_a"); // first frozen weapon
  });
  // `select-weapon-unmatched-id`: "no id given" auto-selects; "id given but unmatched" is an error.
  test("a named id that matches no loadout weapon THROWS, never falling back to the first weapon", () => {
    const attacker = mech("A", { weapons: [wA, wB] });
    expect(() => selectWeapon(attacker, "act_invade", undefined)).toThrow(ResolveError);
    expect(() => selectWeapon(attacker, "wpn_a", undefined)).toThrow(/no weapon "wpn_a"/); // a compendium id, not the instance key
  });

  test("a weaponless attacker naming any id still resolves the fallback strike (checkAttackWeapon's carve-out)", () => {
    expect(selectWeapon(mech("A"), "anything", undefined).id).toBe("__fallback__");
  });

  test("a built-in melee action id still resolves its synthetic profile off an armed attacker", () => {
    expect(selectWeapon(mech("A", { weapons: [wA] }), "act_ram", undefined).id).toBe("act_ram");
  });
});
