import { onAttack, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Centimane rank 1 (Ten Thousand Teeth):** "1/round, when you perform a critical hit with a
 * Nexus, your target must pass a Systems save or become Impaired and Slowed until the end of their
 * next turn."
 *
 * A Nexus crit trigger (`crit` implies a hit), capped 1/round by `consumeResourceOnApply`, forcing
 * a Systems save whose failure adds Impaired and Slowed to the end of the target's next turn.
 *
 * **Centimane rank 2 ([rules text omitted] attack with a
 * Nexus or Drone and perform a critical hit, your target becomes Shredded until the start of your
 * next turn." A Nexus crit trigger with no cap and no save, gated on `match.consumes: "Lock On"` (the
 * wielder's pre-roll consume answer; keeping Lock On fires nothing). Shredded
 * lasts to the start of the attacker's (`source`) next turn.
 *
 * Only the Nexus half ships, an under-grant. "Drone" is a system class (lancer-data
 * `synergies[0].system_types`), not a weapon type, so `weaponType` can't carry it; gating on the
 * attacker's combatant kind would be wrong too, since the Drone system qualifies, not the pilot.
 *
 * Open vocabulary demand (rank 2): `attack_system_type_match` (the "or Drone" half).
 */
const nexusCrit = { crit: true, weaponType: "Nexus" } as const;
const nexusCritConsumingLockOn = { ...nexusCrit, consumes: "Lock On" } as const;
const untilTargetsNextTurnEnd = { kind: "turn", edge: "end", who: "target" } as const;

const rank1 = {
  id: "t_centimane:1",
  effects: [
    onAttack(
      nexusCrit,
      [
        {
          op: "force_save",
          actor: "target",
          stat: "systems",
          on_fail: ["Impaired", "Slowed"].map((name) => status(name).add("target", untilTargetsNextTurnEnd)),
        },
      ],
      { consumeResourceOnApply: { key: "t_centimane:1", max: 1 } },
    ),
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_centimane:2",
  effects: [
    onAttack(nexusCritConsumingLockOn, [status("Shredded").add("target", { kind: "turn", edge: "start", who: "source" })]),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
