/**
 * Entry test — `t_combined_arms:2` (Combined Arms rank 2, "CQB-Trained").
 *
 * RAW (`talents.json` t_combined_arms.ranks[1]): "You don't gain Difficulty from being
 * Engaged." A RANK-2 DELTA ONLY — rank 1 (Shield of Blades, `t_combined_arms:1`) is a
 * separate entity, untouched here.
 *
 * **Engine-models-it finding (the load-bearing check): YES.** The seed `Engaged` status
 * entry (`seedEntries.ts`'s `ENGAGED`) already ships `{ kind:"modifier",
 * match:{family:"attack", ranged:true}, mod:{attackerAccuracy:-1} }` — RAW p.62's "ranged
 * attacks made by an ENGAGED character take +1 Difficulty" — gathered off the ATTACKER's
 * own carried statuses (`seedModifiers`) inside the attacker-side fold, so an Engaged
 * attacker suffers the -1 automatically, with zero authored content. CQB-Trained's job is
 * therefore a precise CANCELLATION: a second attacker-side `modifier` clause, gathered off
 * the carrier's own `pilotEffectIds` in the SAME attacker fold (`seedPilotModifiers`),
 * contributing `attackerAccuracy: +1`, scoped identically to Engaged's own gate —
 * `match:{family:"attack", ranged:true}` (the same positive fact, never a `ranged:false`/
 * `weaponType` complement) AND `condition:{op:"has_status", who:"self", status:"Engaged"}`.
 * `who:"self"` is correct (not `who:"target"`, rank 1's defender-carried pattern) because
 * `attackPredicateContext` binds `actors.self = attacker` for BOTH sides' folds of one
 * resolution, and this clause is carried + gathered on the ATTACKER's own pilot-effect list
 * — mirrors `t_ace:1`/`t_crack_shot:1`'s attacker-side `who:"self"` precedent.
 *
 * Net: Engaged + ranged ⇒ Engaged's -1 and CQB-Trained's +1 both fold into the SAME
 * `overlayAttackerAcc` sum (`toHit.statusAccuracy.attacker`) ⇒ 0. Not Engaged ⇒ the
 * condition fails ⇒ CQB-Trained contributes nothing (no spurious bonus — never a real
 * grant, only a cancellation of a penalty that must actually be present). Melee/tech ⇒
 * `match.ranged:true` fails identically on BOTH Engaged's own entry and this clause, so
 * melee math is untouched on both sides (no over-grant, no complement-encoding).
 */
import { describe, expect, test } from "bun:test";
import type { WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "t_combined_arms:2";

/** A ranged weapon — carries `range`, so `isRangedAttack` (and `!intent.tech`) reads true. */
const RANGED_WEAPON: WeaponProfile = {
  id: "mw_plain_ranged",
  name: "Plain Ranged Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** No `range` — reads as melee, the `match.ranged` conjunct's control. */
const MELEE_WEAPON: WeaponProfile = {
  id: "mw_plain_melee",
  name: "Plain Melee Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** Fire the carrier A (optionally Engaged, optionally carrying the talent) at a plain defender B. */
function fireAsCarrier(weapon: WeaponProfile, opts: { engaged: boolean; carriesTalent: boolean }, overlay: Record<string, OverlayEntry>) {
  const attacker = combatant("A", {
    weapons: [weapon],
    statuses: opts.engaged ? [{ name: "Engaged", expiry: { kind: "until_removed" } }] : [],
    ...(opts.carriesTalent ? { pilotEffectIds: [ENTITY_ID] } : {}),
  });
  const defender = combatant("B", { allegiance: "npc" });
  const state = arena(attacker, defender);
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weapon.id, accuracy: 0 };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 4])), actorId: "authority", effects: { overlay } });
  return toHitStepOf(resolvedOrThrow(r));
}

describe("t_combined_arms:2 — CQB-Trained cancels the carrier's own Engaged ranged-Difficulty", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as a single attacker-side modifier clause", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          match: { family: "attack", ranged: true },
          condition: { op: "has_status", who: "self", status: "Engaged" },
          mod: {
            attackerAccuracy: 1,
            advisory: expect.stringContaining("cancels") as unknown as string,
          },
        },
      ],
    });
  });

  test("Engaged carrier + a RANGED attack, WITHOUT the talent: Engaged's own -1 Difficulty applies (the baseline penalty this talent must cancel)", () => {
    const toHit = fireAsCarrier(RANGED_WEAPON, { engaged: true, carriesTalent: false }, { ...SEED_OVERLAY });
    expect(toHit.statusAccuracy?.attacker).toBe(-1);
    expect(toHit.accuracy).toBeLessThan(0);
  });

  test("Engaged carrier + a RANGED attack, WITH the talent: the -1 and +1 fold into the SAME attacker sum and net to 0 (exact cancellation, not a separate bonus)", () => {
    const toHit = fireAsCarrier(RANGED_WEAPON, { engaged: true, carriesTalent: true }, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: NOT Engaged + a RANGED attack + the talent carried: no penalty exists, so nothing to cancel — the talent contributes NO spurious bonus (over-grant guard)", () => {
    const toHit = fireAsCarrier(RANGED_WEAPON, { engaged: false, carriesTalent: true }, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    expect(toHit.statusAccuracy?.attacker ?? 0).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: Engaged carrier + a MELEE attack + the talent carried: Engaged never penalizes melee, and the talent's ranged-scoped clause doesn't fire either — net 0 on both sides (no leak onto melee)", () => {
    const toHit = fireAsCarrier(MELEE_WEAPON, { engaged: true, carriesTalent: true }, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    expect(toHit.statusAccuracy?.attacker ?? 0).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: Engaged carrier + a MELEE attack, WITHOUT the talent: confirms melee was already unpenalized by Engaged itself (isolates the talent's melee-null-effect from Engaged's own melee-exemption)", () => {
    const toHit = fireAsCarrier(MELEE_WEAPON, { engaged: true, carriesTalent: false }, { ...SEED_OVERLAY });
    expect(toHit.statusAccuracy?.attacker ?? 0).toBe(0);
  });
});
