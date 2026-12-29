/**
 * **A GM ruling is mechanically REAL** — driven through `resolve`, the
 * highest point that observes it.
 *
 * The tier matters. A gather-level test can be fully green while `resolve` never calls that
 * gather, so the only assertion worth having is on a *resolved attack*: the accuracy shows up in
 * the recorded `to_hit` step, the outcome actually flips at the boundary, and the ruling burns on
 * the attempt. Fixture style mirrors `resolve.a4.test.ts`, whose Lock On cases are the closest
 * shipped analogue (a status granting attacker-side accuracy and consuming itself).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type RulingSpec,
  type StatusInstance,
  type ToHitStep,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { forecastAttack } from "./attackForecast";
import { narrateResolution } from "./narrate/narrate";

const EFFECTS: EffectsConfig = {};
const RULING_STATUS = "GM Ruling: Called Shot";

function rulingInstance(ruling: RulingSpec): StatusInstance {
  return { name: RULING_STATUS, expiry: { kind: "until_removed" }, ruling };
}

/** A mech: maxHp 10, evasion 8, attackBonus +2. */
function mech(id: string, statuses: StatusInstance[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses,
    pos: null,
  };
}

function arena(attacker: Combatant, target: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [attacker, target]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHit(r: Resolved): ToHitStep {
  const s = r.steps.find((x) => x.op === "to_hit");
  if (!s || s.op !== "to_hit") throw new Error("no to_hit step");
  return s;
}

describe("a granted accuracy ruling folds into the attack", () => {
  test("the SAME d20 that misses without the ruling hits with it — the outcome actually flips", () => {
    // d20=3 (+2 bonus) = 5 < evasion 8 → miss with no ruling.
    const baseline = resolved(
      resolve({ state: arena(mech("A"), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([3, 6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    expect(toHit(baseline).result).toBe("miss");

    // Same d20, +1 accuracy from the ruling → one accuracy d6 (=6) → 5+6 = 11 ≥ 8 → hit.
    const granted = resolved(
      resolve({
        state: arena(mech("A", [rulingInstance({ reason: "great idea with the smoke", accuracy: 1 })]), mech("B")),
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([3, 6, 4])),
        actorId: "authority",
        effects: EFFECTS,
      }),
    );
    const t = toHit(granted);
    expect(t.d20).toBe(3);
    expect(t.accuracy).toBe(6);
    expect(t.total).toBe(11);
    expect(t.result).toBe("hit");
    // Auditable, and the reason a player can see WHERE it came from: the ruling contributes on
    // the attacker side, exactly like an authored attacker-side status would.
    expect(t.statusAccuracy).toEqual({ intent: 0, attacker: 1, target: 0 });
  });

  test("a negative ruling is difficulty — the same d20 that hits now misses", () => {
    const baseline = resolved(
      resolve({ state: arena(mech("A"), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    expect(toHit(baseline).result).toBe("hit"); // d20=6 (+2) = 8 == evasion → hit.

    const baned = resolved(
      resolve({
        state: arena(mech("A", [rulingInstance({ reason: "you are shooting through your own smoke", accuracy: -1 })]), mech("B")),
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([6, 3])),
        actorId: "authority",
        effects: EFFECTS,
      }),
    );
    const t = toHit(baned);
    expect(t.accuracy).toBe(-3);
    expect(t.total).toBe(5);
    expect(t.result).toBe("miss");
    expect(t.statusAccuracy).toEqual({ intent: 0, attacker: -1, target: 0 });
  });

  test("an advisory-only ruling contributes nothing — a visible chip, not silent math", () => {
    const r = resolved(
      resolve({
        state: arena(mech("A", [rulingInstance({ reason: "narrate it however you like" })]), mech("B")),
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([6, 4])),
        actorId: "authority",
        effects: EFFECTS,
      }),
    );
    expect(toHit(r).statusAccuracy).toEqual({ intent: 0, attacker: 0, target: 0 });
  });

  test("two rulings stack additively, and RAW's single-highest-die rule falls out of the existing fold", () => {
    const two: StatusInstance[] = [
      { name: "GM Ruling: Called Shot", expiry: { kind: "until_removed" }, ruling: { reason: "aimed", accuracy: 1 } },
      { name: "GM Ruling: Spotter", expiry: { kind: "until_removed" }, ruling: { reason: "spotted", accuracy: 1 } },
    ];
    // +2 accuracy → roll TWO d6 (5 and 2) and keep only the single highest, per RAW.
    const r = resolved(
      resolve({ state: arena(mech("A", two), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([3, 5, 2, 4])), actorId: "authority", effects: EFFECTS }),
    );
    const t = toHit(r);
    expect(t.statusAccuracy).toEqual({ intent: 0, attacker: 2, target: 0 });
    expect(t.accuracy).toBe(5); // the highest of the two dice, not their sum
  });

  test("a ruling and an authored Impaired cancel 1:1 through the ordinary fold", () => {
    const both: StatusInstance[] = [
      { name: "Impaired", expiry: { kind: "until_removed" } },
      rulingInstance({ reason: "but you have the high ground", accuracy: 1 }),
    ];
    const r = resolved(
      resolve({ state: arena(mech("A", both), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    const t = toHit(r);
    expect(t.statusAccuracy).toEqual({ intent: 0, attacker: 0, target: 0 });
    expect(t.accuracy).toBe(0); // net 0 → no die rolled at all
  });
});

describe("consumeOnAttack burns the ruling on the ATTEMPT", () => {
  const consuming = rulingInstance({ reason: "one good shot", accuracy: 1, consumeOnAttack: true });

  test("the bonus lands on the very attack that burns it", () => {
    const r = resolved(
      resolve({ state: arena(mech("A", [consuming]), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([3, 6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    // Both are true of the SAME resolution: `resolve()` is pure, so the modifier fold reads
    // unmutated state while the removal commits as a recorded step.
    expect(toHit(r).statusAccuracy).toEqual({ intent: 0, attacker: 1, target: 0 });
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === RULING_STATUS)).toBe(true);
  });

  test("it burns on a MISS too — that is what a GM means by 'your next attack'", () => {
    const r = resolved(
      resolve({ state: arena(mech("A", [consuming]), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([1, 1])), actorId: "authority", effects: EFFECTS }),
    );
    expect(toHit(r).result).toBe("miss");
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === RULING_STATUS)).toBe(true);
  });

  test("the burn step records the ruling, so undoing the attack restores working mechanics", () => {
    const r = resolved(
      resolve({ state: arena(mech("A", [consuming]), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([3, 6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    const removal = r.steps.find((s) => s.op === "status_remove" && s.status === RULING_STATUS);
    if (removal === undefined || removal.op !== "status_remove") throw new Error("no removal step");
    // The whole point: a bare removal step would undo into a chip with no mechanics.
    expect(removal.ruling).toEqual({ reason: "one good shot", accuracy: 1, consumeOnAttack: true });
  });

  test("a NON-consuming ruling is not burned — the flag is what removes it, not the attack", () => {
    const r = resolved(
      resolve({
        state: arena(mech("A", [rulingInstance({ reason: "for the rest of the fight", accuracy: 1 })]), mech("B")),
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([3, 6, 4])),
        actorId: "authority",
        effects: EFFECTS,
      }),
    );
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === RULING_STATUS)).toBe(false);
  });

  test("the ruling burns exactly ONCE — a match-less clause would fire at declared AND miss", () => {
    const r = resolved(
      resolve({ state: arena(mech("A", [consuming]), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([1, 1])), actorId: "authority", effects: EFFECTS }),
    );
    const burns = r.steps.filter((s) => s.op === "status_remove" && s.status === RULING_STATUS);
    expect(burns).toHaveLength(1);
  });
});

describe("verb scoping (2.4) — the ruling only applies to, and is only burned by, the named verb", () => {
  const ramOnly = (): StatusInstance => ({
    name: RULING_STATUS,
    expiry: { kind: "until_removed" },
    ruling: { reason: "downhill, with momentum", accuracy: 1, verb: "ram", consumeOnAttack: true },
  });

  /** Resolve an attack; `ram` picks the RAW Ram verb rather than a plain Skirmish. */
  function attack(statuses: StatusInstance[], ram: boolean, dice: number[]) {
    return resolved(
      resolve({
        state: arena(mech("A", statuses), mech("B")),
        intent: ram ? { ...ATTACK, weapon: "act_ram" } : ATTACK,
        input: diceInputSource(scriptedDiceSource(dice)),
        actorId: "authority",
        effects: EFFECTS,
      }),
    );
  }

  test("a Ram-scoped ruling does NOT apply to a Skirmish", () => {
    // Without scoping this would read `attacker: 1` — the exact over-grant a GM would otherwise
    // discover at the table.
    expect(toHit(attack([ramOnly()], false, [6, 4])).statusAccuracy).toEqual({ intent: 0, attacker: 0, target: 0 });
  });

  test("...and a Skirmish does NOT burn it — the bonus is still there for the Ram", () => {
    const r = attack([ramOnly()], false, [6, 4]);
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === RULING_STATUS)).toBe(false);
  });

  test("a Ram DOES get the bonus", () => {
    expect(toHit(attack([ramOnly()], true, [3, 6, 4])).statusAccuracy).toEqual({ intent: 0, attacker: 1, target: 0 });
  });

  test("...and a Ram DOES burn it", () => {
    const r = attack([ramOnly()], true, [3, 6, 4]);
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === RULING_STATUS)).toBe(true);
  });

  test("an UNSCOPED ruling still applies to, and is burned by, a Skirmish — the default is unchanged", () => {
    // The positive control that keeps the four assertions above from passing for the trivial
    // reason that verb-scoped rulings never fire at all.
    const unscoped: StatusInstance = {
      name: RULING_STATUS,
      expiry: { kind: "until_removed" },
      ruling: { reason: "any shot will do", accuracy: 1, consumeOnAttack: true },
    };
    const r = attack([unscoped], false, [3, 6, 4]);
    expect(toHit(r).statusAccuracy).toEqual({ intent: 0, attacker: 1, target: 0 });
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === RULING_STATUS)).toBe(true);
  });
});

describe("extraDamage (2.1) — bonus damage really lands, on a hit only", () => {
  const bonus = (): StatusInstance => ({
    name: RULING_STATUS,
    expiry: { kind: "until_removed" },
    ruling: { reason: "you hit the fuel line", extraDamage: { dice: { count: 1, sides: 6 } } },
  });

  /** Total HP taken off B across a resolution's recorded steps. */
  function damageDealt(r: Resolved): number {
    return r.steps
      .filter((s): s is Extract<typeof s, { op: "hp_delta" }> => s.op === "hp_delta" && s.target === "B")
      .reduce((n, s) => n - s.delta, 0);
  }

  test("a hit deals the weapon's damage PLUS the granted die", () => {
    // Same d20 and same weapon die in both runs; the only difference is the ruling, so the
    // delta IS the grant. Without the gather widening this clause never fires and both runs deal
    // the same damage — which is exactly how the facet was caught as unreachable.
    const plain = resolved(
      resolve({ state: arena(mech("A"), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    expect(toHit(plain).result).toBe("hit");

    const granted = resolved(
      resolve({ state: arena(mech("A", [bonus()]), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([6, 4, 5])), actorId: "authority", effects: EFFECTS }),
    );
    expect(toHit(granted).result).toBe("hit");
    expect(damageDealt(granted)).toBe(damageDealt(plain) + 5);
  });

  test("a flat amount works too", () => {
    const flat: StatusInstance = {
      name: RULING_STATUS,
      expiry: { kind: "until_removed" },
      ruling: { reason: "point blank", extraDamage: { amount: 3 } },
    };
    const plain = resolved(
      resolve({ state: arena(mech("A"), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    const granted = resolved(
      resolve({ state: arena(mech("A", [flat]), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    expect(damageDealt(granted)).toBe(damageDealt(plain) + 3);
  });

  test("a MISS adds nothing — there is nothing to add damage to", () => {
    const r = resolved(
      resolve({ state: arena(mech("A", [bonus()]), mech("B")), intent: ATTACK, input: diceInputSource(scriptedDiceSource([1, 1])), actorId: "authority", effects: EFFECTS }),
    );
    expect(toHit(r).result).toBe("miss");
    expect(damageDealt(r)).toBe(0);
  });
});

describe("stacking — a stacked grant raises one instance's count, and the count is the math", () => {
  /** Grant `name` through the real `grant_ruling` reducer, stacking onto a same-named instance. */
  function grantStacked(state: EncounterState, name: string, accuracy: number): EncounterState {
    return unwrap(
      applyEncounter(state, {
        type: "grant_ruling",
        actorId: "gm",
        combatantId: "A",
        status: name,
        ruling: { reason: "good idea", accuracy, consumeOnAttack: true },
        stack: true,
      }),
    ).state;
  }

  test("Inspired twice is ONE instance at count 2, +2 accuracy on the next attack, burned whole", () => {
    let s = arena(mech("A"), mech("B"));
    s = grantStacked(s, "Inspired", 1);
    s = grantStacked(s, "Inspired", 1);
    const inspired = s.combatants["A"]!.statuses.filter((x) => x.name === "Inspired");
    expect(inspired).toHaveLength(1);
    expect(inspired[0]!.ruling?.stacks).toBe(2);

    // +2 accuracy → two d6 (5, 2), keep the highest.
    const r = resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource([3, 5, 2, 4])), actorId: "authority", effects: EFFECTS }));
    expect(toHit(r).statusAccuracy).toEqual({ intent: 0, attacker: 2, target: 0 });
    expect(r.steps.filter((x) => x.op === "status_remove" && x.status === "Inspired")).toHaveLength(1);
    const after = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: "gm", steps: r.steps, kind: "action" })).state;
    expect(after.combatants["A"]!.statuses.some((x) => x.name === "Inspired")).toBe(false);
  });

  test("Rattled 2 is +2 difficulty, and Inspired beside it stays its own chip and nets against it", () => {
    let s = arena(mech("A"), mech("B"));
    s = grantStacked(s, "Rattled", -1);
    s = grantStacked(s, "Rattled", -1);
    expect(toHit(resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource([3, 5, 2, 4])), actorId: "authority", effects: EFFECTS }))).statusAccuracy).toEqual({
      intent: 0,
      attacker: -2,
      target: 0,
    });
    s = grantStacked(s, "Inspired", 1);
    expect(s.combatants["A"]!.statuses.map((x) => x.name)).toEqual(["Rattled", "Inspired"]);
    expect(toHit(resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource([3, 5, 4])), actorId: "authority", effects: EFFECTS }))).statusAccuracy).toEqual({
      intent: 0,
      attacker: -1,
      target: 0,
    });
  });

  test("the stacked amount is what the forecast, the attack card's contributions and the narration show", () => {
    let s = arena(mech("A"), mech("B"));
    s = grantStacked(s, "Rattled", -1);
    s = grantStacked(s, "Rattled", -1);
    const f = forecastAttack(s, { attackerId: "A", targetId: "B" });
    if ("illegal" in f) throw new Error(f.illegal);
    expect(f.contributions.filter((c) => c.name === "Rattled").map((c) => c.value)).toEqual([-2]);

    const r = resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource([3, 5, 2, 4])), actorId: "authority", effects: EFFECTS }));
    // The COMMS attack card itemizes `accuracyContributions` (`ResultCard.tsx`).
    expect(toHit(r).accuracyContributions?.filter((c) => c.name === "Rattled").map((c) => c.value)).toEqual([-2]);
    const lines = narrateResolution({ steps: r.steps })!.receipt.map((row) => row.text);
    expect(lines.some((l) => /2 Difficulty net: +Rattled −2/.test(l))).toBe(true);
  });

  test("each stacked grant is one undo step back to the previous count", () => {
    let s = arena(mech("A"), mech("B"));
    s = grantStacked(s, "Inspired", 1);
    const second = unwrap(
      applyEncounter(s, { type: "grant_ruling", actorId: "gm", combatantId: "A", status: "Inspired", ruling: { reason: "good idea", accuracy: 1, consumeOnAttack: true }, stack: true }),
    );
    expect(unwrap(applyEncounter(second.state, second.inverse)).state.combatants["A"]!.statuses).toEqual(s.combatants["A"]!.statuses);
  });

  test("an unstacked grant still REPLACES a same-named instance (re-granting to fix a reason)", () => {
    let s = arena(mech("A"), mech("B"));
    s = grantStacked(s, "Inspired", 1);
    s = grantStacked(s, "Inspired", 1);
    s = unwrap(
      applyEncounter(s, { type: "grant_ruling", actorId: "gm", combatantId: "A", status: "Inspired", ruling: { reason: "new reason", accuracy: 1, consumeOnAttack: true } }),
    ).state;
    const inspired = s.combatants["A"]!.statuses.find((x) => x.name === "Inspired");
    expect(inspired?.ruling?.reason).toBe("new reason");
    expect(inspired?.ruling?.stacks).toBeUndefined();
  });
});
