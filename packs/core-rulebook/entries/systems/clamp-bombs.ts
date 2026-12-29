import { status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Clamp Bombs (`ms_clamp_bombs`), Limited 4, Quick deployable: "[rules text omitted]
 *  succeed on an Engineering save, or
 * the bombs [rules text omitted] detonate, dealing 1d6+3 AP Explosive
 * damage. All characters adjacent to the target take half damage. The target can disarm and detach
 * the bombs by voluntarily moving at least 4 spaces before the end of their turn."
 *
 * The record has no `actions[]`, so the bomb is row `ms_clamp_bombs:0` (`decisions/0123` D3). Any
 * target, ally or not, makes an Engineering save against the bomber's save target. On a fail the
 * `Clamp Bombs Attached` marker (lancer-data's `add_special` name) lands on the target until the
 * end of its next turn, the detonation moment, with an advisory for the GM; a pass lands nothing.
 *
 * Limited 4 is engine-native: `freezeActionCaps`
 * (`packages/rules/src/encounter/spawn/actionFreeze.ts`) freezes the cap off the item's
 * `tg_limited`, so don't add `limitedUses` (the `ms_turret_drones` precedent).
 *
 * GM-driven, through the advisory: the detonation, its splash and the move-4 disarm. They belong on
 * a companion `Clamp Bombs Attached` status entry, since only the victim's own carriers see its
 * turn end and its moves; a turn clause here would fire at the bomber's turn end. Sensors range is
 * the GM's too.
 *
 * Open vocabulary demand: `damage_dice` (atom): one rolled 1d6+3 AP hit, halved from the same roll
 * onto each adjacent character. The `damage` atom has `ap` but no `dice`, and `extra_damage` skips
 * armor and the cascade and re-rolls per `for_each` target.
 */
export default {
  id: "ms_clamp_bombs",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "force_save",
          actor: "target",
          stat: "engineering",
          on_fail: [
            status("Clamp Bombs Attached").add("target", turnEnd("target")),
            {
              op: "advisory",
              message: "Clamp Bombs CLAMPED ON: at the end of the target's next turn they DETONATE for 1d6+3 AP Explosive damage to the target, and every character adjacent to the target takes half. The target can DISARM by voluntarily moving at least 4 spaces before the end of that turn. NOT AUTOMATED — the 'Clamp Bombs Attached' marker expires at that turn-end (the detonation moment); the GM rolls the detonation and rules the disarm (companion status entry not yet authored; demand damage_dice).",
            },
          ],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
