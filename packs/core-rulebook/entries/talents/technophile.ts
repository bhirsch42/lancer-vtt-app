import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Technophile rank 1 (Servant Fragment):** "You have developed a custom NHP... incapable of
 * independent thought, relying on you for direction. When acting alone, they will follow the last
 * direction given and defend themself as needed; however, they have limited initiative and don't
 * benefit from your talents. You may choose for your mech to gain the Servant-Class NHP System."
 *
 * No clauses: the mechanics live one layer down. The granted system `ms_technophile_1` carries
 * `tg_ai` without `tg_no_cascade`, so it is a real cascade source (`hasActiveCascadeSource` /
 * `rollCascadeCheck` in `packages/rules/src/encounter/tables.ts`) and is not reachable by Engage
 * COMP/CON (`hasCompConSystem` in `packages/rules/src/encounter/economy.ts`). The acting-alone
 * behavior stays advisory: nothing in the turn economy tracks "acting alone".
 *
 * **Technophile rank 2 ([rules text omitted]
 * capable of independent thought... Replace your mech's Servant-Class NHP with the Student-Class
 * NHP." A roster swap with no combat mechanic, so no clauses.
 */
const rank1 = {
  id: "t_technophile:1",
  effects: [],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_technophile:2",
  effects: [],
} satisfies OverlayEntry;

export default [rank1, rank2];
