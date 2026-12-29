import { onAttack, push, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Siege Specialist rank 1 ([rules text omitted], you can fire
 * a jackhammer round from an underslung launcher, automatically dealing 10 AP Kinetic damage to a
 * Size 1 section of any object within Range (e.g., cover, deployable equipment, buildings, or
 * terrain). Any characters adjacent to your target are knocked back from it by 2 spaces and take 2
 * Kinetic damage."
 *
 * A quick action gated on `loadout_has_weapon_type` (the attack-fact `weapon_type` is unset on an
 * action). It deals a flat 10 AP kinetic to the targeted object (`ap: true`). Then a `for_each` over the characters within 1 of `site` pushes each 2
 * away from `site` and deals 2 kinetic. The action needs both `target` (the struck object) and
 * `site` (its cell), because `for_each` rebinds `target` per caught character; `RequestActivate`
 * carries both for this reason. Range stays GM-checked.
 *
 * **Siege Specialist rank 2 (Impact):** "1/round, before rolling an attack with a Cannon, all
 * characters adjacent to you must succeed on a Hull save or be knocked back by 1 space and knocked
 * Prone. You are then pushed 1 space in any direction." A declared-phase trigger matched on the
 * fired weapon's type (a loadout gate would fire, and spend the cap, on a Rifle shot), capped 1/round:
 * each adjacent character makes a Hull save or is pushed 1 away from the carrier and knocked Prone;
 * then the carrier moves 1 toward a chosen cell. The self-move is `move_self_toward_target`, not
 * `forced_move` from `self` (that is a same-cell no-op). `cause: "prone"` labels the save, which
 * bundles knockback and Prone; `ms_stable_structure` grants the same +1 for either cause.
 */
const cannonInLoadout = { op: "loadout_has_weapon_type", who: "self", value: "Cannon" } as const;

const rank1 = {
  id: "t_siege_specialist:1",
  effects: [
    {
      kind: "action",
      activation: "quick",
      condition: cannonInLoadout,
      effect: [
        { op: "extra_damage", target: "target", amount: 10, dtype: "kinetic", ap: true },
        {
          op: "for_each",
          in: { shape: "disk", size: 1, origin: "site", select: "character" },
          as: "target",
          effect: [push(2, "target", "site"), { op: "extra_damage", target: "target", amount: 2, dtype: "kinetic" }],
        },
      ],
    },
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_siege_specialist:2",
  effects: [
    onAttack(
      { phase: "declared", weaponType: "Cannon" },
      [
        {
          op: "for_each",
          in: { shape: "disk", size: 1, origin: "self", select: "character", exclude_origin: true },
          as: "target",
          effect: [
            {
              op: "force_save",
              actor: "target",
              stat: "hull",
              cause: "prone",
              on_fail: [push(1, "target", "self"), status("Prone").add("target", UNTIL_REMOVED)],
            },
          ],
        },
        { op: "move_self_toward_target", who: "self", toward: "chosen", dist: 1 },
      ],
      { consumeResourceOnApply: { key: "t_siege_specialist:2", max: 1 } },
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
