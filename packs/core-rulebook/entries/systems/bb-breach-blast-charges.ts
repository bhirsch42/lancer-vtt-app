import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * BB Breach/Blast Charges (`ms_bb_breach_blast_charges`, Limited 3, Grenade), two rows on the
 * `ms_pattern_b_hex_charges` precedent (grenade first, mine second, `decisions/0123` D3):
 *
 * - **Thermal Grenade** (`:0`): "All characters within a Blast 1 area must succeed on an Agility
 *   save or take 1d6 energy. On a success, they take half damage. Objects and terrain are hit
 *   automatically and take 10 AP energy damage." A `for_each` over the thrown site's Blast 1 for the
 *   characters, and a second over its objects for a flat 10 AP energy (`ap: true`). The characters' 1d6
 *   pays their Armor (BC-019). Terrain has no HP and takes nothing.
 * - **Breaching Charge** (`:1`): a Mine "detonated with a quick action. Characters within a Burst 1
 *   area must succeed on an Agility save or take 2d6 AP explosive damage. On a success, they take
 *   half damage. Objects and terrain are hit automatically and take 30 AP explosive damage." A
 *   remote `deploy_mine` (the Thermite Charge shape): the detonation halves on a pass and hits
 *   objects for `objectDamage`.
 *
 * Not mechanized: planting the charge on an adjacent wall, piece of cover or terrain. The mine
 * deploys to an adjacent free space; a wall is not a combatant and cannot hold one.
 */
const thermal = { op: "extra_damage", target: "target", dice: { count: 1, sides: 6 }, dtype: "energy" } as const;

export default {
  id: "ms_bb_breach_blast_charges",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "for_each",
          as: "target",
          in: { origin: "site", shape: "disk", size: 1, select: "character" },
          effect: [{ op: "force_save", stat: "agility", on_fail: [thermal], on_pass: [{ ...thermal, half: true }] }],
        },
        {
          op: "for_each",
          as: "target",
          in: { origin: "site", shape: "disk", size: 1, select: "object" },
          effect: [{ op: "extra_damage", target: "target", amount: 10, dtype: "energy", ap: true }],
        },
      ],
    },
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_mine",
          name: "Breaching Charge",
          groupId: "bb_breaching_charge",
          trigger: "remote",
          burstRadius: 1,
          damage: { count: 2, sides: 6 },
          damageType: "explosive",
          ap: true,
          saveAxis: "agility",
          objectDamage: 30,
        },
      ],
    },
  ],
} satisfies OverlayEntry;
