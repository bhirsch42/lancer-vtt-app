import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * COMP/CON-Class Assistant Unit (`ms_comp_con_class_assistant_unit`): grants the AI tag and the
 * Engage COMP/CON protocol. A COMP/CON-controlled mech has no independent initiative and needs
 * direct input, and COMP/CON units are not true NHPs, so they can't enter cascade.
 *
 * No clauses; it is engine-native, one layer down. The system's tags are `[tg_ai, tg_no_cascade,
 * tg_unique]`. `tg_no_cascade` exempts it from the cascade check (`hasActiveCascadeSource`,
 * `packages/rules/src/encounter/tables.ts`), and the same tag pair is what
 * `checkEngageCompConLegality` gates `request_engage_compcon` on. That command lands the
 * marker-only "COMP/CON Engaged" status. The compendium `actions[0]` would mint a second, dead
 * "Engage COMP/CON" row beside the core one, so `actionRegistry.ts` suppresses it by item id
 * (`CANONICAL_DUPLICATE_GRANTED_ITEM_IDS`).
 *
 * Advisory: "acts independently" and "requires direct input" describe NPC-brain behavior the
 * engine doesn't model.
 */
export default {
  id: "ms_comp_con_class_assistant_unit",
  effects: [],
} satisfies OverlayEntry;
