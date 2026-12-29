/**
 * Status-effect resolution tests. Drives `resolve` **through the effects-engine overlay**
 * (statuses are overlay seed entries; there is no separate `statusEffects` table) with
 * `scriptedDiceSource` against hand-computed fixtures:
 *   - **Impaired** attacker → +1 Difficulty (a difficulty d6 netted into the roll;
 *     a hit becomes a miss at the boundary at the *same* d20 — lower expected to-hit).
 *   - **Lock On** target → +1 Accuracy to the attacker who consumes it (the default); the lock
 *     clears after the attack, hit or miss (a `status_remove` step). Keeping it forgoes the +1.
 *   - **Impaired + Lock On** compose/cancel to net 0 through `netAccuracy` (no extra
 *     dice rolled).
 *   - **Stunned** attacker (advisory) → a warning, but resolution still proceeds and
 *     round-trips. (Prone's own advisory names its movement-gate delegate — its to-hit math is
 *     mechanized; see `resolve.statusCatalogP2.test.ts` for its outcome-flip proof.)
 *
 * The overlay path reproduces exactly the accuracy math, consume-on-hit behavior, advisory
 * warnings, and case-insensitive matching a hardcoded status table would. The status
 * contributions are recorded in the `to_hit` step (`statusAccuracy`) so the log is auditable.
 *
 * Mech-vs-mech, the ratified v1 cut. Fixture style mirrors `resolve.test.ts`.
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
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";

/** Opt into the effects engine with the default seed overlay (where statuses now live). */
const EFFECTS: EffectsConfig = {};

// ── fixtures (mirror resolve.test.ts) ───────────────────────────────────────────

/** A mech combatant: maxHp 10, evasion 8, attackBonus +2 (grit). `statuses` overridable. */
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
    // Lift legacy bare-name fixtures to status instances (E1, D7).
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
  const s = r.steps.find((x) => x.op === "to_hit");
  if (!s || s.op !== "to_hit") throw new Error("no to_hit step");
  return s;
}

// ── 3.1 Impaired: attacker rolls with +1 Difficulty ─────────────────────────────

describe("Impaired attacker (+1 Difficulty)", () => {
  test("same d20 that hits unimpaired misses while Impaired (lower expected to-hit)", () => {
    // Baseline: d20=6 (+2 bonus) = 8 == evasion 8 → hit (no extra dice).
    const baseline = resolved(
      resolve({ state: arena(mech("A"), mech("B")), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    expect(toHit(baseline).result).toBe("hit");

    // Impaired: net accuracy −1 → roll 1 difficulty d6, subtract its value. Same
    // d20=6 (+2 = 8) − diffd6=3 = total 5 < 8 → miss. The boundary moved against us.
    const r = resolved(
      resolve({ state: arena(mech("A", ["Impaired"]), mech("B")), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([6, 3])), actorId: "authority", effects: EFFECTS }),
    );
    const t = toHit(r);
    expect(t.d20).toBe(6);
    expect(t.accuracy).toBe(-3); // signed difficulty contribution.
    expect(t.total).toBe(5);
    expect(t.result).toBe("miss");
    // Auditable: the recorded status contribution shows where the −1 came from.
    expect(t.statusAccuracy).toEqual({ intent: 0, attacker: -1, target: 0 });
    // A miss records only the to_hit step.
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit"]);
  });

  test("Impaired composes with the intent's own accuracy through netAccuracy", () => {
    // intent +1 accuracy, attacker Impaired −1 → net 0 → NO extra dice rolled.
    // d20=6 (+2) = 8 == evasion → hit, no acc/diff die consumed. dmg=4.
    const r = resolved(
      resolve({ state: arena(mech("A", ["Impaired"]), mech("B")), intent: ATTACK({ accuracy: 1 }), input: diceInputSource(scriptedDiceSource([6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    const t = toHit(r);
    expect(t.accuracy).toBe(0); // net 0 → no die.
    expect(t.total).toBe(8);
    expect(t.result).toBe("hit");
    expect(t.statusAccuracy).toEqual({ intent: 1, attacker: -1, target: 0 });
  });
});

// ── 3.1 Lock On: attacker vs Locked-On target gets +1 Accuracy by consuming it ──

describe("Lock On target (+1 Accuracy, consumed by the attack)", () => {
  test("a miss that would land becomes a hit with Lock On's +1 accuracy", () => {
    // d20=3 (+2) = 5 < 8 → would miss. Lock On → net +1 accuracy: roll 1 d6=6 →
    // total 5+6 = 11 ≥ 8 → hit. dmg=4.
    const r = resolved(
      resolve({ state: arena(mech("A"), mech("B", ["Lock On"])), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([3, 6, 4])), actorId: "authority", effects: EFFECTS }),
    );
    const t = toHit(r);
    expect(t.d20).toBe(3);
    expect(t.accuracy).toBe(6);
    expect(t.total).toBe(11);
    expect(t.result).toBe("hit");
    expect(t.statusAccuracy).toEqual({ intent: 0, attacker: 0, target: 1 });
  });

  test("on a hit, Lock On is consumed — recorded as a status_remove step", () => {
    const state = arena(mech("A"), mech("B", ["Lock On"]));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([3, 6, 4])), actorId: "authority", effects: EFFECTS }));
    expect(toHit(r).result).toBe("hit");
    // The consume rides as a status_remove on the target (auto-consume v1 default).
    const remove = r.steps.find((s) => s.op === "status_remove");
    expect(remove).toMatchObject({ op: "status_remove", target: "B", status: "Lock On" });

    // Applying the resolution clears the lock from B.
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.statuses).toEqual([]);

    // applyResolved replay (rules-free) clears it identically.
    const replayed = applyResolved(state, r.steps);
    expect(replayed.combatants.B!.statuses).toEqual([]);
    expect(replayed).toEqual(applied.state);
  });

  test("on a MISS, a consumed Lock On still clears (RAW p.70: \"after that attack resolves\")", () => {
    // d20=1 (+2) = 3, Lock On +1 accuracy d6=1 → total 4 < 8 → miss. The +1 was taken, so it clears.
    const state = arena(mech("A"), mech("B", ["Lock On"]));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1, 1])), actorId: "authority", effects: EFFECTS }));
    expect(toHit(r).result).toBe("miss");
    expect(r.steps.find((s) => s.op === "status_remove")).toMatchObject({ target: "B", status: "Lock On" });
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.statuses).toEqual([]);
  });

  test("keeping Lock On forgoes its +1: the same roll that hits when consuming misses, and the lock stays", () => {
    // d20=3 (+2) = 5 < 8. Consuming adds the accuracy d6 (=6) → hit (test above); keeping rolls no d6.
    const state = arena(mech("A"), mech("B", ["Lock On"]));
    const intent = ATTACK({ choices: { "consume:Lock On": "keep" } });
    const r = resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([3, 6, 4])), actorId: "authority", effects: EFFECTS }));
    const t = toHit(r);
    expect(t.result).toBe("miss");
    expect(t.statusAccuracy).toEqual({ intent: 0, attacker: 0, target: 0 });
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);
  });

  test("consumed Lock On round-trips through undo (restored)", () => {
    const state = arena(mech("A"), mech("B", ["Lock On"]));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([3, 6, 4])), actorId: "authority", effects: EFFECTS }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.statuses).toEqual([]);
    // Undo (the reducer's inverse) restores the lock and the HP.
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(state);
    // And the raw inverted-step fold restores the status too.
    const back = applyResolved(applied.state, invertSteps(r.steps));
    expect(back.combatants.B!.statuses).toEqual([{ name: "Lock On", expiry: { kind: "until_removed" } }]);
  });
});

