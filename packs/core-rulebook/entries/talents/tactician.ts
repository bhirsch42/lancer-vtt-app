import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Tactician rank 1 (Opportunist):** "1/round, gain +1 Accuracy on any melee attack if at least
 * one allied character is Engaged with your target."
 *
 * A melee-matched accuracy modifier gated on `exists_ally` adjacent to the target (live map
 * geometry, self excluded), with a 1/round `consumeResourceOnApply` on the `mod`.
 *
 * **Tactician rank 2 (Solar Backdrop):** "1/round, gain +1 Accuracy on any ranged attack made while
 * you are at a higher elevation than your target." The same shape, matched on `ranged` and gated
 * on a `gm_ruling`: elevation is not in game state, so the GM answers the RAW question when the
 * attack resolves (an interactive resolution pauses on it; a replay reads the recorded answer).
 * Coverage tiers the clause advisory because a GM ruling is in the loop (`decisions/0183`).
 */
const oncePerRound = (key: string) => ({ consumeResourceOnApply: { key, max: 1 } });

const rank1 = {
  id: "t_tactician:1",
  effects: [
    modifier(
      { attackerAccuracy: 1, ...oncePerRound("t_tactician:1") },
      { when: { op: "exists_ally", who: "attacker", rel: "adjacent", relativeTo: "target" }, match: { weaponType: "Melee" } },
    ),
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_tactician:2",
  effects: [
    modifier(
      { attackerAccuracy: 1, ...oncePerRound("t_tactician:2") },
      {
        when: { op: "gm_ruling", id: "higher_elevation", prompt: "Is {self} at a higher elevation than {target}?" },
        match: { ranged: true },
      },
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
