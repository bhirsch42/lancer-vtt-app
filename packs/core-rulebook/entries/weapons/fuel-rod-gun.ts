import { onAttack, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Fuel Rod Gun (`mw_fuel_rod_gun`), the Nuclear Cavalier rank-3 integrated weapon: Main CQB,
 * Limited 3, Unique, [Range 3][Threat 3][1d3+2 Energy], "On Attack: Clear 4 heat."
 *
 * The heat clear is the weapon's one clause beyond its frozen stat block. "On Attack" is a cost or
 * reward on the firing, so it lands at `phase: "declared"`, before the roll, hit or miss. It
 * clears the wielder's own heat (`self`), unlike `t_nuclear_cavalier:1`'s `add_heat` on the
 * target. `add_heat -4` clamps at 0 (`heatDeltaStep`, `packages/rules/src/encounter/effects/hp.ts`),
 * so a wielder at 3 heat clears 3 and one at 0 records no step.
 *
 * The gather is weapon-scoped (`gatherHandlers` off the firing weapon's id), so firing another
 * weapon on the same mech clears nothing, and the resolved-phase fires fail the `declared` match,
 * so it fires once per declaration. Limited 3 is engine-native (`WeaponProfile.limited`, frozen
 * from `tg_limited`).
 *
 * Gotcha: `resolve()` reads one pre-resolution state, so a same-attack Danger Zone gate (such as
 * `t_nuclear_cavalier:1`'s) sees the heat from before this clear.
 */
export default {
  id: "mw_fuel_rod_gun",
  effects: [onAttack({ phase: "declared" }, [{ op: "add_heat", target: "self", amount: -4 }])],
} satisfies OverlayEntry;
