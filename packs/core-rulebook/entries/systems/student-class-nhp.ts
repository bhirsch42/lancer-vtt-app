import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Student-Class NHP (`ms_technophile_2`, Technophile rank 2's special equipment): "[rules text omitted]
 *  may reroll any mech skill check or save.
 * You must keep the new result, even if it's worse."
 *
 * A reroll replacement on the mech's checks: after a failed save or check the mech is asked
 * keep-or-reroll (`reroll:ms_technophile_2:<id>:<stat>`), once a round (`consume_cap:ms_technophile_2`),
 * and the new roll stands.
 * The ask reaches a forced save (`force_save`) and every engine self-roll that rides a mine's
 * detonation; the AI tag is the frozen `tg_ai` and needs no clause. Offered on a fail only: rerolling
 * a pass has no use.
 */
export default {
  id: "ms_technophile_2",
  effects: [{ kind: "replacement", name: "Student-Class NHP", on: "check", check: "save_check", instead: { op: "reroll", perRound: true } }],
} satisfies OverlayEntry;
