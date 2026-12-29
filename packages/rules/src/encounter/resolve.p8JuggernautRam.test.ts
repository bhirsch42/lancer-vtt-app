/**
 * t_juggernaut:1's action-scoped one-shot buff, the
 * ENGINE half: `attackScope: { verb }` on `ModifierContribution` + the pre-fold strip
 * (`modifiers.ts`'s `scopeAttackModifiers`) + `attackVerb` threaded into `resolve/attackModifiers.ts`'s
 * `atkMods` construction. Unit-tested at the REAL pre-roll fold site (`resolve/attackModifiers.ts`'s
 * `atkMods`, gathered via `seedPilotModifiers`'s `pilotEffectIds` vector — the SAME vector a
 * real mech's equipped talent reaches through), mirroring `resolve.p7BondedConfer.test.ts`'s
 * shape: drive the real `resolve()`, never a hand-built `EffectContext`/fold-function call.
 *
 * **Synthetic fixture, shaped like t_juggernaut:1's intended re-author — the pack re-author
 * itself is a SEPARATE, gated pack-writer window.** Per
 * `git show 4a83ea50:packs/core-rulebook/entries/talents/t_juggernaut:1/candidate.json`, two of
 * the entry's three clauses are ALREADY SHIPPED and irrelevant to what this file proves:
 *   1. An `on_action_taken` clause (`action_identity: "boost"`) sets a `"Juggernaut Charged"`
 *      status on self, `until: source_next_turn_start` — already live.
 *   2. An `on_hit` clause (gated on holding "Juggernaut Charged" AND the `chose("ram_push",…)`
 *      proxy that proves the on_hit fire is specifically a Ram) applies the +2 knockback rider
 *      and removes the marker — already live.
 * The THIRD clause is the one the retired entry file's `demands` array (cited above) names as unreachable without
 * `attackScope`: a `modifier` clause, gated on holding "Juggernaut Charged", contributing
 * `attackerAccuracy: 1` SCOPED to `attackScope: { verb: "ram" }` — so the +1 lands on the
 * marked Ram and NOTHING ELSE the charged mech might attack with. That's the ONE clause this
 * file's `JUGGERNAUT` fixture carries; clauses 1+2 are omitted as irrelevant to this fold.
 *
 * **The discriminating negative is mandatory**: a green "Ram gets +1"
 * test alone passes against an unscoped over-grant (`attackScope` doing nothing) just as
 * easily as against a correctly-scoped one. The "same charged mech, non-Ram attack, +0" test
 * is what actually proves the strip, not just the addition.
 *
 * **Two describe blocks, two different claims.** The first proves `attackScope` scopes the ONE
 * facet t_juggernaut:1 authors (`attackerAccuracy`). The second proves the strip covers its whole
 * DOMAIN, which a narrow strip does not: see that block's own
 * header for the over-grant it closes and why each mismatch assertion is paired with a match
 * control.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

const GM = "gm";

function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

// The one NEW clause this project's engine half exists to make reachable — see the header for
// why clauses 1+2 (already shipped) are omitted.
const JUGGERNAUT: OverlayEntry = {
  id: "t_juggernaut:1",
  effects: [
    {
      kind: "modifier",
      condition: { op: "has_status", who: "self", status: "Juggernaut Charged" },
      mod: { attackerAccuracy: 1, attackScope: { verb: "ram" } },
    },
  ],
};
const OVERLAY = { ...SEED_OVERLAY, [JUGGERNAUT.id]: JUGGERNAUT };
const EFFECTS: EffectsConfig = { overlay: OVERLAY };

/** A mech holding the Juggernaut talent AND the "charged" marker clause 1 (already shipped) sets after a Boost. */
function chargedMech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  const c = mech(id, { pilotEffectIds: [JUGGERNAUT.id], ...over });
  c.statuses = [{ name: "Juggernaut Charged", expiry: { kind: "turn", edge: "start", who: "source" } }];
  return c;
}

const RAM_ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: "act_ram",
  accuracy: 0,
  ...over,
});

