import { modifier, not, onAttack, onStartTurn, status, UNTIL_REMOVED, type EffectAtom, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Skirmisher rank 1 (Integrated Chaff [rules text omitted] cover.
 * You lose this cover if you attack or force another character to make a save."
 *
 * The talent grants a private marker, `Skirmisher's Cover`, so losing it never strips a "Soft
 * Cover" status another source planted, and the marker grants the `softCover` facet: the attack
 * cover fold floors a ranged attack's cover to soft (+1 Difficulty, `foldAttackCover`). So it doesn't
 * stack with other cover, Seeking ignores it, and Markerlight's mark strips it.
 *
 * - At turn start, add the marker until removed (`add_status` is idempotent).
 * - While the carrier holds the marker it counts as having soft cover. The gate reads `who:
 *   "target"`: `grantsSoftCover` binds the carrier as both `self` and `target`.
 * - When the carrier declares an attack, remove it. `fireAttackDeclared` gathers only the
 *   attacker's own handlers, and fires once per declaration, not once per Blast target.
 * - When the carrier forces a save, remove it, unless the save is its own (`not(target_is self)`,
 *   RAW's "another character"). `fireForcedSaveDeclared` gathers only the compelling actor's
 *   handlers.
 *
 * Skirmisher rank [rules text omitted], e.g.
 * from Overwatch), you may move 2 spaces. This movement ignores engagement and doesn't provoke
 * reactions."
 *
 * Declaring a Skirmish asks a `lockbreaker` choice: no move (the default an unanswered resolution
 * takes), move before, or move after. "Before" moves at once, ahead of the roll; "after" moves
 * once the attack has resolved, read back through `chose`. The move is `move_spaces` 2: a board
 * pick of where a 2-space move can end, past engagement, provoking nothing. A Barrage shot
 * presents as `skirmish` too (`ATTACK_VERBS` has no barrage), so a Barrage asks once per shot;
 * RAW gives it no move.
 */
const cover = status("Skirmisher's Cover");

const lockbreakerMove: EffectAtom = { op: "move_spaces", dist: 2 };

const rank1 = {
  id: "t_skirmisher:1",
  effects: [
    onStartTurn([cover.add("self", UNTIL_REMOVED)]),
    modifier({ softCover: true }, { when: cover.isOn("target") }),
    onAttack({ phase: "declared" }, [cover.remove()]),
    {
      kind: "triggered",
      on: "save",
      match: { family: "save", phase: "declared" },
      condition: not({ op: "target_is", who: "self" }),
      effect: [cover.remove()],
    },
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_skirmisher:2",
  effects: [
    onAttack({ phase: "declared", verb: "skirmish" }, [
      {
        op: "choose",
        prompt: "lockbreaker",
        options: [
          { id: "no", label: "Lockbreaker: no move", effect: [] },
          { id: "before", label: "Lockbreaker: move 2 before", effect: [lockbreakerMove] },
          { id: "after", label: "Lockbreaker: move 2 after", effect: [] },
        ],
      },
    ]),
    onAttack({ phase: "resolved", verb: "skirmish" }, [lockbreakerMove], { when: { op: "chose", key: "lockbreaker", value: "after" } }),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
