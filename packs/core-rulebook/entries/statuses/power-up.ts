import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Power Up: the Everest's CORE Power (Hyperspec Fuel Injector) status, self-applied `until:
 * "scene"`: "For the rest of this scene, you gain +1 Accuracy on all attacks, checks, and saves..."
 *
 * `attackerAccuracy` covers attacks; `saveCheckBonus` covers both checks and saves (read by
 * every save/check fold: forced saves, `saves.ts`, `contest.ts`, and `selfCheck.ts`'s burn, terrain,
 * mine, meltdown and structure/stress-table rolls). No `consumeOnSaveCheck`: the bonus lasts the whole scene.
 */
export default {
  id: "Power Up",
  effects: [modifier({ attackerAccuracy: 1, saveCheckBonus: 1 })],
} satisfies OverlayEntry;
