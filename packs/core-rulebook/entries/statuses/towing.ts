import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Towing: not a RAW status. `ms_cable_winch_system`'s Tow action plants it on the tower, with the
 * cable's other end as `partner`: "Either character can tow the other, obeying the normal rules for
 * lifting and dragging, and becoming Slowed while doing so."
 *
 * Enforced by name in the engine (`TOWING_STATUS`): its carrier is Slowed (`isSlowed`) and can't
 * take reactions (the reaction wall), and the partner follows its moves when it is at most twice
 * the tower's Size (`towedPartnerOf`, `dragRecompute.ts`), so the cable's tether never stretches.
 */
export default {
  id: "Towing",
  effects: [],
} satisfies OverlayEntry;
