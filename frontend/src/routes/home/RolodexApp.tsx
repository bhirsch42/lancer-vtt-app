/**
 * `<RolodexApp>` — CODEX's content: the campaign codex's dossier browser (lancers,
 * people, ships, factions, places), rendered as Union paperwork.
 *
 * This file is the **facade**: the component and its pure supporting module live in
 * [`rolodex/`](./rolodex/), and every import path this module offers resolves here
 * unchanged — matching `CombatApp.tsx`'s split over `combatApp/`.
 *
 * The split, so you know which file to open:
 * - [`rolodex/RolodexApp.tsx`](./rolodex/RolodexApp.tsx) — the component: the brief, the
 *   dossier card, and the lancer's file.
 * - [`rolodex/codexView.ts`](./rolodex/codexView.ts) — the content-only lookups (a cross-link's
 *   target, NAMED IN, the brief, the index). Unit-tested without a DOM.
 * - [`rolodex/lancers.ts`](./rolodex/lancers.ts) — the LANCERS filter and join. Unit-tested.
 * - [`rolodex/rolodex.css`](./rolodex/rolodex.css) — the `rlx-` style family.
 */
export { RolodexApp, ROLODEX_LIST } from "./rolodex/RolodexApp";
export {
  affiliationChip,
  crossLinks,
  locationRow,
  splitAnnotation,
  splitStamp,
  type LocationRow,
} from "./rolodex/codexView";
