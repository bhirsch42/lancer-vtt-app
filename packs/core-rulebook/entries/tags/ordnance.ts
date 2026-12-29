import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Ordnance (Core p.105): "This weapon can only be fired before the user moves or takes any other
 * actions on their turn, excepting Protocols... this weapon can't be used against targets in
 * engagement with the user's mech, and cannot be used for Overwatch." A recorded tag rider: the
 * engine applies it off the frozen profile. GMS carriers: `mw_anti_materiel_rifle`, `mw_howitzer`,
 * `mw_rocket_propelled_grenade`.
 */
export default {
  id: "tg_ordnance",
  effects: [modifier({ tag: { name: "ordnance" } })],
} satisfies OverlayEntry;
