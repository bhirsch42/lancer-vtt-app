/**
 * Full `resolve()`-integration proof of the resolution-scoped fact ledger closing
 * `t_walking_armory:1`'s `intra_resolution_choice_correlation` gap
 * (`git show 4a83ea50:packs/core-rulebook/entries/talents/t_walking_armory:1/candidate.json`): a per-attack ammo `choose`, fired at `on_attack_declared`, must drive
 * BOTH a pre-roll `override_attack_damage_type` modifier AND an on-hit rider — within the
 * SAME `resolve()` call. Mirrors `resolve.p2Primitives.test.ts`'s fixture shape.
 *
 * Modeled as a **pilot-effect-borne** entry (a talent, matching t_walking_armory:1's real
 * shape — a talent, not a weapon/system) rather than a weapon-tag or status marker: the
 * attacker-side modifier fold only gathers status-, weapon-tag-, and pilot-effect-borne
 * modifiers (`resolve/attackModifiers.ts`'s `atkMods` fold — `seedModifiers`/`seedWeaponModifiers`/
 * `seedPilotModifiers`/`gatherConferredModifiers`; a modifier authored directly on a
 * weapon's OWN overlay entry id, as opposed to its tags, is never gathered there). A
 * STATUS-based marker would NOT work here — that's exactly the root-cause gap this ledger
 * closes (a status `add_status`'d at `on_attack_declared` is recorded into the step list,
 * never folded back into `state` before the SAME resolution's modifier fold reads
 * `state.combatants[attacker].statuses`). The pilot-effect entry is gathered as a STANDING
 * fact (present on the frozen `base.pilotEffectIds` before AND during the attack) by all
 * three fire points that matter: `fireAttackDeclared`'s `gatherPilotHandlers` (the choose),
 * the pre-roll `seedPilotModifiers` fold (the override), and the on-hit `seedPilotHandlers`
 * gather (the rider) — so only the LEDGER, never a state write, correlates the choice
 * across them.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type WeaponProfile, type DamageStep } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

function mech(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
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

const damageStep = (steps: readonly { op: string }[]): DamageStep => steps.find((s) => s.op === "damage") as DamageStep;

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon,
  accuracy: 0,
  ...over,
});

const AMMO_PROMPT = "walking_armory:ammo";

// The talent-shaped pilot effect: an `on_attack_declared` ammo `choose`, a pre-roll
// damage-type override gated on "thumper", and an on-hit rider ALSO gated on "thumper" —
// t_walking_armory:1's THUMPER round (Explosive recolor + Knockback 1) in miniature.
const WALKING_ARMORY_EFFECT: OverlayEntry = {
  id: "Test Walking Armory",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", phase: "declared" },
      effect: [
        {
          op: "choose",
          prompt: AMMO_PROMPT,
          options: [
            { id: "thumper", effect: [] },
            { id: "mag", effect: [] },
          ],
        },
      ],
    },
    {
      kind: "modifier",
      condition: { op: "chose", key: AMMO_PROMPT, value: "thumper" },
      mod: { overrideDamageType: "explosive" },
    },
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      condition: { op: "chose", key: AMMO_PROMPT, value: "thumper" },
      effect: [{ op: "add_status", status: "Test Thumper Knockback", target: "target" }],
    },
  ],
};

const WEAPON: WeaponProfile = { id: "mw_test_ledger", name: "Test Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [WALKING_ARMORY_EFFECT.id]: WALKING_ARMORY_EFFECT } };

function attacker(): Combatant {
  return mech("A", { pilotEffectIds: [WALKING_ARMORY_EFFECT.id] }, [WEAPON]);
}

describe("resolution-scoped fact ledger (LL0 DSL Primitives V, P1) — t_walking_armory:1's intra_resolution_choice_correlation", () => {
  test("the declared 'thumper' ammo choice drives BOTH the damage-type override AND the on-hit rider, in the SAME resolve() call", () => {
    const s = arena(attacker(), mech("B", { evasion: 0 }));
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK(WEAPON.id, { choices: { [AMMO_PROMPT]: "thumper" } }),
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    // Pre-roll modifier fold: the ammo choice made at on_attack_declared already correlated
    // by the time this SAME resolution's damage-type fold reads it.
    expect(damageStep(r.steps).dtype).toBe("explosive");
    // Post-hit rider: the SAME choice, read back by an independently-gathered on_hit clause.
    expect(r.steps.some((x) => x.op === "status_add" && x.status === "Test Thumper Knockback")).toBe(true);
  });

  test("control: a DIFFERENT declared choice ('mag') — neither the override nor the rider fire", () => {
    const s = arena(attacker(), mech("B", { evasion: 0 }));
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK(WEAPON.id, { choices: { [AMMO_PROMPT]: "mag" } }),
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    // No override — the weapon's own frozen type applies unchanged.
    expect(damageStep(r.steps).dtype).toBe("kinetic");
    // No rider — "mag" isn't "thumper".
    expect(r.steps.some((x) => x.op === "status_add" && x.status === "Test Thumper Knockback")).toBe(false);
  });

  test("no recorded choice at all — the choose silently defaults to its FIRST option ('thumper'), and the ledger still correlates that default to the same-attack consequence", () => {
    const s = arena(attacker(), mech("B", { evasion: 0 }));
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK(WEAPON.id), // no `choices` at all
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("explosive");
    expect(r.steps.some((x) => x.op === "status_add" && x.status === "Test Thumper Knockback")).toBe(true);
  });

  test("no Walking Armory effect carried at all — an ordinary attack is unaffected (control)", () => {
    const s = arena(mech("A", {}, [WEAPON]), mech("B", { evasion: 0 }));
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK(WEAPON.id, { choices: { [AMMO_PROMPT]: "thumper" } }),
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("kinetic");
    expect(r.steps.some((x) => x.op === "status_add" && x.status === "Test Thumper Knockback")).toBe(false);
  });
});
