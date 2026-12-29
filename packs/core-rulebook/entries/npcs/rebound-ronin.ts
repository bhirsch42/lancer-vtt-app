import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Rebound (Ronin, System, Shield, Reaction, 1/round), Core p.310. Trigger: "The Ronin takes damage
 * from a ranged attack." Effect: "[rules text omitted]
 * ."
 *
 * An optional reaction at the damage window (RAW's trigger is post-roll, unlike Hunker Down's,
 * which reacts to the attack outcome). `match` spells out `family: "damage"`: a bare `{ ranged: true }` silently never
 * matches. The body is `roll` 1d6 with `on_hit` at 4+, so `roll`'s own threshold is the condition
 * and no `if` is needed; the hit branch resists the pending damage. The 1/round cap is the
 * carrier's Reaction budget keyed by this entry's id, spent whether or not the roll succeeds.
 * `name: "Rebound"` is the offer's title and prompt text only; a pilot/npc-feature offer keeps the
 * feature id as its budget key (`reactionRegistry.ts`'s `compileAuthoredOffers`).
 *
 * No `hit` fact: RAW's trigger is taking damage, so a Reliable weapon's floor on a miss offers it
 * too (`gatherReliableMissReaction`); a 4+ resists the floor and reflects the attack.
 *
 * The hit branch also queues `forced_attack { weapon: "triggering" }`, the repeat form: it
 * re-resolves the original intent (same weapon instance, profile, mode, declared accuracy and
 * damage scale) as a fresh roll against the attacker's own defense, through the full damage
 * pipeline, in the same resolution. `attacker` and `target` both bind to the damage window's
 * attacker, so the attacker repeats the attack against themselves. `reactions: false` closes the
 * repeat's own reaction windows (no Brace, no second Rebound, no recursion); `consume: false`
 * spends no Loading, Limited or Recharge on it. Heat (Self) still lands: the weapon is genuinely
 * fired again. One 4+ gates both halves; a failed roll neither resists nor reflects.
 */
export default {
  id: "npcf_rebound_ronin",
  effects: [
    {
      kind: "triggered",
      on: "damage",
      match: {
        family: "damage",
        ranged: true,
      },
      optional: true,
      name: "Rebound",
      effect: [
        {
          op: "roll",
          cmp: ">=",
          count: 1,
          on_hit: [
            {
              op: "resist_pending_damage",
            },
            {
              op: "forced_attack",
              weapon: "triggering",
              attacker: "attacker",
              target: "attacker",
              reactions: false,
              consume: false,
            },
          ],
          sides: 6,
          threshold: 4,
        },
      ],
    },
  ],
} satisfies OverlayEntry;
