import { and, not, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Mirage: the status Neurospike's Mirage plants (`ms_neurospike`) on the unit it hides, with the
 * invaded mech as its `partner`. "Your target treats you, or the character you chose, as Invisible
 * until the end of their next turn."
 *
 * Observer-relative (ruling 5): Invisible's pre-roll coin (a `miss_chance` replacement on the attack
 * attempt), for the partner's attacks on the carrier and no one else's. A carrier already Invisible rolls Invisible's own coin
 * instead, so the two never stack to 75%.
 */
export default {
  id: "Mirage",
  effects: [
    {
      kind: "replacement",
      name: "Mirage",
      on: "attack_attempt",
      condition: and({ op: "attacker_is", who: "partner" }, not(status("Invisible").isOn("target"))),
      instead: { op: "miss_chance", chance: 0.5 },
    },
  ],
} satisfies OverlayEntry;
