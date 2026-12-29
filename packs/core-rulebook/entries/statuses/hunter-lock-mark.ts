import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Hunter Lock Mark: not a RAW status. `ms_hunter_lock` (HORUS Pegasus) plants it with its quick
 * action, `until: "scene"`: "Choose a character within Sensors: for the rest of the scene, your
 * first successful ranged or melee attack against them each round deals +3 bonus damage."
 *
 * A pure marker: the +3 lives on `ms_hunter_lock`'s own clauses, gated on `has_status(target,
 * "Hunter Lock Mark", source: self)`, so only the user's own mark counts.
 */
export default {
  id: "Hunter Lock Mark",
  effects: [],
} satisfies OverlayEntry;
