import { modifier, status, type OverlayEntry } from "@lancer-vtt/rules";
import { MARKERLIT } from "../systems/markerlight";

/**
 * Markerlit: not a RAW status. `ms_markerlight`'s hit plants it on the target, sourced by the
 * attacker, until removed: "they … cannot benefit from soft cover until the Lock On is cleared".
 *
 * One modifier, `deniesSoftCover`, gated on the carrier still holding a Lock On: an attack on it
 * ignores its soft cover (terrain, Soft Cover status, an allied drone's aura); hard cover still
 * counts. Once the Lock On is cleared, the mark does nothing.
 *
 * The hit ties the mark to the Lock On (`{ kind: "while_status" }`), so it clears when the Lock On
 * does; the modifier's own Lock On gate covers a hand-applied mark with no tie.
 */
export default {
  id: MARKERLIT,
  effects: [modifier({ deniesSoftCover: true }, { when: status("Lock On").isOn("self") })],
} satisfies OverlayEntry;
