import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * No Cascade (hidden tag): an AI system carrying it is never a cascade source. Engine-native, so
 * `effects: []`: `hasActiveCascadeSource` (`packages/rules/src/encounter/tables.ts`) skips a system
 * tagged both `tg_ai` and `tg_no_cascade`. The pair is also the cascade-immunity fact the Engage
 * COMP/CON command is gated on (`hasCompConSystem`), so `ms_comp_con_class_assistant_unit` is
 * cascade-immune and Engage-reachable, while a `tg_ai`-only system is neither.
 */
export default {
  id: "tg_no_cascade",
  effects: [],
} satisfies OverlayEntry;
