import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Stasis: the status `ms_stasis_generator` (HA Napoleon) plants: "gain Immunity to all damage and
 * effects, and can't be moved, targeted, or affected by any other character or effect."
 *
 * The blanket `{ kind: "all" }` scope, honored at every immunity read-site: statuses, damage, tech
 * actions, forced movement ("can't be moved") and direct targeting ("can't be targeted"). An
 * enumerated list of statuses would miss any status not on it. Not modeled here: "This can be used
 * on each character 1/scene" (the open `per_target_scene_use_cap` demand on the generator).
 */
export default {
  id: "Stasis",
  effects: [modifier({ immunity: [{ kind: "all" }] })],
} satisfies OverlayEntry;
