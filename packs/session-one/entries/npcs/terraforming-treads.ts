import { not, onStartTurn, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Terraforming Treads (Terraforming Rig, System): "The rig is always TERRAFORMING. …" (full text in
 * `content/npc_features.json`).
 *
 * One clause: at each turn start, plant "Terraforming" on self until removed, unless already
 * there. Everything else is engine code keyed on that status name (`TERRAFORMING_STATUS`,
 * `packages/domain/src/encounter/movement.ts`): passing through and ending on occupants, solid
 * terrain and edge walls, and the bulldoze sweep (`packages/rules/src/encounter/bulldoze.ts`) that
 * erases terrain, damages and knocks back what it crosses.
 */
const terraforming = status("Terraforming");

export default {
  id: "npcf_terraforming_treads",
  effects: [onStartTurn([terraforming.add("self", UNTIL_REMOVED)], { when: not(terraforming.isOn()) })],
} satisfies OverlayEntry;
