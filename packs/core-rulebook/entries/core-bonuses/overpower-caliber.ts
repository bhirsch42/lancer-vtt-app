import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Overpower Caliber (`cb_overpower_caliber`): "Choose one weapon. 1/round, when you hit with an
 * attack, you can cause it to deal +1d6 bonus damage."
 *
 * A free `action` gated on the `overpower_caliber` resource: it spends the charge and deals a
 * rolled 1d6 kinetic `extra_damage` to the target.
 *
 * GM-driven: the charge is set by hand each round (nothing refreshes it), and neither "when you
 * hit" nor the chosen weapon is checked; the player activates it after a hit. `bonusDamage: true`
 * is authored because RAW prints the term, but an activation has no attack in scope, so area
 * halving never applies here (`decisions/0051`, and the note on `bonusDamage` in
 * `packages/rules/src/encounter/effects/atoms.ts`).
 */
export default {
  id: "cb_overpower_caliber",
  effects: [
    {
      kind: "action",
      condition: {
        op: "resource",
        cmp: ">=",
        key: "overpower_caliber",
        value: 1,
        who: "self",
      },
      activation: "free",
      effect: [
        {
          op: "add_resource",
          target: "self",
          delta: -1,
          key: "overpower_caliber",
        },
        {
          op: "extra_damage",
          target: "target",
          bonusDamage: true,
          dice: {
            count: 1,
            sides: 6,
          },
          dtype: "kinetic",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
