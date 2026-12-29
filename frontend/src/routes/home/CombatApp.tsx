/**
 * `<CombatApp>` — the content of the GM desktop's **COMBAT.app** window: the live combat surface for
 * one encounter. This file is the **facade**: the component and its supporting modules live in
 * [`combatApp/`](./combatApp/), and every import path and exported symbol this module ever offered
 * still resolves here unchanged (including the eight pure predicates the unit tests import from it).
 *
 * The split, so you know which file to open:
 * - [`combatApp/CombatApp.tsx`](./combatApp/CombatApp.tsx) — the component itself: the room clients,
 *   the armed-aim/window/esc wiring, the fire + inspector handlers, and the render.
 * - [`combatApp/predicates.ts`](./combatApp/predicates.ts) — the pure fire-time / prompt-window /
 *   overwatch-ack gates, each pinned by its own unit test.
 * - [`combatApp/useTargetingWashes.ts`](./combatApp/useTargetingWashes.ts) — every derivation the
 *   board paints targeting from, and the one exclusivity contract that keeps them from stacking.
 * - [`combatApp/useAuthoringToolbar.ts`](./combatApp/useAuthoringToolbar.ts) — the board-authoring
 *   toolbar state and its mutual-exclusion `pick*` rule.
 * - [`combatApp/useCombatKeyboard.ts`](./combatApp/useCombatKeyboard.ts) — the single keyboard root.
 * - [`combatApp/useSitrepZones.ts`](./combatApp/useSitrepZones.ts) — zones paired with live clearance.
 * - `combatApp/{BoardToolRail,CombatWindow,CombatDice}.tsx` — the board tool rail, the Esc-layer-wired
 *   window shell, and the way to the DICE rail page.
 */
export { CombatApp } from "./combatApp/CombatApp";
export {
  isBackswingReservationFire,
  isSkirmishPrimaryFire,
  overwatchTakeAckMatches,
  promptDeciderName,
  promptSourceName,
  resolveSkirmishFireChoices,
  shouldKeepSkirmishAimForRider,
  suppressPromptModalForGmBystander,
} from "./combatApp/predicates";
