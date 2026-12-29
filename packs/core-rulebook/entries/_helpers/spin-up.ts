import { not, status, UNTIL_REMOVED, type EffectEntry, type Predicate } from "@lancer-vtt/rules";

/**
 * The Spin-Up Mode shape the Assault Cannon (`mw_assault_cannon`) and the Leviathan Heavy Assault
 * Cannon (`mw_leviathan_heavy_assault_cannon`) share. Each prints two profiles, Standard and
 * Spin-Up Mode, with a Quick "Spin Up" action on Standard ("Slowing your mech and allowing use of
 * its Spin-Up Mode profile") and a Protocol "Cease Spin-Up" on Spin-Up Mode ("ending the Slowed
 * condition and allowing the … Standard profile").
 *
 * - A `select_profile` keyed on the weapon's own spin-up marker status fires Spin-Up Mode while
 *   the marker is on and Standard otherwise. `checkProfileByState` refuses an intent that names
 *   the other profile, so Spin-Up Mode can't be picked without spinning up, and Standard can't be
 *   picked while spun up.
 * - Spin Up (`:0`, Quick) plants the marker and Slowed on the mech until removed, both stamped with
 *   the weapon id as their source. Cease Spin-Up (`:1`, Protocol) removes the marker and only the
 *   Slowed the spin-up gave (an enemy's Slowed stays). Each action is greyed while it would do
 *   nothing. `t_black_thumb:2`'s Field Repair counts this Slowed as self-inflicted and leaves it.
 *
 * The `:0`/`:1` indices are the weapon's profile actions flattened in profile order
 * (`weaponActionBearer`). The marker is per weapon type, so two copies of one cannon spin up together.
 */
export function spinUpEffects(args: { weaponId: string; marker: string }): EffectEntry[] {
  const { weaponId, marker } = args;
  const spun: Predicate = status(marker).isOn("self");
  return [
    {
      kind: "select",
      select: {
        op: "select_profile",
        status: marker,
        who: "self",
        tiers: [{ at: 1, profile: `${weaponId}__spin_up_mode` }],
        fallback: `${weaponId}__standard`,
      },
    },
    {
      kind: "action",
      activation: "quick",
      condition: not(spun),
      effect: [
        { op: "add_status", status: marker, target: "self", sourceOverride: weaponId, until: UNTIL_REMOVED },
        { op: "add_status", status: "Slowed", target: "self", sourceOverride: weaponId, until: UNTIL_REMOVED },
      ],
    },
    {
      kind: "action",
      activation: "protocol",
      condition: spun,
      effect: [
        status(marker).remove(),
        { op: "if", cond: { op: "has_status", who: "self", status: "Slowed", source: { id: weaponId } }, then: [status("Slowed").remove()] },
      ],
    },
  ];
}
