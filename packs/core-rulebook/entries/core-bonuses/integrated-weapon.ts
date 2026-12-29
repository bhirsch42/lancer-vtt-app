import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Integrated Weapon (`cb_integrated_weapon`): "Your mech gains a new integrated mount with capacity
 * for one Auxiliary weapon. This weapon can be fired 1/round as a free action when you fire any
 * other weapon on your mech. It can't be modified."
 *
 * No clauses: the mount is a mech-construction fact, wired one layer down.
 * `packages/domain/src/composedMounts.ts` composes the Aux mount off the bonus's `add_mount` row
 * (no cap) into `LoadoutData.integratedWeaponMount`, and `attach_mod` rejects a mod on it off the
 * same bonus's `no_mods` row (`decisions/0107` D1).
 *
 * Not automated: the 1/round free-action fire. It needs an action-economy primitive keyed to the
 * weapon in that mount (`composedMountProvenance` marks it with `storageField:
 * "integratedWeaponMount"`); none exists, so the player declares the free fire.
 */
export default {
  id: "cb_integrated_weapon",
  effects: [],
} satisfies OverlayEntry;
