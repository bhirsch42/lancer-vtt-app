import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Chaff Grunt (Grunt template, base Trait), Core p.322: "[rules text omitted]
 *
 * ."
 *
 * Engine-native, `effects: []`: the 1 HP is the fixture's `{ id: "hp", val: 1, overwrite: true }`,
 * folded at spawn, and the save half is read by id in `packages/rules/src/encounter/grunt.ts` (a
 * passed `force_save`'s `on_pass` damage and a passed mine save both deal it nothing).
 */
export default { id: "npcf_chaff_grunt", effects: [] } satisfies OverlayEntry;
