import { and, modifier, onHit, or, push, status, type OverlayEntry, type Predicate } from "@lancer-vtt/rules";

/**
 * **Juggernaut rank 1 (Momentum):** "When you Boost, your next Ram before the start of your next
 * turn gains +1 Accuracy and knocks your target back an additional 2 spaces."
 *
 * Three clauses around a `Juggernaut Charged` marker:
 * - Boosting adds the marker until the start of the carrier's next turn.
 * - While charged, +1 Accuracy scoped by `attackScope: { verb: "ram" }`. The pre-roll fold strips
 *   the facet on any other verb (`scopeAttackModifiers`), so a Skirmish gets +0. A `condition`
 *   can't do this: the pre-roll predicate context carries no action identity.
 * - On a hit while charged, push the target 2 more and remove the marker. The on-hit context has no
 *   action id either, so the Ram is recognized by the seed Ram entry's `ram_push` choice, which
 *   only Ram writes and which it always decides on a hit. `priority: -1` guarantees Ram's handler
 *   decides it first.
 *
 * "Your next Ram" is approximated by "any Ram before the marker goes": a mech gets one Ram a turn,
 * so they coincide unless some other source grants a second Ram use.
 *
 * **Juggernaut rank 2 ([rules text omitted] a space
 * occupied by another character, the other character must succeed on a Hull save or be knocked
 * Prone. If you Ram a target into an obstruction large enough to stop their movement, your target
 * takes 1d6 kinetic damage."
 *
 * One Ram hit clause (`verb: "ram"`) that runs after every push of the same Ram (`priority: -2`,
 * behind Ram's own knockback and rank 1's extra 2). A push that stops short records why in the
 * resolution ledger (`collided`):
 * - **Into a character:** each character in the space the target was driven into
 *   (`for_each` with `collided`) makes a Hull save against the Juggernaut or falls Prone, Prone
 *   lasting as Ram's own does.
 * - **Into an obstruction** (a blocking character, an object, solid terrain): the target takes
 *   1d6 kinetic, mitigated as damage. A large hostile in the way is both.
 * - **1/round:** a round cap spent only when one of the two happens.
 *
 * Pushing a target off the map edge is neither. "Ram a target into" needs the Ram's push, so a
 * Ram without the knockback (Ram's `no_push` answer) never collides.
 */
const charged = status("Juggernaut Charged");
const ramPush = (value: "push" | "no_push") => ({ op: "chose", key: "ram_push", value }) as const;

const rank1 = {
  id: "t_juggernaut:1",
  effects: [
    {
      kind: "triggered",
      on: "action",
      match: { family: "action", actionId: "boost" },
      effect: [charged.add("self", { kind: "turn", edge: "start", who: "source" })],
    },
    onHit([push(2), charged.remove("attacker")], {
      when: and(charged.isOn("attacker"), { op: "or", preds: [ramPush("push"), ramPush("no_push")] }),
      priority: -1,
    }),
    modifier({ attackerAccuracy: 1, attackScope: { verb: "ram" } }, { when: charged.isOn() }),
  ],
} satisfies OverlayEntry;

const collided = (w: "character" | "obstruction"): Predicate => ({ op: "collided", who: "target", with: w });

const rank2 = {
  id: "t_juggernaut:2",
  effects: [
    onHit(
      [
        {
          op: "if",
          cond: collided("obstruction"),
          then: [{ op: "roll", count: 1, sides: 6, threshold: 1, bind: "kinetic_mass", on_hit: [{ op: "damage", amount: { rolled: "kinetic_mass" }, dtype: "kinetic", target: "target" }] }],
        },
        {
          op: "for_each",
          in: { shape: "disk", size: 0, origin: "target", select: "character", exclude_origin: true, collided: true },
          as: "target",
          effect: [
            {
              op: "force_save",
              stat: "hull",
              actor: "target",
              cause: "prone",
              on_fail: [{ op: "add_status", status: "Prone", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
            },
          ],
        },
      ],
      {
        match: { verb: "ram" },
        when: or(collided("character"), collided("obstruction")),
        priority: -2,
        consumeResourceOnApply: { key: "t_juggernaut:2", max: 1 },
      },
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
