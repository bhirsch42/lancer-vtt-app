import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Pattern-B HEX Charges (`ms_pattern_b_hex_charges`). Frag Grenade (`actions[0]`): "Throw a Frag
 * Grenade within Range 5. All characters within a Blast 1 area must pass an Agility save or take
 * 1d6 Explosive damage. On a success, they take half damage." Explosive Mine (`deployables[0]`):
 * "All characters within a Burst 1 area must pass an Agility save or take 2d6 Explosive damage. On
 * a success, they take half damage."
 *
 * Two `action` clauses, in `actions[]`-then-`deployables[]` order (`decisions/0123` D3), so the
 * mine is `ms_pattern_b_hex_charges:1`:
 * - the grenade: a `for_each` over every character (allies and the thrower included; RAW makes no
 *   carve-out) in a Blast-1 disk at the site, each making an Agility save for 1d6 explosive, halved
 *   on a pass.
 * - the mine: `deploy_mine`, Burst 1, 2d6 explosive, Agility save. The save DC is the deployer's
 *   own frozen save target.
 *
 * **2d6, not lancer-data's structured 3d6.** `deployables[0].damage[0].val` reads "3d6", but the
 * record's own `detail` and the printed book say 2d6. All three of `decisions/0122`'s typo signals
 * fire. It is the only structured-vs-prose dice mismatch in lancer-data. The data contradicts
 * itself. And 3d6 would out-damage the licensed LL1 Bouncing Mine. Re-run that check if lancer-data
 * revises this record; don't "fix" it to 3d6 on sight.
 */
const frag = { op: "extra_damage", target: "target", dice: { count: 1, sides: 6 }, dtype: "explosive" } as const;

export default {
  id: "ms_pattern_b_hex_charges",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "for_each",
          as: "target",
          in: { origin: "site", shape: "disk", size: 1, select: "character" },
          effect: [{ op: "force_save", stat: "agility", on_fail: [frag], on_pass: [{ ...frag, half: true }] }],
        },
      ],
    },
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_mine",
          name: "Explosive Mine",
          groupId: "hex_mine",
          burstRadius: 1,
          damage: { count: 2, sides: 6 },
          damageType: "explosive",
          saveAxis: "agility",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
