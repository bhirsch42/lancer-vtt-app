import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Chaff Launchers (Ace, optional [rules text omitted]
 *
 * ."
 *
 * Both halves live on Barrel Roll (`barrel-roll-ace.ts`), which reads this feature's presence by
 * id. This entry is an engine-native carrier, `effects: []`, so the feature resolves.
 */
export default { id: "npcf_chaff_launchers_ace", effects: [] } satisfies OverlayEntry;
