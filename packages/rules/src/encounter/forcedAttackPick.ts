/**
 * **Which weapons a reactor may pick for a weapon-picked `forced_attack`** (`ll1-granted-reactions`
 * S3 — Return Fire's "a single AUXILIARY ranged weapon if they are within RANGE"). One read the
 * damage window's authored offers (`reactionRegistry.ts`'s `compileAuthoredOffers`) use for both
 * the offer's existence (no eligible weapon, no offer) and its options (one per weapon).
 *
 * Eligibility runs the same walls `refereeIntent` runs on a `request_attack` naming that weapon:
 * range ({@link checkAttackRange}, or {@link checkOverwatchRange} for `reach: "threat"`, which is an
 * Overwatch and so also refuses a Superheavy, {@link checkSuperheavySkirmish}), line of
 * sight ({@link checkAttackLoS}), and whether it can fire at all ({@link checkWeaponRecharge},
 * {@link checkLoaded}, {@link checkLimited}). The forced attack itself skips those walls
 * (`referee/forcedAttacks.ts` calls `resolve()` directly), so a weapon this refuses must never
 * become an option.
 */
import { isItemDestroyed, isRangedAttackAt, weaponInstanceKey, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { EffectAtom, ForcedAttackAtom, ForcedAttackWeaponPick } from "./effects";
import { checkAttackLoS, checkAttackRange, checkOverwatchRange, checkSuperheavySkirmish } from "./economy/attackGates";
import { checkLimited, checkLoaded, checkWeaponRecharge } from "./economy/weaponState";
import { combatantRange } from "./effects/spatialAnswerer";

/** A `forced_attack` whose weapon is picked by the reactor. */
export type PickedForcedAttackAtom = ForcedAttackAtom & { weapon: ForcedAttackWeaponPick };

/**
 * The first top-level `forced_attack` in `atoms` whose weapon is a pick. A top-level scan only,
 * like `extractReducePendingDamage`: a pick nested in an `if`/`choose` branch is not read, and its
 * interpretation warns that no weapon was picked.
 */
export function findWeaponPick(atoms: readonly EffectAtom[]): PickedForcedAttackAtom | undefined {
  return atoms.find((a): a is PickedForcedAttackAtom => a.op === "forced_attack" && typeof a.weapon !== "string");
}

/**
 * The weapons on `attacker`'s frozen loadout that satisfy `pick` and could attack `target` right
 * now, in loadout order. Empty when the attacker is gone, unarmed, or nothing reaches.
 */
export function eligiblePickWeapons(args: { state: EncounterState; attacker: string; target: string; pick: ForcedAttackWeaponPick["pick"] }): WeaponProfile[] {
  const { state, attacker, target, pick } = args;
  const atk = state.combatants[attacker];
  if (atk === undefined) return [];
  return (atk.base.weapons ?? []).filter((w) => {
    const weapon = weaponInstanceKey(w);
    if (isItemDestroyed(atk.current.resources, weapon)) return false;
    // A weapon that fires only through its own reaction (the Autopod) is never a picked weapon.
    if (w.noAttack === true) return false;
    if (pick.mount !== undefined && w.mount !== pick.mount) return false;
    if (pick.ranged !== undefined && isRangedAttackAt(w.range, combatantRange(state, attacker, target)) !== pick.ranged) return false;
    const gate = { state, attacker, target, weapon };
    const reach = pick.reach === "threat" ? checkOverwatchRange(gate) : checkAttackRange(gate);
    if (pick.reach === "threat" && !checkSuperheavySkirmish({ ...gate, verb: "overwatch" }).ok) return false;
    return reach.ok && checkAttackLoS(gate).ok && checkWeaponRecharge(gate).ok && checkLoaded(gate).ok && checkLimited(gate).ok;
  });
}
