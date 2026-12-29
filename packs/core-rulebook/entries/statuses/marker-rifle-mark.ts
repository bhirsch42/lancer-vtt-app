import { modifier, status, type OverlayEntry } from "@lancer-vtt/rules";
import { MARKER_RIFLE_MARK } from "../npcs/marker-rifle-scout";

/**
 * Marker Rifle Mark: not a RAW status. `npcf_marker_rifle_scout`'s hit plants it beside a [rules text omitted]
 * ."
 *
 * One modifier gated on the carrier still holding a Lock On: `ignoreTargetArmor` (Shredded's whole
 * math: no Armor and no Resistance against an attack, `nonAttackArmor`/`nonAttackResistant`
 * elsewhere) and Immunity to Invisible, so content can't make it Invisible. "Can't Hide" is the
 * Hide check's own gate (`checkHideCover` in `hide.ts`, which also reads the Lock On). Once the
 * Lock On is spent, the mark does nothing.
 *
 * The hit ties the mark to the Lock On (`{ kind: "while_status" }`), so it clears when the Lock On
 * does; the modifier's own Lock On gate covers a hand-applied mark with no tie.
 */
export default {
  id: MARKER_RIFLE_MARK,
  effects: [modifier({ ignoreTargetArmor: true, immunity: [{ kind: "status", name: "Invisible" }] }, { when: status("Lock On").isOn("target") })],
} satisfies OverlayEntry;