const WEAPON: WeaponProfile = { id: "mw_test_juggernaut_skirmish", name: "Test Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
const SKIRMISH_ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: WEAPON.id,
  accuracy: 0,
  ...over,
});

const toHit = (steps: readonly { op: string }[]) =>
  steps.find((s) => s.op === "to_hit") as
    | { statusAccuracy?: { attacker: number; target: number }; advantageDrop?: number }
    | undefined;

const damage = (steps: readonly { op: string }[]) =>
  steps.find((s) => s.op === "damage") as { dtype?: string; dice?: number[]; preMitigation?: number } | undefined;

describe("t_juggernaut:1 engine half — attackScope-gated attackerAccuracy at the REAL pre-roll fold (resolve/attackModifiers.ts atkMods, gathered via seedPilotModifiers)", () => {
  test("POSITIVE: a charged mech's Ram (act_ram) gets the +1 Accuracy", () => {
    const s = arena(chargedMech("A"), mech("B"));
    // d20=10; netAcc=1 draws exactly ONE accuracy d6 (5) — its value IS the bonus (not summed
    // with anything else). total = 10 + 5 + 2(attackBonus) = 17 >= 5 evasion -> hit; Ram emits
    // no weapon damage, so no further dice are drawn.
    const r = resolved(resolve({ state: s, intent: RAM_ATTACK(), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    expect(toHit(r.steps)?.statusAccuracy?.attacker).toBe(1);
  });

  test("NEGATIVE CONTROL: the SAME charged mech's non-Ram attack (an ordinary Skirmish) gets +0 — the discriminating assertion", () => {
    const s = arena(chargedMech("A", { weapons: [WEAPON] }), mech("B"));
    // d20=10; netAcc=0 (attackScope strips it — this is a Skirmish, not a Ram) draws NO
    // accuracy die. total = 10 + 2(attackBonus) = 12 >= 5 evasion -> hit; 1 kinetic damage die
    // (4) is drawn next — a stray/unconsumed scripted die would throw, so this also proves no
    // accuracy die was drawn.
    const r = resolved(resolve({ state: s, intent: SKIRMISH_ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects: EFFECTS }));
    expect(toHit(r.steps)?.statusAccuracy?.attacker).toBe(0);
  });

  test("CONTROL: an UNCHARGED mech's Ram gets +0 — the marker's own condition still gates it, attackScope doesn't bypass it", () => {
    const uncharged = mech("A", { pilotEffectIds: [JUGGERNAUT.id] }); // holds the talent, but never Boosted
    const s = arena(uncharged, mech("B"));
    const r = resolved(resolve({ state: s, intent: RAM_ATTACK(), input: diceInputSource(scriptedDiceSource([10])), actorId: "atk", effects: EFFECTS }));
    expect(toHit(r.steps)?.statusAccuracy?.attacker).toBe(0);
  });
});

/**
 * **The strip's DOMAIN, not just its one shipped facet.** The block above proves `attackScope`
 * scopes `attackerAccuracy`. It does NOT prove the strip is *complete*, and a strip that isn't is
 * an over-grant: destructuring `attackerAccuracy` alone off a mismatched modifier leaves every
 * other attack-side facet standing, so a clause authored
 * `{ attackScope: { verb: "ram" }, overrideDamageType: "energy" }` reads as correctly Ram-scoped,
 * classifies `mechanized` by `coverage.ts`, and retypes every attack the carrier makes. The two
 * roll replacements (advantage, maximize) scope themselves with `match.verb` instead, pinned in
 * the same MISMATCH/MATCH shape below. `scopeSaveModifiers` avoids exactly that by stripping its WHOLE domain (both save/check
 * facets).
 *
 * Each test below pairs a **MISMATCH** (the discriminating assertion — red against the narrow
 * strip) with a **MATCH control** on the SAME facet. The control is what makes the mismatch
 * non-vacuous: without it, "the facet didn't apply" could just as well mean the facet never
 * reaches this fold at all, and the assertion would be measuring nothing.
 *
 * Every facet exercised here is one `resolve/attack.ts` genuinely reads back off an attacker-side
 * fold. The six TARGET-side members of `ATTACK_SCOPED_FACETS` (`targetAccuracy`,
 * `consumeOnHit`, `ignoreTargetArmor`, `doubleDamage`, `evasionCap`, `missChance`) are
 * deliberately NOT tested: the strip is applied only to the attacker-side lists today, and
 * `foldModifiers(…, "attacker")` never reads any of them, so no test could distinguish
 * stripping them from not — they are in the constant for the future-proofing reason its doc
 * gives, and an assertion pretending to prove them would be exactly the vacuous kind.
 */
describe("attackScope strips the WHOLE attack-resolution facet domain, not just attackerAccuracy", () => {
  /** A charged-marker-gated modifier clause carrying whatever facets a given test needs. */
  function scopedEntry(id: string, mod: Record<string, unknown>): OverlayEntry {
    return {
      id,
      effects: [
        {
          kind: "modifier",
          condition: { op: "has_status", who: "self", status: "Juggernaut Charged" },
          mod,
        } as OverlayEntry["effects"][number],
      ],
    };
  }

  /** A charged-marker-gated roll replacement scoped to `verb` (`match.verb`, the roll's own scoping). */
  function scopedRoll(id: string, r: { roll: "attack" | "damage"; op: "advantage" | "maximize"; verb: "ram" | "skirmish" }): OverlayEntry {
    return {
      id,
      effects: [
        {
          kind: "replacement",
          name: id,
          on: "roll",
          roll: r.roll,
          condition: { op: "has_status", who: "self", status: "Juggernaut Charged" },
          match: { family: "attack", verb: r.verb },
          instead: { op: r.op },
        } as OverlayEntry["effects"][number],
      ],
    };
  }

  /** The charged mech + a Skirmish-capable weapon, holding exactly the one entry under test. */
  function fixture(entry: OverlayEntry): { state: EncounterState; effects: EffectsConfig } {
    const a = mech("A", { pilotEffectIds: [entry.id], weapons: [WEAPON] });
    a.statuses = [{ name: "Juggernaut Charged", expiry: { kind: "turn", edge: "start", who: "source" } }];
    return { state: arena(a, mech("B")), effects: { overlay: { ...SEED_OVERLAY, [entry.id]: entry } } };
  }

  // ---- advantage (an attack-roll replacement, scoped by `match.verb`) -----------------------
  // Scripted [10, 3, 4] is deliberately over-provisioned so BOTH paths run to completion and the
  // failure is a clean assertion diff, never a dice-starvation throw: with advantage the resolver
  // draws two d20s (10, 3 — keeps 10, records 3 as `advantageDrop`) then one damage die (4);
  // without it, one d20 (10) then one damage die (3), leaving `4` unconsumed (harmless —
  // `scriptedDiceSource` throws only on exhaustion). Either way total = 10 + 2 = 12, a plain hit.

  test("MISMATCH: a ram-scoped advantage replacement does NOT grant advantage on a Skirmish", () => {
    const { state, effects } = fixture(scopedRoll("t_scoped_adv:1", { roll: "attack", op: "advantage", verb: "ram" }));
    const r = resolved(resolve({ state, intent: SKIRMISH_ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 4])), actorId: "atk", effects }));
    // One d20 drawn, nothing dropped. Against the narrow (attackerAccuracy-only) strip this is
    // `3` — the second d20 the over-granted advantage drew.
    expect(toHit(r.steps)?.advantageDrop).toBeUndefined();
  });

  test("MATCH control: the SAME replacement, scoped to skirmish, DOES grant advantage on a Skirmish", () => {
    const { state, effects } = fixture(scopedRoll("t_scoped_adv:1", { roll: "attack", op: "advantage", verb: "skirmish" }));
    const r = resolved(resolve({ state, intent: SKIRMISH_ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 4])), actorId: "atk", effects }));
    expect(toHit(r.steps)?.advantageDrop).toBe(3);
  });

  // ---- `overrideDamageType` (attacker-side, pre-roll `atkMods`) -----------------------------
  // The cleanest discriminator in the file: the two paths draw the IDENTICAL dice (d20 then one
  // damage die), so the only difference between stripped and over-granted is the recorded type.

  test("MISMATCH: a ram-scoped modifier's overrideDamageType does NOT retype a Skirmish's damage", () => {
    const { state, effects } = fixture(scopedEntry("t_scoped_dtype:1", { attackScope: { verb: "ram" }, overrideDamageType: "explosive" }));
    const r = resolved(resolve({ state, intent: SKIRMISH_ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects }));
    // The weapon's own frozen kinetic type. Against the narrow strip this is `"explosive"`.
    expect(damage(r.steps)?.dtype).toBe("kinetic");
  });

  test("MATCH control: the SAME facet, scoped to skirmish, DOES retype a Skirmish's damage", () => {
    const { state, effects } = fixture(scopedEntry("t_scoped_dtype:1", { attackScope: { verb: "skirmish" }, overrideDamageType: "explosive" }));
    const r = resolved(resolve({ state, intent: SKIRMISH_ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects }));
    expect(damage(r.steps)?.dtype).toBe("explosive");
  });

  // ---- `advisory` (attacker-side, pre-roll `atkMods` → the resolution's `warnings`) ----------

  test("MISMATCH: a ram-scoped modifier's advisory does NOT surface on a Skirmish", () => {
    const { state, effects } = fixture(scopedEntry("t_scoped_advisory:1", { attackScope: { verb: "ram" }, advisory: "charged ram rider" }));
    const r = resolved(resolve({ state, intent: SKIRMISH_ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects }));
    expect(r.warnings).not.toContain("charged ram rider");
  });

  test("MATCH control: the SAME facet, scoped to skirmish, DOES surface on a Skirmish", () => {
    const { state, effects } = fixture(scopedEntry("t_scoped_advisory:1", { attackScope: { verb: "skirmish" }, advisory: "charged ram rider" }));
    const r = resolved(resolve({ state, intent: SKIRMISH_ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects }));
    expect(r.warnings).toContain("charged ram rider");
  });

  // ---- maximize (a damage-roll replacement, scoped by `match.verb`) ------------------------
  // A roll replacement is not a modifier facet, so `attackScope` doesn't reach it: it scopes
  // itself with `match.verb`, which the roll's facts carry. Needs a crit
  // (`total >= 20`): d20 = 19 + attackBonus 2 = 21. Scripted [19, 1, 2] covers both paths —
  // maximized takes the die's max face and draws NOTHING (leaving 1 and 2 unconsumed), while the
  // honest crit double-rolls 1d6 (1, 2) and keeps the higher, so `dice` is `[2]`.

  test("MISMATCH: a ram-scoped maximize replacement does NOT maximize a Skirmish crit's damage", () => {
    const { state, effects } = fixture(scopedRoll("t_scoped_max:1", { roll: "damage", op: "maximize", verb: "ram" }));
    const r = resolved(resolve({ state, intent: SKIRMISH_ATTACK(), input: diceInputSource(scriptedDiceSource([19, 1, 2])), actorId: "atk", effects }));
    // The honest crit keep-highest. Unscoped, the maximize would make this `[6]`.
    expect(damage(r.steps)?.dice).toEqual([2]);
  });

  test("MATCH control: the SAME replacement, scoped to skirmish, DOES maximize a Skirmish crit's damage", () => {
    const { state, effects } = fixture(scopedRoll("t_scoped_max:1", { roll: "damage", op: "maximize", verb: "skirmish" }));
    const r = resolved(resolve({ state, intent: SKIRMISH_ATTACK(), input: diceInputSource(scriptedDiceSource([19, 1, 2])), actorId: "atk", effects }));
    expect(damage(r.steps)?.dice).toEqual([6]);
  });
});
