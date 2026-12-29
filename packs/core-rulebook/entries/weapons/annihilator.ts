import { onHit, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Annihilator (`mw_annihilator`), Main CQB, AP, Heat 2 (Self), Range 5, Threat 3, 1d3+2 Energy, On
 * Hit: "Make a secondary attack against all characters within burst 1 of the target. These attacks
 * can't deal bonus damage, and don't trigger the Annihilator's heat cost or secondary attacks."
 *
 * One hit clause: each other character within Burst 1 of the hit target takes a `forced_attack` with
 * the Annihilator, marked `secondary` (no Heat (Self), no bonus damage, and this clause does not fire
 * again) and `consume: false`. The referee resolves them after the hit, each its own attack roll and
 * damage roll. The wielder, if caught, is not attacked.
 */
export default {
  id: "mw_annihilator",
  effects: [
    onHit([
      {
        op: "for_each",
        as: "target",
        in: { shape: "disk", size: 1, origin: "target", select: "character", exclude_origin: true },
        effect: [{ op: "forced_attack", weapon: "mw_annihilator", attacker: "self", target: "target", consume: false, secondary: true }],
      },
    ]),
  ],
} satisfies OverlayEntry;
