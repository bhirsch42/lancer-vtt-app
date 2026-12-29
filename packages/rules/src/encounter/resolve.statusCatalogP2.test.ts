/**
 * Status-catalog outcome-flip tests — the facet math
 * (`ModifierContribution` fields the resolver folds directly, no new atom/predicate op):
 *   - **Prone**: `targetAccuracy: +1` — Lock On's mirror, NOT consumed.
 *   - **Stunned**: `evasionCap: 5` — folded target-side at the defense read
 *     (`resolve/toHit.ts`'s `defenseFor`), weapon attacks only (E-DEFENSE untouched).
 *     (The auto-fail HULL/AGI half is proven in `effects/interpret.test.ts` and
 *     `contest.test.ts` — the two stat-typed roll sites; `save_ends` carries no stat.)
 *   - **Invisible**: `missChance: 0.5` — a pre-roll coin (`input.dice`) drawn
 *     strictly before the d20; the losing face early-outs to a pure-record `miss_chance`
 *     step, replay/undo-safe.
 *
 * Fixture style mirrors `resolve.a4.test.ts` (the status-modifier equivalence proof).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  emptyEncounter,
  invertSteps,
  type Combatant,
  type EncounterState,
  type MissChanceStep,
  type ToHitStep,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";

/** Opt into the effects engine with the default seed overlay (where statuses live). */
const EFFECTS: EffectsConfig = {};

/** A mech combatant: maxHp 10, evasion 8, edef 8, attackBonus +2 (grit). `statuses` overridable. */
function mech(id: string, statuses: string[] = [], over: Partial<Combatant["base"]> = {}): Combatant {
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
    statuses: statuses.map((name) => ({ name, expiry: { kind: "until_removed" } as const })),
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

function toHit(r: Resolved): ToHitStep {
  const s = r.steps.find((x): x is ToHitStep => x.op === "to_hit");
  if (!s) throw new Error("no to_hit step");
  return s;
}

// ── Prone: +1 Accuracy to attackers vs the carrier, NOT consumed ────────────────────

describe("Prone target (+1 Accuracy, status-catalog-completion 2.1)", () => {
  test("a miss that would land becomes a hit at the boundary (Lock On's exact math, mirrored)", () => {
    // d20=3 (+2) = 5 < 8 → would miss. Prone → net +1 accuracy: roll 1 d6=6 →
    // total 5+6 = 11 ≥ 8 → hit. dmg=4.
    const r = resolved(
      resolve({ state: arena(mech("A"), mech("B", ["Prone"])), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([3, 6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    const t = toHit(r);
    expect(t.d20).toBe(3);
    expect(t.accuracy).toBe(6);
    expect(t.total).toBe(11);
    expect(t.result).toBe("hit");
    expect(t.statusAccuracy).toEqual({ intent: 0, attacker: 0, target: 1 });
  });

  test("unlike Lock On, Prone is NOT consumed on a hit — no status_remove step, and it persists", () => {
    const state = arena(mech("A"), mech("B", ["Prone"]));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([3, 6, 4])), actorId: "authority", effects: EFFECTS }));
    expect(toHit(r).result).toBe("hit");
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.statuses).toEqual([{ name: "Prone", expiry: { kind: "until_removed" } }]);
  });

  test("the same d20 misses at baseline (no Prone) — the boundary really moved", () => {
    const r = resolved(
      resolve({ state: arena(mech("A"), mech("B")), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([3])), actorId: "authority", effects: EFFECTS }),
    );
    const t = toHit(r);
    expect(t.total).toBe(5);
    expect(t.result).toBe("miss");
  });
});

// ── Stunned: Evasion cap (weapon attacks only) ──────────────────────────────────────

