/**
 * Entry test — `t_juggernaut:1` (Juggernaut rank 1): "When you Boost, your next Ram before the
 * start of your next turn gains +1 Accuracy and knocks your target back an additional 2
 * spaces."
 *
 * **FULLY MECHANIZED as of `ll0-dsl-primitives-8` Phase 2 (2026-08-05).** Through Primitives
 * V–VII this entry shipped as a KNOCKBACK-ONLY partial and this entry test's job was to prove the
 * accuracy half *didn't* land; the third clause (`attackScope`) closed that gap, so the file's
 * central assertion is now inverted — see "What changed, and why" below.
 *
 * **The three-clause design, and why each clause has the shape it does:**
 *   - `on_action_taken` fires from the ROOM (`fireActionTaken`), AFTER a resolution has
 *     already fully committed, and carries NO target/victim reference at all (`primaryTarget:
 *     carrierId` — self only). So a knockback rider CANNOT be applied there (no victim to
 *     push). Instead: Boost's `on_action_taken` fire only SETS a `Juggernaut Charged` marker;
 *     the actual knockback fires from a NORMAL `on_hit` clause (correct attacker/target
 *     context, the same trigger point RAM's own Prone/push rider fires from).
 *   - `on_hit` has no `action_identity`/`actionId` fact at all (only `on_action_taken`'s own
 *     context carries it) — so "is this hit specifically from a Ram" needs a DIFFERENT signal:
 *     the `chose("ram_push", ...)` ledger proxy (P1's fact ledger, reused). RAM's own seed
 *     entry ALWAYS decides `ram_push` (recorded or the silent "no_push" default) before this
 *     talent's own `on_hit` clause evaluates (gather order: weapon handlers before pilot-effect
 *     handlers, plus an explicit `priority: -1` as a hard guarantee) — so `or(chose("ram_push",
 *     "push"), chose("ram_push","no_push"))` reliably, provably identifies a Ram resolution and
 *     ONLY a Ram resolution.
 *   - **`+1 Accuracy` now lands, via a THIRD clause: a `modifier` gated on the marker,
 *     contributing `{ attackerAccuracy: 1, attackScope: { verb: "ram" } }`.** The pre-roll
 *     `atkMods` fold derives the in-flight attack's own RAW verb (`actionIdForAttackLike`) and
 *     runs the whole attacker-side modifier list through `scopeAttackModifiers` first, so a
 *     verb mismatch STRIPS the contribution's attack-resolution facets rather than over-granting
 *     them. The routes the old probe ruled out are still ruled out — the gap closed by putting
 *     the verb on the CONTRIBUTION, not in a predicate.
 *
 * **What changed, and why (`ll0-dsl-primitives-8`, this file's extension).** The old test "the
 * ACCURACY did NOT land: a boosted+charged Ram's to-hit total matches an UNBOOSTED baseline
 * exactly" asserted the *partial* — it was a faithful record of a real gap, and it is now
 * FALSE, so it is REPLACED (not weakened) by its positive twin below. Three fixtures also had
 * their `scriptedDiceSource` budgets widened by exactly one d6: a charged Ram now genuinely
 * draws an accuracy die it never drew before, and an under-scripted fixture throws on
 * exhaustion rather than asserting anything.
 *
 * **The Accuracy die mechanic, because the magnitude assertions depend on it.** Lancer rolls
 * one d6 **per point** of Accuracy and keeps the single HIGHEST — a +2 is not `1+1`, it is
 * "two dice, best one." So the recorded `accuracy` on a +1 attack IS the one die's face, and
 * the *number of dice drawn* is the honest witness of the bonus's magnitude: every fixture
 * below scripts exactly `[d20, …]` + one d6 for a +1, so an over-grant to +2 would draw a
 * SECOND d6 and die on `scriptedDiceSource: exhausted` instead of quietly summing to a
 * plausible-looking total.
 *
 * **Reachability convention** (`decisions/0083`): the fixture carries the entry via
 * `base.pilotEffectIds` — WHERE A TALENT REALLY LIVES — legitimately (talents are
 * pilotEffectIds-borne by nature), verified by `verifyEntryCarrier`.
 *
 * **This entry test proves, off the SHIPPED sidecar entry:** (1) a REAL Boost fire
 * (`resolveActionTakenTrigger`, not a hand-stamped status) sets the marker; (2) the marked Ram
 * gets **+1 Accuracy**, attributed to THIS talent in the recorded `accuracyContributions`
 * provenance, drawing exactly ONE accuracy d6; (3) **the discriminating control** — the SAME
 * charged mech's ordinary Skirmish gets **+0**, so the buff is verb-scoped and not an
 * unscoped over-grant; (4) the marker gate still holds (an uncharged Ram gets +0 and no extra
 * knockback); (5) the knockback rider fires and consumes the marker on a Ram, and survives a
 * non-Ram hit for a later genuine Ram.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ForcedMoveStep, type WeaponProfile } from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolve,
  resolveActionTakenTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
  verifyEntryCarrier,
  type EffectsConfig,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_juggernaut:1";
const GM = "gm";

const SKIRMISH_WEAPON: WeaponProfile = {
  id: "mw_test_fist",
  name: "Test Knuckles",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "threat", val: 1 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

/** The talent carrier — carries juggernaut WHERE A TALENT REALLY LIVES: `base.pilotEffectIds`. */
function attacker(id: string, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [SKIRMISH_WEAPON],
      pilotEffectIds: [ENTITY_ID],
    },
    current: { hp: 20, heat: 0 },
    statuses,
  };
}

