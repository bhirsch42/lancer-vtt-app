/**
 * `compileRuling` — spec → `EffectEntry[]`, with every emitted entry parsed through the
 * **shipped authoring gate** (`EffectEntrySchema`).
 *
 * The schema pin is the point of this file. A compiled ruling is invisible to every authoring
 * guardrail — `lint.ts`, `coverage.ts`, `inertTriggers.ts` and `mechanization.ts` all walk the
 * *authored corpus*, not live status instances — so this is the only gate the compiler's output
 * ever passes. It is also not tautological: the oracle is a pre-existing artifact used to
 * validate hand-authored packs, not a restatement of the compiler's own shape.
 */
import { describe, expect, test } from "bun:test";
import type { RulingSpec } from "@lancer-vtt/domain";
import { compileRuling, unreachableRulingFacets } from "./rulingCompile";
import { EffectEntrySchema } from "./schema";
import type { ModifierEffect, TriggeredEffect } from "./atoms";

const REASON = "great idea with the smoke";

/** Parse every emitted entry through the shipped authoring gate; returns the entries. */
function compiledAndGated(spec: RulingSpec, name = "Called Shot") {
  const entries = compileRuling(spec, name);
  for (const e of entries) {
    const parsed = EffectEntrySchema.safeParse(e);
    if (!parsed.success) {
      throw new Error(`compileRuling emitted an entry the authoring gate rejects: ${JSON.stringify(parsed.error.issues)}\n${JSON.stringify(e)}`);
    }
  }
  return entries;
}

describe("the schema oracle discriminates", () => {
  // Without this, every "the gate accepted it" assertion above could be passing because the
  // gate accepts anything. These are the two mistakes the compiler could plausibly make —
  // a mistyped facet name and a mistyped atom op — and the gate must reject both.
  test("EffectEntrySchema rejects a modifier carrying an unknown facet", () => {
    expect(EffectEntrySchema.safeParse({ kind: "modifier", mod: { attackerAccuarcy: 1 } }).success).toBe(false);
  });

  test("EffectEntrySchema rejects a triggered clause whose effect atom has an unknown op", () => {
    expect(
      EffectEntrySchema.safeParse({
        kind: "triggered",
        on: "attack",
        match: { family: "attack", phase: "declared" },
        effect: [{ op: "remove_stat", status: "X", target: "self" }],
      }).success,
    ).toBe(false);
  });
});

