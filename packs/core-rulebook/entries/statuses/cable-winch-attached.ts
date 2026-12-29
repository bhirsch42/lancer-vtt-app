import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Cable Winch Attached: not a RAW status. A marker `ms_cable_winch_system` (IPS-N Lancaster) plants
 * when its cables land ("These cables can be attached to an adjacent character. If the target is
 * Stunned or willing, you automatically succeed; otherwise, they can resist with a successful Hull
 * save."), with `partner` recording who attached them.
 *
 * The tether is enforced by name in the engine (`TETHERED_STATUS`): `move_token` refuses either
 * end of the cable a voluntary move that ends more than 5 spaces from the other, and the move-range
 * wash leaves those spaces out, except for the end its partner tows ("Towing",
 * `entries/statuses/towing.ts`), which follows. The removal, the object and terrain uses and the
 * Size-6 break threshold are GM-adjudicated (see `entries/systems/cable-winch-system.ts`).
 * The planter uses `until_removed`, since RAW gives it no duration; nothing in the pack removes it
 * (the removal, a melee or Improvised Attack hit vs Evasion 10, is the open
 * `remove_status_on_attack_fixed_evasion` demand).
 */
export default {
  id: "Cable Winch Attached",
  effects: [],
} satisfies OverlayEntry;