describe("Stunned target — Evasion cap 5 (status-catalog-completion 2.2)", () => {
  test("an Evasion-8 Stunned target is hit by a total of 5 (capped defense) — outcome flip", () => {
    // Baseline (no Stunned): d20=3 (+2) = 5 < evasion 8 → miss, no damage die drawn.
    const baseline = resolved(
      resolve({ state: arena(mech("A"), mech("B")), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([3])), actorId: "authority", effects: EFFECTS }),
    );
    expect(toHit(baseline).result).toBe("miss");
    expect(toHit(baseline).defense).toBe(8);

    // Stunned: min(evasion 8, cap 5) = 5. SAME d20=3 (+2=5) now MEETS the capped defense.
    const r = resolved(
      resolve({ state: arena(mech("A"), mech("B", ["Stunned"])), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([3, 4])), actorId: "authority", effects: EFFECTS }),
    );
    const t = toHit(r);
    expect(t.d20).toBe(3);
    expect(t.total).toBe(5);
    expect(t.vs).toBe("evasion");
    expect(t.defense).toBe(5);
    expect(t.evasionCap).toBe(5);
    expect(t.result).toBe("hit");
  });

  test("a TECH attack (vs E-DEFENSE) ignores the Evasion cap entirely — E-DEFENSE untouched", () => {
    // B: evasion 8, edef 8, Stunned. A tech attack checks edef, never evasion/the cap.
    const r = resolved(
      resolve({
        state: arena(mech("A"), mech("B", ["Stunned"])),
        intent: ATTACK({ tech: true }),
        input: diceInputSource(scriptedDiceSource([3])),
        actorId: "authority",
        effects: EFFECTS,
      }),
    );
    const t = toHit(r);
    expect(t.vs).toBe("edef");
    expect(t.defense).toBe(8); // uncapped — the facet never touches E-DEFENSE.
    expect(t.evasionCap).toBeUndefined();
    expect(t.result).toBe("miss"); // same total(5) < edef(8) — no flip on the tech side.
  });
});

// ── Invisible: a pre-roll 50% coin, strictly before the d20 ─────────────────────────

describe("Invisible target — pre-roll 50% miss chance (status-catalog-completion 2.3)", () => {
  test("the MISS face (coin=1) early-outs to a pure-record miss_chance step — no to_hit, no dice past the coin", () => {
    const state = arena(mech("A"), mech("B", ["Invisible"]));
    // Only ONE value scripted: if the resolver drew the d20 anyway, scriptedDiceSource
    // would throw (exhausted) — proving the coin genuinely short-circuits before the roll.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "authority", effects: EFFECTS }));
    expect(r.steps).toEqual([{ op: "miss_chance", attacker: "A", target: "B", coin: 1, chance: 0.5 }]);
    expect(r.steps.some((s) => s.op === "to_hit")).toBe(false);
    expect(r.warnings.some((w) => w.toLowerCase().includes("invisible"))).toBe(true);
  });

  test("the PROCEED face (coin=2) resolves exactly as an ordinary attack — same d20/total/result as without Invisible", () => {
    // Baseline (no Invisible): d20=10 (+2=12 ≥ 8) → hit, dmg=4.
    const baseline = resolved(
      resolve({ state: arena(mech("A"), mech("B")), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "authority", effects: EFFECTS }),
    );
    expect(toHit(baseline).result).toBe("hit");

    // Invisible, coin=2 (proceed face) — the SAME d20/dmg draws follow identically.
    const r = resolved(
      resolve({ state: arena(mech("A"), mech("B", ["Invisible"])), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([2, 10, 4])), actorId: "authority", effects: EFFECTS }),
    );
    expect(r.steps.some((s) => s.op === "miss_chance")).toBe(false);
    const t = toHit(r);
    expect(t.d20).toBe(10);
    expect(t.total).toBe(12);
    expect(t.result).toBe("hit");
  });

  test("replay/undo: the recorded miss_chance step round-trips (no state change, undo restores, replay reproduces)", () => {
    const state = arena(mech("A"), mech("B", ["Invisible"]));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "authority", effects: EFFECTS }));
    const missStep = r.steps[0] as MissChanceStep;
    expect(missStep.op).toBe("miss_chance");

    // Applying it mutates nothing (record-only — B's HP/statuses are untouched).
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state).toEqual(state);

    // Undo (the reducer's inverse) is a no-op that restores the identical state.
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(state);

    // The raw inverted-step fold likewise round-trips (record-only steps invert to
    // nothing — `invertSteps` drops them, so applying zero inverse steps is a no-op).
    expect(invertSteps(r.steps)).toEqual([]);
    const replayed = applyResolved(state, r.steps);
    expect(replayed).toEqual(applied.state);
  });
});
