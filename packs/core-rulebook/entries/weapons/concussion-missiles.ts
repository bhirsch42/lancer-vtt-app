import { onHit, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Concussion Missiles (`mw_concussion_missiles`): "The target must succeed on a Hull save or become
 * Impaired until the end of their next turn."
 *
 * An on-hit Hull save; on a fail the target is Impaired until the end of its next turn. The
 * weapon's KNOCKBACK 2 is its tag, which the `tg_knockback` template applies, so it isn't repeated
 * here.
 */
export default {
  id: "mw_concussion_missiles",
  effects: [
    onHit([{ op: "force_save", actor: "target", stat: "hull", on_fail: [status("Impaired").add("target", turnEnd("target"))] }]),
  ],
} satisfies OverlayEntry;
