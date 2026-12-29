import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Missile Pods (Rainmaker, base Weapon: Main Launcher, Arcing, Reliable 2/3/3, Knockback 1,
 * +2/+4/+6, [Range 20][4/5/6 explosive]), Core p.309: "[rules text omitted]
 * ."
 *
 * One weapon-own facet, `attacksTargets: 3`: one attack against up to three characters, a separate
 * attack roll per target and one damage roll (`RequestAttack.alsoTargets`, the CLI's `--also`),
 * exactly the Sharanga Missiles' shape. lancer-data stores the count as `attacks: [3,3,3]`, the
 * field that elsewhere means separate attacks; `freezeNpcWeapon` leaves it unfrozen for this weapon
 * (`NPC_ATTACKS_COUNT_TARGETS`), so the Missile Pods never fire three times in one action. Not
 * reachable yet: extra targets from a Barrage shot, whose intent carries none.
 */
export default {
  id: "npcf_missile_pods_rainmaker",
  effects: [{ kind: "modifier", mod: { attacksTargets: 3 } }],
} satisfies OverlayEntry;
