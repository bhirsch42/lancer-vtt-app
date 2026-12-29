import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Indestructible (Core p.105): "This equipment cannot be marked as Destroyed." Engine-native, so
 * `effects: []`: `isIndestructible` (`packages/rules/src/encounter/tables.ts`) reads the frozen tag
 * and excludes the item from System Trauma's destroy picks and from the same-mount collateral wipe.
 */
export default {
  id: "tg_indestructible",
  effects: [],
} satisfies OverlayEntry;
