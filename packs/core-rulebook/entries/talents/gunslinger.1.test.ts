/**
 * Entry test — `t_gunslinger:1` (Gunslinger rank 1, "Opening Argument").
 *
 * RAW: "Gain +1 Accuracy on the first attack roll you make with an Auxiliary ranged weapon on
 * your turn." Three independent facts: (1) it's the attacker's FIRST attack this turn, (2) the
 * weapon is mounted in an Auxiliary slot, (3) the attack is ranged (non-tech). Unlike Duelist's
 * Main-Melee gate, `weapon_mount_class:"Auxiliary"` ALONE is not sufficient here — an Auxiliary
 * mount can carry a melee weapon too (the mount-size taxonomy and the weapon-class taxonomy are
 * independent axes), so the explicit `ranged_attack` conjunct is load-bearing, not redundant with
 * `weapon_mount_class`. This mirrors `t_combined_arms:1`'s existing `and(has_status(...),
 * ranged_attack)` precedent for composing `ranged_attack` into a compound gate.
 *
 * **The mechanism:** identical wiring to `t_duelist:1`'s entry test (same doc there) —
 * `weapon_mount_class`/`ranged_attack`/`first_attack_this_turn` all thread onto
 * `PredicateContext` via `attackPredicateContext` (`modifiers.ts`), folded by a single
 * `modifier` clause's `condition`. `first_attack_this_turn` rides the Phase-A fired
 * `turn_start`/`on_attack_declared` points (`ATTACK_ORDINAL_RESOURCE`, `@lancer-vtt/domain`); a
 * fixture sets the counter directly rather than driving a full turn sequence.
 *
 * **PC content sweep (2026-09-25) — supersedes the `first_attack_this_turn` framing above.** A non-Auxiliary attack earlier in the turn no longer uses up the +1.
 * `firstAttackThisTurn` (every attack since the carrier's own turn started) is no longer used: the
 * clause is gated on `on_turn(self)` (an Overwatch on someone else's turn is out) and capped once per
 * own turn (`consumeResourceOnApply` with `per: "own_turn"`), so "first" counts only attacks the
 * clause matches. The "already spent" controls set that cap counter (`SPENT_THIS_TURN`); the
 * room-level proofs are `backend/src/firstAttackOnYourTurn.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  resourceCapKey,
  resourceCapRawKey,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_gunslinger:1";
/** The entry's once-per-own-turn cap counter; `1` means already spent this turn. */
const SPENT_THIS_TURN = resourceCapKey(resourceCapRawKey({ key: ENTITY_ID, per: "own_turn" }));

/** An Auxiliary-mounted RANGED weapon — every fact matches. */
const AUX_RANGED: WeaponProfile = {
  id: "mw_aux_ranged",
  name: "Auxiliary Ranged Weapon",
  mount: "Auxiliary",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 8 }],
};

/** Correct mount, WRONG facet — a MELEE weapon in an Auxiliary mount — isolates `ranged_attack`. */
const AUX_MELEE: WeaponProfile = {
  id: "mw_aux_melee",
  name: "Auxiliary Melee Weapon",
  mount: "Auxiliary",
  type: "Melee",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  // no `range` — `isRangedAttack` reads that absence as melee, same convention as
  // `t_tactician:1`'s MELEE_WEAPON fixture.
};

/** Correct facet (ranged), WRONG mount (Main, not Auxiliary) — isolates `weapon_mount_class`. */
const MAIN_RANGED: WeaponProfile = {
  id: "mw_main_ranged",
  name: "Main Ranged Weapon",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function attacker(id: string, opts: { weapons: WeaponProfile[]; pilotEffectIds?: string[]; spent?: number }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: opts.weapons,
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0, ...(opts.spent !== undefined ? { resources: { [SPENT_THIS_TURN]: opts.spent } } : {}) },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHitOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

function fireAt(weapon: WeaponProfile, spent: number | undefined, overlay: Record<string, OverlayEntry>): Resolved {
  const state = arena(
    attacker("A", { weapons: [weapon], pilotEffectIds: [ENTITY_ID], spent }),
    attacker("B", { weapons: [] }),
  );
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weapon.id, accuracy: 0 };
  const r = resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource([10, 3, 4])),
    actorId: "authority",
    effects: { overlay },
  });
  return resolved(r);
}

describe("t_gunslinger:1 — +1 Accuracy on the first attack roll with an Auxiliary ranged weapon", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the three-fact compound modifier", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          condition: { op: "on_turn", who: "self" },
          match: { family: "attack", mount: "Auxiliary", ranged: true },
          mod: { attackerAccuracy: 1, consumeResourceOnApply: { key: "t_gunslinger:1", max: 1, per: "own_turn" } },
        },
      ],
    });
  });

  test("ALL THREE facts true (first attack, Auxiliary mount, ranged): the +1 Accuracy lands", () => {
    const r = fireAt(AUX_RANGED, undefined, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(toHit.accuracy).toBeGreaterThan(0);
  });

  test("control: the once-per-own-turn cap is already spent → no bonus", () => {
    const r = fireAt(AUX_RANGED, 1, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: Auxiliary-mounted but MELEE (not ranged) → no bonus (the ranged_attack conjunct holds, weapon_mount_class alone is insufficient)", () => {
    const r = fireAt(AUX_MELEE, undefined, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: ranged but WRONG mount (Main, not Auxiliary) → no bonus (the weapon_mount_class conjunct holds)", () => {
    const r = fireAt(MAIN_RANGED, undefined, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: without the entity in the overlay, a matching attack gets nothing (honest degrade)", () => {
    const r = fireAt(AUX_RANGED, undefined, { ...SEED_OVERLAY });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
  });
});
