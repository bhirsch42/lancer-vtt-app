import { onAttack, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Carbon Fiber Sword (Ronin, base Weapon — Main Melee, +2/+4/+6, +1 Accuracy, [Threat 2][6
 * kinetic]), Core p.310: "On Critical Hits: Deal +1d6 Kinetic damage."
 *
 * One crit rider. A Weapon-typed NPC feature freezes into `base.weapons` (profile id = feature id),
 * never `npcFeatureEffectIds` or `equippedSystems`, and is gathered off the firing weapon
 * (`overlay[weapon.id]`), so it is already scoped to the Ronin attacking with this sword and needs
 * no `condition`. That vector reaches only the attack family, although `coverage.ts` would accept
 * other families for any `npcf_*` id.
 *
 * Not `bonusDamage`: RAW doesn't print the term (`decisions/0051`, `decisions/0172`). The rider is
 * p.281's NPC crit substitute and lands once; `interpretExtraDamage` already refuses to double
 * dice for an NPC attacker. It only fires for a Veteran/Ultra Ronin, since other NPCs can't crit
 * (`base.noCrits`). Each of the T2/T3 multiple attacks is its own resolution and fires it once.
 */
export default {
  id: "npcf_carbon_fiber_sword_ronin",
  effects: [onAttack({ crit: true }, [{ op: "extra_damage", target: "target", dice: { count: 1, sides: 6 }, dtype: "kinetic" }])],
} satisfies OverlayEntry;