describe("compileRuling", () => {
  test("an advisory-only ruling compiles to an advisory modifier — the honest-degrade path", () => {
    const entries = compiledAndGated({ reason: REASON }, "Called Shot");
    expect(entries).toHaveLength(1);
    const mod = entries[0] as ModifierEffect;
    // The reason reaches the resolution warnings, not just the chip tooltip, so the ruling shows
    // up in the log at the moment it is relevant.
    expect(mod.mod.advisory).toContain(REASON);
    expect(mod.mod.advisory).toContain("Called Shot");
    // ...and it grants no math, which is what makes it advisory rather than a silent buff.
    expect(mod.mod.attackerAccuracy).toBeUndefined();
  });

  test("a ruling WITH mechanics does not also get an advisory — one or the other, never both", () => {
    // Otherwise every real ruling would spam the warning list on every attack.
    const entries = compiledAndGated({ reason: REASON, accuracy: 1 });
    expect(entries).toHaveLength(1);
    expect((entries[0] as ModifierEffect).mod.advisory).toBeUndefined();
  });

  test("accuracy compiles to an attacker-side modifier carrying the signed value", () => {
    const entries = compiledAndGated({ reason: REASON, accuracy: 1 });
    expect(entries).toHaveLength(1);
    const mod = entries[0] as ModifierEffect;
    expect(mod.kind).toBe("modifier");
    expect(mod.mod.attackerAccuracy).toBe(1);
    // Unscoped by default — a ruling with no `verb` applies to any attack the carrier makes.
    expect(mod.mod.attackScope).toBeUndefined();
  });

  test("a negative accuracy is difficulty, carried through as a signed number (dice.ts cancels 1:1)", () => {
    const mod = compiledAndGated({ reason: REASON, accuracy: -2 })[0] as ModifierEffect;
    expect(mod.mod.attackerAccuracy).toBe(-2);
  });

  test("accuracy: 0 grants no math — it degrades to the advisory path rather than a zero-valued source", () => {
    // A `attackerAccuracy: 0` source would show up in `accuracyContributions` contributing
    // nothing, which reads to a player as a bug in the ruling.
    const entries = compiledAndGated({ reason: REASON, accuracy: 0 });
    expect(entries).toHaveLength(1);
    expect((entries[0] as ModifierEffect).mod.attackerAccuracy).toBeUndefined();
    expect((entries[0] as ModifierEffect).mod.advisory).toContain(REASON);
  });

  test("verb scopes the modifier through attackScope, which scopeAttackModifiers matches on", () => {
    const mod = compiledAndGated({ reason: REASON, accuracy: 1, verb: "ram" })[0] as ModifierEffect;
    expect(mod.mod.attackScope).toEqual({ verb: "ram" });
  });

  test("consumeOnAttack compiles to a DECLARED-phase self-removal naming its own status", () => {
    const entries = compiledAndGated({ reason: REASON, consumeOnAttack: true }, "Called Shot");
    expect(entries).toHaveLength(1);
    const trig = entries[0] as TriggeredEffect;
    expect(trig.kind).toBe("triggered");
    expect(trig.on).toBe("attack");
    // The phase is the double-fire-avoidance mechanism, and `declared` is what makes the ruling
    // burn on the ATTEMPT rather than only on a hit.
    expect(trig.match).toEqual({ family: "attack", phase: "declared" });
    expect(trig.effect).toEqual([{ op: "remove_status", status: "Called Shot", target: "self" }]);
  });

  test("the self-removal's `match` is never omitted — a match-less clause double-fires on a gather change", () => {
    const trig = compiledAndGated({ reason: REASON, consumeOnAttack: true })[0] as TriggeredEffect;
    expect(trig.match).toBeDefined();
    expect((trig.match as { phase?: string }).phase).toBe("declared");
  });

  test("accuracy + consumeOnAttack emit both clauses, modifier first", () => {
    const entries = compiledAndGated({ reason: REASON, accuracy: 1, consumeOnAttack: true });
    expect(entries.map((e) => e.kind)).toEqual(["modifier", "triggered"]);
  });

  test("the self-removal names the carrying status, so two differently-named rulings burn independently", () => {
    const a = compiledAndGated({ reason: REASON, consumeOnAttack: true }, "Called Shot")[0] as TriggeredEffect;
    const b = compiledAndGated({ reason: REASON, consumeOnAttack: true }, "Lucky Break")[0] as TriggeredEffect;
    expect(a.effect).toEqual([{ op: "remove_status", status: "Called Shot", target: "self" }]);
    expect(b.effect).toEqual([{ op: "remove_status", status: "Lucky Break", target: "self" }]);
  });
});