// ── 3.1 Impaired + Lock On compose / cancel ─────────────────────────────────────

test("Impaired attacker + Lock On target cancel to net 0 (no extra dice)", () => {
  // attacker Impaired −1, target Lock On +1 → net 0 → no acc/diff die rolled.
  // d20=6 (+2) = 8 == evasion → hit. dmg=4. Only 2 draws consumed (d20 + damage).
  const state = arena(mech("A", ["Impaired"]), mech("B", ["Lock On"]));
  const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([6, 4])), actorId: "authority", effects: EFFECTS }));
  const t = toHit(r);
  expect(t.accuracy).toBe(0); // net 0 → no die.
  expect(t.total).toBe(8);
  expect(t.result).toBe("hit");
  expect(t.statusAccuracy).toEqual({ intent: 0, attacker: -1, target: 1 });
  // Lock On is still consumed on the hit (the +1 was "spent").
  expect(r.steps.find((s) => s.op === "status_remove")).toMatchObject({ status: "Lock On" });
});

// ── 3.2 advisory gates (Decision 6): warned, never blocked ──────────────────────

describe("enforced statuses resolve without advisory warnings", () => {
  test("a Stunned attacker still resolves + round-trips, with no warning (the engine enforces Stunned)", () => {
    const state = arena(mech("A", ["Stunned"]), mech("B"));
    // d20=10 (+2 = 12 ≥ 8) → hit; dmg=4 → B 10 → 6. Stunned does NOT block a GM-resolved attack.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "authority", effects: EFFECTS }));
    expect(toHit(r).result).toBe("hit");
    expect(r.warnings).toEqual([]);

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(6);
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(state);
  });

  test("a Prone attacker: no warning, and its own Prone does not touch its attack math (targetAccuracy folds target-side)", () => {
    const state = arena(mech("A", ["Prone"]), mech("B"));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "authority", effects: EFFECTS }));
    expect(r.warnings).toEqual([]);
    expect(toHit(r).statusAccuracy).toEqual({ intent: 0, attacker: 0, target: 0 });
  });

  test("a Stunned attacker gets no accuracy contribution", () => {
    const state = arena(mech("A", ["Stunned"]), mech("B"));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "authority", effects: EFFECTS }));
    expect(toHit(r).statusAccuracy).toEqual({ intent: 0, attacker: 0, target: 0 });
  });
});

// ── case-insensitive status matching (free strings the GM typed) ─────────────────

test("status names match case-insensitively (lock on / LOCK ON / Lock On)", () => {
  for (const variant of ["lock on", "LOCK ON", "Lock On"]) {
    const state = arena(mech("A"), mech("B", [variant]));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([3, 6, 4])), actorId: "authority", effects: EFFECTS }));
    expect(toHit(r).statusAccuracy!.target).toBe(1);
    // The status_remove preserves the *stored* string exactly (matches apply_status).
    expect(r.steps.find((s) => s.op === "status_remove")).toMatchObject({ status: variant });
  }
});