function target(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: Resolved | { kind: string }): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r as Resolved;
}

const RAM_INTENT = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: "act_ram",
  accuracy: 0,
  ...over,
});

const SKIRMISH_INTENT = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: SKIRMISH_WEAPON.id,
  accuracy: 0,
  ...over,
});

/** The recorded to-hit step, narrowed to the accuracy facets these tests read. */
type AccuracyContribution = { name: string; carrier: string; side: "attacker" | "target"; value: number };
const toHit = (steps: readonly { op: string }[]) =>
  steps.find((s) => s.op === "to_hit") as
    | { accuracy: number; total: number; statusAccuracy?: { attacker: number; target: number }; accuracyContributions?: AccuracyContribution[] }
    | undefined;

describe("t_juggernaut:1 — Boost charges a verb-scoped +1 Accuracy AND a +2 knockback on the next Ram (LL0 DSL Primitives VIII, Phase 2)", () => {
  const entry = loadEntry(ENTITY_ID);
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: entry } };

  /**
   * The REAL Boost path: fire `on_action_taken` through `resolveActionTakenTrigger` and FOLD
   * its command into state, rather than hand-stamping a `Juggernaut Charged` status. That
   * distinction is the point of a reachability entry test — a hand-stamped marker would prove the
   * modifier clause reads a status, not that this talent can ever get one at a real table.
   */
  function boostedArena(): EncounterState {
    let state = arena(attacker("A"), target("B"));
    const boost = resolveActionTakenTrigger({ state, carrierId: "A", actionId: "boost", input: diceInputSource(scriptedDiceSource([])), overlay: EFFECTS.overlay });
    if (boost === null) throw new Error("expected the Boost on_action_taken trigger to fire");
    state = unwrap(applyEncounter(state, boost.command)).state;
    if (!state.combatants["A"]!.statuses.some((s) => s.name === "Juggernaut Charged")) {
      throw new Error("expected the real Boost fire to leave A holding Juggernaut Charged");
    }
    return state;
  }

  test("the shipped entry schema-validates as THREE clauses (marker-set, knockback rider, attackScope-gated accuracy)", () => {
    expect(entry.effects).toHaveLength(3);
    // The clause this project added — pinned by shape, since it is what every accuracy
    // assertion below is actually driving.
    expect(entry.effects[2]).toEqual({
      kind: "modifier",
      condition: { op: "has_status", who: "self", status: "Juggernaut Charged" },
      mod: { attackerAccuracy: 1, attackScope: { verb: "ram" } },
    });
  });

  test("reachability convention: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(attacker("A"), target("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "talent" });
  });

  test("Boost (on_action_taken) grants the Juggernaut Charged marker", () => {
    const state = arena(attacker("A"));
    const r = resolveActionTakenTrigger({ state, carrierId: "A", actionId: "boost", input: diceInputSource(scriptedDiceSource([])), overlay: EFFECTS.overlay });
    if (r === null) throw new Error("expected a fired resolution, got null");
    expect(r.steps).toEqual([{ op: "status_add", target: "A", status: "Juggernaut Charged", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" }]);
  });

  test("a MARKED Ram HIT: knocks back an ADDITIONAL 2 spaces (forced_move), and consumes the marker", () => {
    let state = arena(attacker("A", [{ name: "Juggernaut Charged", expiry: { kind: "turn", edge: "start", who: "source" }, source: "A" }]), target("B"));
    // Two draws: the d20, then the ONE accuracy d6 the charged Ram now legitimately draws
    // (clause 3, shipped `ll0-dsl-primitives-8`). A Ram deals no weapon damage, so that's all.
    const r = resolved(
      resolve({ state, intent: RAM_INTENT(), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }),
    );
    const push = r.steps.filter((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(push).toHaveLength(1);
    expect(push[0]).toMatchObject({ target: "B", distance: 2 });
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === "Juggernaut Charged")).toBe(true);

    state = unwrap(applyEncounter(state, r.command)).state;
    expect(state.combatants["A"]!.statuses.some((s) => s.name === "Juggernaut Charged")).toBe(false);
  });

  test("a MARKED Ram HIT that takes its own push: the two pushes chain, so B lands 3 spaces away (ll1-features 7.2)", () => {
    // On a square board A at (0,5), B adjacent at (1,5). The Ram's push takes B to (2,5); rank 1's
    // extra 2 then runs from there, not from the pre-push (1,5), and ends on (4,5).
    let state = emptyEncounter("enc", "Arena", "2d-square");
    const charged = attacker("A", [{ name: "Juggernaut Charged", expiry: { kind: "turn", edge: "start", who: "source" }, source: "A" }]);
    for (const c of [{ ...charged, pos: squareCell(0, 5) }, { ...target("B"), pos: squareCell(1, 5) }]) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: GM, combatant: c })).state;
    const r = resolved(resolve({ state, intent: RAM_INTENT({ choices: { ram_push: "push" } }), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    const pushes = r.steps.filter((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(pushes.map((p) => [p.from, p.to])).toEqual([
      [squareCell(1, 5), squareCell(2, 5)],
      [squareCell(2, 5), squareCell(4, 5)],
    ]);
    state = unwrap(applyEncounter(state, r.command)).state;
    expect(state.combatants["B"]!.pos).toEqual(squareCell(4, 5));
  });

  test("THE ACCURACY LANDS: Boost → Ram gets +1 Accuracy, attributed to this talent, drawing EXACTLY ONE accuracy d6", () => {
    const state = boostedArena();
    // Scripted [d20, one d6] and nothing more. The bonus's MAGNITUDE is witnessed by the draw
    // count, not by a total: Lancer rolls one d6 per point and keeps the highest, so a +2
    // over-grant would draw a SECOND d6 and die on `scriptedDiceSource: exhausted` here.
    const r = resolved(resolve({ state, intent: RAM_INTENT(), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    const hit = toHit(r.steps);
    expect(hit?.statusAccuracy?.attacker).toBe(1);
    // The recorded accuracy IS the single kept d6's face — never a sum of per-point dice.
    expect(hit?.accuracy).toBe(5);
  });

  test("THE ACCURACY LANDS — provenance: the recorded contribution names THIS talent as the source, exactly once, on the attacker side", () => {
    const state = boostedArena();
    const r = resolved(resolve({ state, intent: RAM_INTENT(), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    // A separate test from the magnitude one deliberately: if these shared a body, the first
    // failing expect would abort and the provenance claim would never witness its own red.
    expect((toHit(r.steps)?.accuracyContributions ?? []).filter((c) => c.side === "attacker")).toEqual([
      { name: ENTITY_ID, carrier: "A", side: "attacker", value: 1 },
    ]);
  });

  test("DISCRIMINATING CONTROL: the SAME charged mech's non-Ram attack (an ordinary Skirmish) gets +0 Accuracy — the attackScope verb strip", () => {
    const state = boostedArena();
    // Without the verb strip this is an unscoped over-grant: the fold would hand the Skirmish
    // the same +1, draw an accuracy d6 between the d20 and the damage die, and exhaust this
    // 2-draw fixture. So the scripting itself is half the discrimination; the assertion is the
    // other half. (d20 15 + attackBonus 2 = 17 >= B's evasion 0 -> hit; 1d6 kinetic damage.)
    //
    // RED-WITNESSED, both halves, one engine site at a time (`ll0-dsl-primitives-8`): making
    // `scopeAttackModifiers` (modifiers.ts:479) a no-op reddens this exactly-scripted fixture
    // as a dice-exhaustion throw; re-running the SAME mutation against a deliberately
    // over-scripted `[15, 1, 3]` reddens the ASSERTION itself (`attacker` 0 -> 1), so the
    // expect below is discriminating on its own and not merely riding the dice budget.
    const r = resolved(resolve({ state, intent: SKIRMISH_INTENT(), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: EFFECTS }));
    expect(toHit(r.steps)?.statusAccuracy?.attacker).toBe(0);
    expect(toHit(r.steps)?.accuracyContributions ?? []).toEqual([]);
  });

  test("control: an UNMARKED Ram hit (no prior Boost) gets NO extra knockback and NO accuracy — the marker's own has_status gate, which attackScope does not bypass", () => {
    const state = arena(attacker("A"), target("B"));
    const r = resolved(resolve({ state, intent: RAM_INTENT(), input: diceInputSource(scriptedDiceSource([10])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.filter((s) => s.op === "forced_move")).toHaveLength(0);
    expect(toHit(r.steps)?.statusAccuracy?.attacker).toBe(0);
  });

  test("control: a MARKED Skirmish hit (NOT a Ram) gets no extra knockback, and the marker SURVIVES for a later genuine Ram", () => {
    let state = arena(attacker("A", [{ name: "Juggernaut Charged", expiry: { kind: "turn", edge: "start", who: "source" }, source: "A" }]), target("B", { evasion: 0 }));
    const skirmish = resolved(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: SKIRMISH_WEAPON.id, accuracy: 0 } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(skirmish.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(skirmish.steps.some((s) => s.op === "status_remove" && s.status === "Juggernaut Charged")).toBe(false);
    // Fold the Skirmish's steps in (marker untouched) and NOW fire a real Ram — it still charges.
    state = unwrap(applyEncounter(state, skirmish.command)).state;
    expect(state.combatants["A"]!.statuses.some((s) => s.name === "Juggernaut Charged")).toBe(true);

    // Two draws again: the surviving marker means this Ram DOES draw its accuracy d6.
    const ram = resolved(resolve({ state, intent: RAM_INTENT(), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    expect(ram.steps.filter((s) => s.op === "forced_move")).toHaveLength(1);
  });

  test("control: without the talent in the overlay, a marked-status fixture (impossible in practice, but isolates the atom) never fires the rider", () => {
    const state = arena(attacker("A", [{ name: "Juggernaut Charged", expiry: { kind: "turn", edge: "start", who: "source" }, source: "A" }]), target("B"));
    const r = resolved(
      resolve({ state, intent: RAM_INTENT(), input: diceInputSource(scriptedDiceSource([10])), actorId: "atk", effects: { overlay: SEED_OVERLAY } }),
    );
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });
});
