import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Arcing (Core p.105): "Attacks made with this weapon don't require line of sight, as long as it's
 * possible to trace a path to the target; however, they are still affected by cover." Carried by
 * `mw_howitzer` and `mw_mortar`.
 *
 * Engine-native, so `effects: []`: every line-of-sight gate reads the frozen tag and exempts it
 * (`checkAttackLoS`/`checkAttackCellLoS` in `economy/attackGates.ts`, the area fan-out in
 * `resolve/attack.ts`), and cover still folds as usual.
 */
export default {
  id: "tg_arcing",
  effects: [],
} satisfies OverlayEntry;
