import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Stims (gear, Limited [rules text omitted]: Kick... Freeze...
 * Juice..." All three are narrative (staying awake, calm, heightened senses with an occasional
 * GM-adjudicated rage), with no combat mechanic to encode, so `effects: []`. An empty action clause
 * would say no more.
 */
export default {
  id: "pg_stims",
  effects: [],
} satisfies OverlayEntry;
