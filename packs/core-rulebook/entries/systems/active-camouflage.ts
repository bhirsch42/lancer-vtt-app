import { status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Active Camouflage (`ms_active_camouflage`), Protocol: "You become Invisible until you take damage,
 * or until the end of your next turn."
 *
 * A protocol `action` that makes the carrier Invisible until the end of its next turn (its cleanup
 * listener skips the turn it was applied on) or until it takes damage (`endsOn`, any damage, from an
 * attack or a burn tick alike), then charges the printed 2 Heat (Self): `resolveActivate`
 * charges no system `tg_heat_self` by itself (Blinkshield's precedent). It is authored
 * under the bare id; `gatherActions` (`packages/rules/src/encounter/effects/loader.ts`) falls back
 * from the frozen composite `ms_active_camouflage:0` to it.
 */
export default {
  id: "ms_active_camouflage",
  effects: [
    {
      kind: "action",
      activation: "protocol",
      effect: [{ ...status("Invisible").add("self", turnEnd("source")), endsOn: [{ on: "damage" }] }, { op: "add_heat", target: "self", amount: 2 }],
    },
  ],
} satisfies OverlayEntry;
