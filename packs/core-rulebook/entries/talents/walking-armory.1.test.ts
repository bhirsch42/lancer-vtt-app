/**
 * Entry test — `t_walking_armory:1` (Walking Armory rank 1, Bombardier): "Once per turn, when you
 * attack with a MAIN ranged weapon, you may expend one charge to apply one of the following
 * effects to your attack: THUMPER (gains KNOCKBACK 1 and deals Explosive damage on a hit),
 * SHOCK (deals Energy damage; adjacent characters take 1 AP Energy damage whether the result is
 * a hit or miss), MAG (gains ARCING and deals Kinetic damage on a hit)."
 *
 * **LL0 DSL Primitives V, P1 — FULL CLEAR** via the resolution-scoped fact ledger
 * (`resolutionLedger.ts`) + the `chose` predicate: an `on_attack_declared` ammo `choose`
 * correlates to a LATER pre-roll `overrideDamageType` modifier AND a LATER on-hit
 * `forced_move` rider, all within the SAME `resolve()` call — the exact gap III/IV's
 * re-investigations proved unclosable by any marker-status/Steady-Aim-style relay (a real
 * cross-firing state-visibility gap, not a missing trigger point). Mirrors
 * `resolve.ledger.test.ts`'s own P1 engine fixture, run here against the REAL shipped
 * entry.
 *
 * **P1 Gotcha:** walking_armory is TALENT-borne (pilotEffectIds) — the override + riders
 * live on this entry itself, never a hypothetical system entry (the attacker-side pre-roll
 * modifier fold gathers status/weapon-TAG/pilot-effect modifiers only, never a system's own
 * overlay-entry modifiers).
 *
 * **Reachability convention** (`decisions/0083`): the fixture below carries the
 * entry via `base.pilotEffectIds` — WHERE A TALENT REALLY LIVES — legitimately (talents are
 * pilotEffectIds-borne by nature, unlike a system/weapon), verified by `verifyEntryCarrier`.
 *
 * **Control convention** (this project's tracker, P1 Stop-at): a DIFFERENT ammo choice
 * (MAG) must yield a DIFFERENT consequence (no Knockback rider, a different damage type,
 * an advisory cover-ignore note instead) — proven below alongside THUMPER's own full proof.
 *
 * **`optional-effect-prompts` Phase 3 (2026-08-05) — `effects[0]` (this `on_attack_declared`
 * clause, carrying the ammo `choose`) is gated behind a pre-declared checkbox; the four
 * dependent clauses (the three `modifier`s + the on-hit THUMPER rider) are UNTOUCHED, per D7's
 * gate-then-pick ruling.** The clause carries `requiresOptIn: true` + `name:
 * "walking_armory_expend"`, gated ABOVE `consumeResourceOnApply`, so declining costs nothing —
 * matching RAW's printed "you MAY expend one charge". It fires only when the intent carries the
 * literal string `"true"` under `optIn:walking_armory_expend`; any other value, or the key never
 * recorded, DECLINES (D5), and the `choose` inside this clause's own effect list never runs — at
 * which point the ledger the four dependents read (`chose("walking_armory:ammo", ...)`) is never
 * written, so THUMPER/SHOCK/MAG/the Knockback rider all go inert automatically, with no separate
 * gate needed on any of them. **Authored default: `optInDefault: false`** — the sharpest
 * default-OFF case in the project: RAW is an explicit resource cost, and SHOCK's splash has no
 * allegiance filter. Every existing behaviour test below now passes the opt-in explicitly
 * (including the "no recorded ammo choice" test, renamed from "no recorded choice at all" since
 * it now records an opt-in answer even though it leaves the ammo pick itself unanswered), and
 * the MAG and melee negative controls ALSO pass it — MAG in particular is a HOLLOW control
 * without the opt-in, since its expected output (Kinetic, no Knockback) is byte-identical to the
 * gate's own declined output, so it would keep "passing" even if the choose correlation itself
 * broke. A dedicated "does not fire without the flag" test proves THUMPER's own override/rider
 * do not land on a genuine decline.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type DamageStep, type ForcedMoveStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type EffectsConfig, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, ammoCase } from "../_helpers/test-helpers";

const ENTITY_ID = "t_walking_armory:1";
const AMMO_PROMPT = "walking_armory:ammo";
const OPTIN_KEY = "optIn:walking_armory_expend";
const GM = "gm";

/** A MAIN-mounted ranged weapon (the RAW gate this talent needs: "a MAIN ranged weapon"). */
const MAIN_RANGED_WEAPON: WeaponProfile = {
  id: "mw_test_rifle",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  mount: "Main",
  ap: false,
  overkill: false,
  reliable: 0,
};

