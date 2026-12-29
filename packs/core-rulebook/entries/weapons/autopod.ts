import { onAttack, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Autopod (`mw_autopod`), Main Launcher, Seeking, Unique, [Range 15][3 Kinetic]: "Gain the Autonomous
 * Assault reaction, which is the only way you can attack with the Autopod."
 *
 * Autonomous Assault, Reaction, 1/round. "Trigger: Another character attacks a target within range
 * 15 of you and consumes Lock On. Effect: You may automatically hit their target with the Autopod."
 *
 * The weapon's frozen `noAttack` (lancer-data's `no_attack`) makes every attack path refuse it
 * (`checkAttackWeapon`, the Barrage gates, the weapon picks); this clause is the one way it fires.
 * It is a to-hit-window bystander clause (`compileBystanderOffers`) matched on the attack consuming
 * Lock On, hit or miss, offered to the carrier when the target is within 15 of her. Ruling 9: any
 * other character's attack counts, an enemy's included, and the carrier may decline. The attacker
 * is never scanned as a bystander, so her own attacks never trigger it. The effect queues a
 * `forced_attack` with `autoHit`: after the triggering attack, the Autopod hits that target with no
 * roll and no crit, for 3 Kinetic (lancer-data; the book's damage glyph is unprinted). 1/round is
 * the weapon's named cap.
 */
export default {
  id: "mw_autopod",
  effects: [
    onAttack({ consumes: "Lock On" }, [{ op: "forced_attack", weapon: "mw_autopod", target: "target", autoHit: true }], {
      when: { op: "range_to", who: "target", relativeTo: "self", max: 15 },
      name: "Autonomous Assault",
      optional: true,
      bystander: true,
    }),
  ],
} satisfies OverlayEntry;
