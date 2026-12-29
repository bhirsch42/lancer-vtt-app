import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Weak (Grunt template, base Trait), Core p.322: "[rules text omitted]
 *
 * ."
 *
 * Engine-native, `effects: []`: the 1 Structure and 1 Stress are the fixture's overwrite bonuses,
 * folded at spawn, and the heat half is read by id in `packages/rules/src/encounter/grunt.ts`
 * (Heat damage from an attack or the GM, someone else's `add_heat`, and a Jockey's Shred each
 * destroy it; its own Heat (Self), Overcharge and self-targeted heat do not).
 */
export default { id: "npcf_weak_grunt", effects: [] } satisfies OverlayEntry;
