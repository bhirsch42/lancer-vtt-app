import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Shatterhead Colony Missiles (`mw_shatterhead_colony_missiles`, Main Launcher, Saladin LL1): "The
 * final attack roll for this weapon can never be affected by difficulty."
 *
 * A weapon-own `ignoreDifficulty`: the to-hit reads it off this entry when this weapon fires and
 * drops each net-negative accuracy source (cover, Impaired, a target's defensive Difficulty, the
 * GM's own `--accuracy` below 0), keeping every source that adds Accuracy.
 */
export default {
  id: "mw_shatterhead_colony_missiles",
  effects: [modifier({ ignoreDifficulty: true })],
} satisfies OverlayEntry;
