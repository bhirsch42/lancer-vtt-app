import { not, onStartTurn, or, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Winged (Monstrosity, Trait, optional mutation), Core p.325: "[rules text omitted]
 * ."
 *
 * Two clauses:
 *   - at the Monstrosity's own turn start, plant Flying on self until removed, unless it carries
 *     Immobilized, Stunned, Shut Down or Down and Out (Core p.63: a character that can't move
 *     begins falling). Those four names are `voluntaryMoveBar`'s can't-move bar
 *     (`packages/domain/src/encounter/movement.ts`). The engine grounds a flyer only when such a
 *     status arrives, so without this gate the clause would re-plant Flying under a standing one.
 *     Re-planting is otherwise a no-op (`status_add` is idempotent by name). There is no turn-end
 *     clear, unlike `npcf_blur_witch`: RAW says it needn't land.
 *   - a free LAND action, available while Flying, that removes it. It is not a printed action; it
 *     hands the GM back RAW's election.
 *
 * Flight itself is engine code keyed on the status name (`FLYING_STATUS`, `movement.ts`): passing
 * over occupants and solid terrain, no edge walls, difficult terrain at cost 1, and the seed
 * Flying entry's Immunity to Prone. It still cannot end on an occupied cell and is still stopped by
 * engagement. `applyEndTurn` (`handlers/turns.ts`) lands a flyer that spent no movement (p.63's
 * first risk), so a Monstrosity that moves stays up and one that stands still lands and re-arms at
 * its next turn start.
 *
 * GM-driven, in the advisories: the election itself ("MAY fly"), so it is airborne all of its own
 * turn, including before it moves; and p.63's third risk (structure or stress damage forces an
 * AGILITY save or a fall), which nothing wires.
 *
 * Gotchas: the fixture has no `actions[]`, so LAND surfaces by its BARE id through the carried
 * effect-action path (`economy/carriedActions.ts`), and a bare fire resolves every action clause on
 * the entry. Never add a second action clause; it would fire with Land. The row takes the
 * feature's compendium name through `actionRegistry.ts`'s `pilotEffectDisplay` NPC-feature arm.
 *
 * Open vocabulary demand: `standing_optional_flight_election`. An ordinary `move_token` never
 * consults the overlay, and `MoveAtom.as: "flying"` only makes an authored move fly. Wanted: an
 * electable per-walk movement-mode facet (say `movementModes: ["flying"]`) read by
 * `movementContext`, with an answer channel on the move path.
 */
const flying = status("Flying");
const cantMove = ["Immobilized", "Stunned", "Shut Down", "Down and Out"].map((name) => status(name).isOn());

export default {
  id: "npcf_winged_monstrosity",
  effects: [
    onStartTurn(
      [
        flying.add("self", UNTIL_REMOVED),
        {
          op: "advisory",
          message:
            "WINGED — the Monstrosity takes to the air at the start of its turn. AUTOMATED, and genuinely live, not a display chip: the seed overlay's Flying entry plus the HARD-CODED flyer branch in packages/domain/src/encounter/movement.ts (classifyOccupant tier 0 + movementContext) let it pass over every occupant — hostile, allied, pilot, or a genuinely-blocking object — and over solid-terrain cells, ignore edge walls, and ignore difficult-terrain cost (that last one is a LABELLED non-RAW inference, not printed rules); and the seed entry folds IMMUNITY to PRONE (RAW Core p.63), which blocks a content-path status_add \"Prone\" at emission. STILL TRUE and deliberately NOT exempted: it cannot END a move on an occupied cell, and it is still stopped by ENGAGEMENT — FLIGHT claims no engagement exemption (unlike TELEPORTATION). ALSO ALREADY ENFORCED, and it does most of RAW's work for this trait: Core p.63's flight RISKS. (1) \"When flying, characters must move at least 1 space on their turn or begin falling\" — end_turn strips Flying from a Monstrosity that spent no movement (handlers/turns.ts), so a stationary one lands on its own and the next turn start puts it back. (2) \"Flying characters begin falling if they become IMMOBILIZED, STUNNED, or otherwise can't move\" — enforced in BOTH directions. A can't-move status LANDING on an airborne Monstrosity grounds it in the same atomic apply (handlers/statuses.ts + interpret.ts), and this turn-start clause carries a condition refusing to plant Flying at all while the Monstrosity already carries Immobilized, Stunned, Shut Down or Down and Out — the same four names voluntaryMoveBar reads. So a Monstrosity still barred from moving when its next turn starts stays on the ground; clear the status and the following turn start puts it back up. (3) NOT AUTOMATED — \"Flying characters that take structure damage or stress must succeed on an AGILITY save or begin falling\" has no wiring at all: on a structure or stress roll, call for the AGILITY save yourself and remove Flying by hand on a failure. DEVIATION, READ THIS: RAW is an ELECTION — \"MAY fly whenever it moves\" — and this clause does not model the choice; the Monstrosity is airborne for the whole of its own turn whether or not it wants to be, including before it has moved at all. What that costs, concretely: it cannot fight from the deck on a turn it also wants to move, and nothing at the table can knock it PRONE during its own turn. The GM's hand-restore is the LAND action on this same feature (fire npcf_winged_monstrosity, Free) — land it and it stays down until its next turn start (demand standing_optional_flight_election). Note also that the grant lands at the Monstrosity's FIRST turn start, not at spawn: before it has ever activated it is a ground unit and CAN be knocked Prone.",
        },
      ],
      { when: not(or(...cantMove)) },
    ),
    {
      kind: "action",
      condition: flying.isOn(),
      activation: "free",
      effect: [
        flying.remove(),
        {
          op: "advisory",
          message:
            "LANDED — Flying is off, so the Monstrosity is a ground unit again: blocked by occupants and by solid terrain, paying difficult-terrain cost, stoppable at edge walls, and knock-down-able (no longer Immune to Prone). This action exists ONLY to hand the GM back RAW's per-move election, which this feature's turn-start clause otherwise pre-empts by putting the Monstrosity in the air for its whole turn — it is not a printed action and costs no real action economy (Free). It STAYS landed for the rest of this turn and through the round, and RE-ARMS on its own at the Monstrosity's next turn start. NOT AUTOMATED: the engine models no altitude at all — no vertical position, no falling damage, and no check that the cell beneath is free — so \"landing\" is purely this status flip, and it is deliberately free of the fall damage RAW would charge a mech dropping three or more spaces (this is a creature electing to land, not a mech that lost its lift). If a template's optional-pick top-up has put BURROWER on the same Monstrosity, note that a permanently-airborne creature burrowing into the ground is GM fiat: land it first, and remember Burrower's own Emerge does not lift Flying.",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
