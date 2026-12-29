import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * AI: the mech carries an NHP, which risks CASCADE (Core p.71). Engine-native, so `effects: []`:
 * a mech with an equipped system tagged `tg_ai` (and not `tg_no_cascade`) rolls the cascade check
 * on every structure and overheating check (`hasActiveCascadeSource`/`rollCascadeCheck` in
 * `packages/rules/src/encounter/tables.ts`). On a natural 1 it gains the marker status Cascading,
 * enforced by the GM-takeover gate (`controlsAndNotCascading`, `packages/domain/src/permissions.ts`);
 * Shut Down clears it (`packages/rules/src/encounter/shutdown.ts`).
 */
export default {
  id: "tg_ai",
  effects: [],
} satisfies OverlayEntry;
