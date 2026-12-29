import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Frag Grenades (gear, Limited 2), Use Frag Grenade (quick): "Throw a grenade within Range 5.
 * Affected characters within a Blast 1 must succeed on an Agility save or take 2 Explosive damage."
 *
 * The HEX Charges shape (`ms_pattern_b_hex_charges`): `for_each` over a Blast 1 disk at the thrown
 * site, each character making an Agility save against the thrower's save target, 2 Explosive on a
 * fail. No half damage on a pass: RAW prints none. `select: "character"`, not `"enemy"`: RAW says
 * "affected characters", so it catches the thrower's allies. Range 5 is gated before resolution:
 * `spawnPilot` freezes the action's RAW range onto `actionRanges`, and `checkActivateSiteRange`
 * refuses a site beyond it.
 *
 * Authored under the bare id; `gatherActions`' composite-to-bare fallback (`effects/loader.ts`)
 * resolves the granted `pg_frag_grenades:0` to it. The Limited cap is frozen at spawn
 * (`freezePilotGearActionCaps`).
 */
export default {
  id: "pg_frag_grenades",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "for_each",
          as: "target",
          in: { shape: "disk", size: 1, origin: "site", select: "character" },
          effect: [
            {
              op: "force_save",
              stat: "agility",
              on_fail: [{ op: "extra_damage", target: "target", amount: 2, dtype: "explosive" }],
            },
          ],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
