/**
 * Entry test — `t_duelist:1` (Duelist rank 1, "Partisan").
 *
 * RAW: "Gain +1 Accuracy on the first melee attack you make with a Main Melee weapon on your
 * turn." Three independent facts must ALL hold: (1) it's the attacker's FIRST attack this turn,
 * (2) the weapon is mounted in a Main slot, (3) the weapon's class is Melee. A bare melee-only
 * modifier (`not(ranged_attack)`, the pre-Phase-C workaround other talents used) would overgrant
 * on every melee attack all game, and a bare mount-class gate would overgrant on a Main-mounted
 * NON-melee weapon (a Main mount can carry a ranged weapon too) — so the compound
 * `and(first_attack_this_turn, weapon_mount_class:"Main", weapon_type:"Melee")` gate is load-
 * bearing, not decorative; each control below isolates ONE fact going false to prove the gate
 * genuinely requires all three, not just the union.
 *
 * **The mechanism (verified before writing this entry test):** `WeaponProfile.mount`/`.type` are
 * frozen at spawn (`freezeWeaponProfile`, `weaponProfile.ts`) and threaded onto `PredicateContext`
 * via `attackPredicateContext` (`modifiers.ts`) — the SAME attacker/target modifier-fold path
 * `resolve.ts` uses to compute `netAcc`. `first_attack_this_turn` rides the Phase-A fired
 * `turn_start`/`on_attack_declared` points (a carrier resource counter, `ATTACK_ORDINAL_RESOURCE`
 * = `"attack_ordinal_this_turn"`, `@lancer-vtt/domain`); a fixture combatant sets it directly on
 * `current.resources` rather than driving a full turn sequence (a faithful drive of the real
 * mechanism — `attacksDeclaredThisTurn` reads the SAME key `resolve.ts`'s own increment/reset
 * writes). All three facts are `modifier`-clause `condition` reads (no trigger-bus involvement,
 * unlike Stormbringer's on-hit rider) — this is a pure to-hit modifier, structurally identical
 * to `t_tactician:1`'s worked example (this pack's precedent for a compound-condition talent
 * modifier).
 *
 * **PC content sweep (2026-09-25) — supersedes the `first_attack_this_turn` framing above.** A shotgun blast earlier in the turn no longer uses up the blade's +1.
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

const ENTITY_ID = "t_duelist:1";
/** The entry's once-per-own-turn cap counter; `1` means already spent this turn. */
const SPENT_THIS_TURN = resourceCapKey(resourceCapRawKey({ key: ENTITY_ID, per: "own_turn" }));

/** A Main-mounted Melee weapon — every fact matches. */
const MAIN_MELEE: WeaponProfile = {
  id: "mw_main_melee",
  name: "Main Melee Weapon",
  type: "Melee",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** Correct mount, WRONG class (Rifle, not Melee) — isolates the `weapon_type` conjunct. */
const MAIN_RIFLE: WeaponProfile = {
  id: "mw_main_rifle",
  name: "Main Rifle",
  type: "Rifle",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** Correct class, WRONG mount (Heavy, not Main) — isolates the `weapon_mount_class` conjunct. */
const HEAVY_MELEE: WeaponProfile = {
  id: "mw_heavy_melee",
  name: "Heavy Melee Weapon",
  type: "Melee",
  mount: "Heavy",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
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

/**
 * Fire A's weapon at B, with A carrying the Duelist rank-1 pilot effect. `spent` sets A's
 * once-per-own-turn cap counter (`SPENT_THIS_TURN`) BEFORE this attack — 0 (or absent) means this IS the
 * first attack of the turn; a positive value means it is not.
 */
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

describe("t_duelist:1 — +1 Accuracy on the first melee attack with a Main Melee weapon", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the three-fact compound modifier", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          condition: { op: "on_turn", who: "self" },
          match: { family: "attack", mount: "Main", weaponType: "Melee" },
          mod: { attackerAccuracy: 1, consumeResourceOnApply: { key: "t_duelist:1", max: 1, per: "own_turn" } },
        },
      ],
    });
  });

  test("ALL THREE facts true (first attack, Main mount, Melee class): the +1 Accuracy lands", () => {
    const r = fireAt(MAIN_MELEE, undefined, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(toHit.accuracy).toBeGreaterThan(0);
  });

  test("control: the once-per-own-turn cap is already spent → no bonus", () => {
    const r = fireAt(MAIN_MELEE, 1, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: Main-mounted but WRONG weapon class (Rifle) → no bonus (the weapon_type conjunct holds)", () => {
    const r = fireAt(MAIN_RIFLE, undefined, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: Melee-classed but WRONG mount (Heavy, not Main) → no bonus (the weapon_mount_class conjunct holds)", () => {
    const r = fireAt(HEAVY_MELEE, undefined, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: without the entity in the overlay, a matching attack gets nothing (honest degrade)", () => {
    const r = fireAt(MAIN_MELEE, undefined, { ...SEED_OVERLAY });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
  });
});
