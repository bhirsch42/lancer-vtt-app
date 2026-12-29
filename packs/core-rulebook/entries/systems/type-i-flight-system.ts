import { onEndTurn, turnStart, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Type-I Flight System (`ms_type_i_flight_system`): "You may choose to count any and all of your
 * movement as flying; however, you take Size +1 Heat at the end of any of your turns in which you
 * fly this way."
 *
 * Two clauses:
 * - a free `action` puts the choice to fly on the bar: Flying on self until the START of the
 *   carrier's next turn. The compendium record has no `actions[]`, so the bar row comes from the
 *   enumerate-time union, as for `ms_custom_paint_job`.
 * - a `turn_end` trigger adds Size+1 heat while the carrier holds Flying from THIS system.
 *
 * **Why until the start of the next turn.** The mech stays airborne through the enemy turns in
 * between (Ace's Acrobatics reads Flying there), and a turn-start expiry is still standing when
 * `turn_end` fires. The turn-END shape RBJJ uses doesn't work here: the first-turn punt
 * (`durationBus.ts`) carries it through to the end of the NEXT turn, where `driveEndTurn` expires
 * it before `turn_end` fires, so a mech could fly all of its second turn without re-electing and
 * pay nothing. With this shape, each turn the mech wants to fly it elects again and pays again
 * ("at the end of any of your turns in which you fly this way", Core p.121). A mech that elects
 * and doesn't move is grounded at `end_turn` before the heat check (the shipped fall rule), so it
 * pays nothing.
 *
 * The provenance gate is `sourceOverride: "ms_type_i_flight_system"` on the grant, read by
 * `has_status` with `source: { id: "ms_type_i_flight_system" }`.
 *
 * **Free, not Protocol.** RAW prints no Protocol tag on it: the book gives "3 SP, Unique" (Type-3
 * Projected Shield, on the same page, does print "Protocol"), and `lancer-data` has `tags:
 * [tg_unique]`, `actions: null` and a passive "any and all of your movement". A Protocol's
 * start-of-turn gate would forbid electing mid-turn, which the text allows
 * (`projects/protocol-ledger-raw-gaps.md` D3). `source: "carrier"` can't do it: a system-gathered
 * clause has no `carrierSource`, and every self-granted Flying has the carrier as its caster. So a
 * mech flying off an RBJJ Boost is not charged heat
 * (`packages/rules/src/encounter/typeIFlightElection.test.ts`).
 */
const SOURCE = "ms_type_i_flight_system";

export default {
  id: SOURCE,
  effects: [
    onEndTurn([{ op: "add_heat", target: "self", amount: { stat: "size", add: 1 } }], {
      when: { op: "has_status", who: "self", status: "Flying", source: { id: SOURCE } },
    }),
    {
      kind: "action",
      activation: "free",
      effect: [{ op: "add_status", status: "Flying", target: "self", sourceOverride: SOURCE, until: turnStart("target") }],
    },
  ],
} satisfies OverlayEntry;