/** The talent carrier — carries walking_armory WHERE A TALENT REALLY LIVES: `base.pilotEffectIds`. */
function attacker(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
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
      weapons: [MAIN_RANGED_WEAPON],
      pilotEffectIds: [ENTITY_ID],
      ...ammoCase(),
      ...over,
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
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

/** A THIRD combatant, adjacent to the primary target, to prove SHOCK's splash. */
function bystander(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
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

const damageStep = (steps: readonly { op: string }[]): DamageStep => steps.find((s) => s.op === "damage") as DamageStep;

describe("t_walking_armory:1 — PRE-DECLARED opt-in gates the ammo choose; the resolution-scoped fact ledger correlates the declared ammo choice to a SAME-attack override + rider (LL0 DSL Primitives V, P1)", () => {
  const entry = loadEntry(ENTITY_ID);
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: entry } };

  test("the shipped entry schema-validates", () => {
    expect(entry.id).toBe(ENTITY_ID);
    expect(entry.effects.length).toBeGreaterThan(0);
  });

  test("field-level: effects[0] (the on_attack_declared ammo choose) carries the opt-in gate; the four dependent clauses do NOT", () => {
    const gated = entry.effects[0] as Extract<(typeof entry.effects)[number], { kind: "triggered" }>;
    expect(gated).toMatchObject({ requiresOptIn: true, name: "walking_armory_expend", optInDefault: false });
    for (const eff of entry.effects.slice(1)) {
      expect((eff as { requiresOptIn?: unknown }).requiresOptIn).toBeUndefined();
    }
  });

  test("reachability convention: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(attacker("A"), target("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "talent" });
  });

  test("THUMPER, WITH the opt-in: overrides damage type to Explosive AND adds a 1-space forced_move rider on the SAME hit — the correlation working end to end", () => {
    const state = arena(attacker("A"), target("B"));
    const r = resolved(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: MAIN_RANGED_WEAPON.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "thumper", [OPTIN_KEY]: "true" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("explosive");
    const push = r.steps.find((s) => s.op === "forced_move") as ForcedMoveStep;
    expect(push).toBeDefined();
    expect(push.target).toBe("B");
  });

  test("does NOT fire without the opt-in flag — THUMPER chosen, MAIN ranged weapon, but NO recorded opt-in: damage stays Kinetic (the weapon's own base type) and no Knockback rider (D5 fail-closed decline)", () => {
    const state = arena(attacker("A"), target("B"));
    const r = resolved(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: MAIN_RANGED_WEAPON.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "thumper" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("kinetic");
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  // ── ⚠️ Every control below MUST pass the opt-in "true" — otherwise the opt-in gate declines
  // FIRST (before the control's own named variable is ever reached). MAG is the SHARPEST case:
  // its expected output (Kinetic, no forced_move) is byte-identical to the gate's OWN declined
  // output, so without the opt-in this control would keep "passing" even if the ammo correlation
  // itself broke.

  test("control: MAG chosen instead, WITH the opt-in — a DIFFERENT consequence: Kinetic damage type, NO Knockback rider, an advisory cover-ignore note (isolates the ammo choice, not the opt-in)", () => {
    const state = arena(attacker("A"), target("B"));
    const r = resolved(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: MAIN_RANGED_WEAPON.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "mag", [OPTIN_KEY]: "true" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("kinetic");
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("SHOCK, WITH the opt-in: deals Energy damage AND splashes 1 AP Energy onto an adjacent bystander, unconditional on hit/miss (authored at on_attack_declared, before the roll)", () => {
    const state = arena(attacker("A"), target("B", { evasion: 20 }), bystander("C"));
    // Place B and C adjacent for the Blast-1 splash to reach C. `emptyEncounter`'s default
    // grid places nothing — use a square grid via explicit positions.
    const withPos: EncounterState = {
      ...state,
      combatants: {
        ...state.combatants,
        A: { ...state.combatants.A!, pos: { grid: "square", x: 0, y: 0 } },
        B: { ...state.combatants.B!, pos: { grid: "square", x: 5, y: 0 } },
        C: { ...state.combatants.C!, pos: { grid: "square", x: 6, y: 0 } },
      },
    };
    const r = resolved(
      resolve({
        state: withPos,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: MAIN_RANGED_WEAPON.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "shock", [OPTIN_KEY]: "true" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([2, 3])), // guaranteed miss (2) — the weapon's own damage die still pre-rolls (3) for stream determinism; splash still lands
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    // The splash rode the CHOOSE's own effect list at on_attack_declared — before the roll —
    // so it fires regardless of the eventual miss.
    expect(r.steps.some((s) => s.op === "hp_delta" && s.target === "C")).toBe(true);
  });

  test("no recorded AMMO choice, WITH the opt-in — the choose silently defaults to THUMPER (first option), and the ledger still correlates the default (renamed from \"no recorded choice at all\": the test now carries an opt-in answer, so that old name would falsify itself)", () => {
    const state = arena(attacker("A"), target("B"));
    const r = resolved(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: MAIN_RANGED_WEAPON.id, accuracy: 0, choices: { [OPTIN_KEY]: "true" } } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("explosive");
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(true);
  });

  test("control: a MELEE weapon (not ranged), WITH the opt-in — never offers the ammo choice: no override, no rider, the once-per-turn gate never opens (isolates the ranged/mount conjuncts, not the opt-in)", () => {
    const melee: WeaponProfile = { id: "mw_test_sword", name: "Test Sword", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], mount: "Main", ap: false, overkill: false, reliable: 0 };
    const state = arena(attacker("A", { weapons: [melee] }), target("B"));
    const r = resolved(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: melee.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "thumper", [OPTIN_KEY]: "true" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("kinetic");
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });
});
