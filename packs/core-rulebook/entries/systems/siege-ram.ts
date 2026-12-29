import { onHit, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Siege Ram (`ms_siege_ram`): "When you Ram, you deal 2 kinetic damage on hit, and you deal 10 AP
 * kinetic damage when you Ram objects and terrain." The two riders are exclusive by target.
 *
 * One hit clause matched on the Ram verb (`verb: "ram"`, the attack-family fact `act_ram` carries).
 * `has_capability{who:"target",capability:"terrain"}` (an `objectProfile`) picks the 10 AP rider for
 * an object or a piece of placed terrain, else the 2. The 10 is `ap: true`. The 2 is the Ram's whole
 * damage, so it pays the character's Armor (BC-019: a Ram rolls no weapon damage to use it up).
 *
 * A Ram at an object goes through the same gates as one at a character: adjacency and Ram's Size
 * gate (`checkRamSize`). Map walls are not combatants and cannot be Rammed.
 */
export default {
  id: "ms_siege_ram",
  effects: [
    onHit(
      [
        {
          op: "if",
          cond: { op: "has_capability", who: "target", capability: "terrain" },
          then: [{ op: "extra_damage", target: "target", amount: 10, dtype: "kinetic", ap: true }],
          else: [{ op: "extra_damage", target: "target", amount: 2, dtype: "kinetic" }],
        },
      ],
      { match: { verb: "ram" } },
    ),
  ],
} satisfies OverlayEntry;
