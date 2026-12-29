import { not, onEndTurn, status, turnStart, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Spotter rank 1 (Particularize):** "When an allied character adjacent to you attacks a target
 * and consumes Lock On, they may roll twice and choose either result."
 *
 * One `advantage` replacement on the ally's attack roll, gated on `match.consumes: "Lock On"` (the
 * attacking ally's pre-roll consume answer, `settleConsumeChoice`; keeping Lock On forgoes the
 * roll-twice), conferred with `confer: "adjacent_allies_only"`: the confer gather reaches only
 * same-side allies adjacent to the Spotter, and the carrier's own gather skips it, so the Spotter's
 * own attack never gets it (RAW says "they", not "you"). It rewrites the roll before it is drawn
 * (two d20s, keep the higher). Lock On's own +1 Accuracy and consumption are the seed's,
 * separately. No advisory: the roll-twice is automatic, and a note on every such attack would read
 * as a GM warning.
 *
 * **Spotter rank 2 ([rules text omitted] not move and took the Lock
 * On Quick Tech action, you may Lock On once as a free action. Additionally, when you Lock On, you
 * learn your target's Armor, Speed, Evasion, E-Defense, Mech Skills, and current HP, and can share
 * this information with allies."
 *
 * - **The reveal** (developer, 2026-10-01: mechanize it, not an advisory): an action-taken clause
 *   matched on `verb: "lock_on"` (Lock On's ledger id is `quick_tech`, shared with Scan, Bolster
 *   and Invade) sets the Lock On target's disclosure to `"full"`, the same reveal a Scan makes.
 *   Disclosure tiers nest, so the stat block brings the loadout with it (an over-grant: RAW names
 *   stats only). Current HP still follows the encounter's `showEnemyHp` setting. Disclosure is
 *   table-wide, which is the "share with allies".
 * - **The free Lock On:** the same clause plants a `Panopticon Ready` marker when the Spotter has
 *   not moved this turn (`moved_this_turn`, the turn's spend counter). A later move takes it off
 *   (an `on: "move"` clause; the `movement` expiry would also end it at turn end, before the
 *   turn-end fire reads it). At the end of the turn a marked Spotter is asked whether to Lock On, then
 *   picks a character within Sensors and line of sight; the pick gains Lock On and the same reveal.
 *   The ask is a turn-end prompt, so it reaches the table only through `request_end_turn` (the
 *   browser's End Turn). A raw `end_turn` command takes the first options (Lock On, the first
 *   candidate) with a warning, as every turn-end pick does on the command tier.
 *
 * "Did not move" reads voluntary movement: a Boost that moves nothing, a push, or a pull leaves
 * the free Lock On available. A raw `move_token` is a gameplay move and takes the marker off like
 * any other (BC-062); a GM's free placement (`place_token`) or teleport fires no `on: "move"` clause
 * and leaves it on.
 */
const rank1 = {
  id: "t_spotter:1",
  effects: [
    {
      kind: "replacement",
      name: "Particularize",
      on: "roll",
      roll: "attack",
      confer: "adjacent_allies_only",
      match: { family: "attack", consumes: "Lock On" },
      instead: { op: "advantage" },
    },
  ],
} satisfies OverlayEntry;

const ready = status("Panopticon Ready");

const rank2 = {
  id: "t_spotter:2",
  effects: [
    {
      kind: "triggered",
      on: "action",
      match: { family: "action", verb: "lock_on" },
      effect: [
        { op: "reveal", level: "full", target: "target" },
        { op: "if", cond: not({ op: "moved_this_turn", who: "self" }), then: [ready.add("self", turnStart("source"))] },
      ],
    },
    { kind: "triggered", on: "move", effect: [ready.remove("self")] },
    onEndTurn(
      [
        ready.remove("self"),
        {
          op: "choose",
          prompt: "panopticon",
          options: [
            {
              id: "lock_on",
              label: "Lock On (Panopticon, free)",
              effect: [
                {
                  op: "choose_from_area",
                  prompt: "panopticon_target",
                  in: { shape: "disk", size: 10, size_from: "sensors", origin: "self", select: "character", where: { op: "line_of_sight", who: "self", relativeTo: "target" } },
                  as: "target",
                  effect: [
                    { op: "add_status", status: "Lock On", until: UNTIL_REMOVED, target: "target" },
                    { op: "reveal", level: "full", target: "target" },
                  ],
                },
              ],
            },
            { id: "skip", label: "Skip", effect: [] },
          ],
        },
      ],
      { when: ready.isOn("self") },
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