describe("unreachableRulingFacets — the gate that keeps the compiler from emitting dead clauses", () => {
  test("a compilable spec reports nothing", () => {
    expect(unreachableRulingFacets({ reason: REASON, accuracy: 1, consumeOnAttack: true })).toEqual([]);
    expect(unreachableRulingFacets({ reason: REASON, accuracy: 1, verb: "ram" })).toEqual([]);
  });

  test("extraDamage is NO LONGER reported — 2.1 widened the hit/crit gather", () => {
    // Inverted rather than deleted, like the verb+consumeOnAttack case below: re-adding the
    // refusal without removing the seam would redden here.
    expect(unreachableRulingFacets({ reason: REASON, extraDamage: { dice: { count: 1, sides: 6 } } })).toEqual([]);
  });

  test("an extraDamage that grants NOTHING is still reported, in every shape that reaches zero", () => {
    // Presence is not magnitude: `0d0` is what a CLI user typing `--damage-dice 0d0` produces,
    // and a presence check would wave it through into a clause that fires and adds zero.
    for (const extraDamage of [{}, { amount: 0 }, { dice: { count: 0, sides: 6 } }, { dice: { count: 0, sides: 0 } }]) {
      const found = unreachableRulingFacets({ reason: REASON, extraDamage });
      expect(found).toHaveLength(1);
      expect(found[0]).toContain("grants nothing");
    }
  });

  test("...and a spec that grants ANY damage is accepted", () => {
    for (const extraDamage of [{ amount: 1 }, { dice: { count: 1, sides: 6 } }, { dice: { count: 0, sides: 6 }, amount: 2 }]) {
      expect(unreachableRulingFacets({ reason: REASON, extraDamage })).toEqual([]);
    }
  });

  test("verb + consumeOnAttack is NO LONGER reported — 2.4 added AttackMatch.verb", () => {
    // Kept (inverted) rather than deleted: it pins that the gate actually drained, so re-adding
    // the refusal without removing the seam would redden here.
    expect(unreachableRulingFacets({ reason: REASON, accuracy: 1, verb: "ram", consumeOnAttack: true })).toEqual([]);
  });

  test("verb WITHOUT a trigger facet is fine — attackScope handles the modifier correctly", () => {
    expect(unreachableRulingFacets({ reason: REASON, accuracy: 1, verb: "ram" })).toEqual([]);
  });

  test("a verb-scoped consumeOnAttack compiles the verb onto BOTH halves", () => {
    // Both halves must be scoped: the accuracy to Ram via `attackScope`, the BURN to Ram via
    // `match.verb`. Scoping only one half lets an unrelated Skirmish spend a Ram-only bonus.
    const entries = compiledAndGated({ reason: REASON, accuracy: 1, verb: "ram", consumeOnAttack: true });
    const mod = entries.find((e) => e.kind === "modifier") as ModifierEffect;
    const trig = entries.find((e) => e.kind === "triggered") as TriggeredEffect;
    expect(mod.mod.attackScope).toEqual({ verb: "ram" });
    expect(trig.match).toEqual({ family: "attack", phase: "declared", verb: "ram" });
  });

  test("an unscoped consumeOnAttack emits NO verb — it burns on any attack, as before", () => {
    const trig = compiledAndGated({ reason: REASON, consumeOnAttack: true })[0] as TriggeredEffect;
    expect((trig.match as { verb?: string }).verb).toBeUndefined();
  });
});

describe("extraDamage compiles to a resolved-phase extra_damage atom (2.1)", () => {
  test("dice ride a hit-matched attack clause", () => {
    const entries = compiledAndGated({ reason: REASON, extraDamage: { dice: { count: 1, sides: 6 } } });
    expect(entries).toHaveLength(1);
    const trig = entries[0] as TriggeredEffect;
    // `hit: true` IS the phase selector — `hit` is undefined at the declared phase, so a strict
    // match against a boolean literal fails there and this fires exactly once, on a hit.
    expect(trig.match).toEqual({ family: "attack", hit: true });
    // `bonusDamage: true` is RAW's printed defined term (Core p.67 BONUS DAMAGE sidebar;
    // restated in COMBAT TERMINOLOGY, p.78): a GM typing "+1d6 damage on the hit" into a ruling
    // means exactly that, so an area attack halves it like any other bonus-damage rider.
    expect(trig.effect).toEqual([{ op: "extra_damage", bonusDamage: true, dice: { count: 1, sides: 6 } }]);
  });

  test("dice and a flat amount can both ride one clause", () => {
    const trig = compiledAndGated({ reason: REASON, extraDamage: { dice: { count: 2, sides: 6 }, amount: 1 } })[0] as TriggeredEffect;
    expect(trig.effect).toEqual([{ op: "extra_damage", bonusDamage: true, dice: { count: 2, sides: 6 }, amount: 1 }]);
  });

  test("a verb-scoped bonus scopes the damage clause too", () => {
    const trig = compiledAndGated({ reason: REASON, extraDamage: { amount: 2 }, verb: "ram" })[0] as TriggeredEffect;
    expect(trig.match).toEqual({ family: "attack", hit: true, verb: "ram" });
  });

  test("accuracy + extraDamage + consumeOnAttack emit all three clauses, in a stable order", () => {
    const entries = compiledAndGated({ reason: REASON, accuracy: 1, extraDamage: { amount: 2 }, consumeOnAttack: true });
    expect(entries.map((e) => e.kind)).toEqual(["modifier", "triggered", "triggered"]);
  });
});
