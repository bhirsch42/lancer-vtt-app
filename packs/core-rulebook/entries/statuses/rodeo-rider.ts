import { type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Rodeo Rider: the rider-side marker of a Black Thumb Rodeo (`t_black_thumb:2`, Long Rim,
 * `@massif/long-rim-data` 1.2.2). `begin_rodeo` plants it on the pilot it mints on the mech's cell,
 * `partner`-stamped at the mech; the engine reads the name for co-location (`RODEO_RIDER_STATUS`).
 *
 * "While in rodeo, your pilot is immune to involuntary movement": an ungated `forced_move`
 * immunity, read by every push, pull and knockback.
 *
 * "If you lose your personal shield for any reason, you are immediately forced back inside your
 * mech, ending the effect, and you cannot start a rodeo again on your following turn": the shield
 * disperses on the first damage (`Personal Shield`'s own clause), so this clause ends the rodeo on
 * that same damage, at a lower priority so the dispersal lands first, and locks the restart out
 * until the end of the mech's next turn.
 *
 * Disclosed approximation: the shield's other loss, the end of the scene, has nothing left to end.
 */
export default {
  id: "Rodeo Rider",
  effects: [
    { kind: "modifier", mod: { immunity: [{ kind: "forced_move" }] } },
    {
      kind: "triggered",
      on: "damage",
      priority: -1,
      effect: [{ op: "end_rodeo", lockout: { status: "Rodeo Lockout", until: { kind: "turn", edge: "end", who: "target" } } }],
    },
  ],
} satisfies OverlayEntry;
