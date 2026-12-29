/**
 * `<CombatStage>` — COMBAT.app's tabletop. This file is the **facade**: the component and its
 * supporting modules live in [`combatStage/`](./combatStage/), and every import path and exported
 * symbol this module ever offered still resolves here unchanged.
 *
 * The split, so you know which file to open:
 * - [`combatStage/CombatStage.tsx`](./combatStage/CombatStage.tsx) — the component itself: the Pixi
 *   mount, the pointer handlers (`onMouseDown`/`onMouseMove`/`onMouseUp`/click/dblclick), the token
 *   drag, and the view transform. Its header comment is the full architecture note for the surface.
 * - [`combatStage/props.ts`](./combatStage/props.ts) — the whole prop contract.
 * - [`combatStage/types.ts`](./combatStage/types.ts) — `DrawTool`, `CombatTool`, `View`.
 * - [`combatStage/constants.ts`](./combatStage/constants.ts) — zoom bounds, preview palette, gesture budgets.
 * - [`combatStage/boardDebug.ts`](./combatStage/boardDebug.ts) — the TEST-ONLY `window.__combatBoardDebug` hook.
 * - `combatStage/use*.ts` — the gesture/state clusters: authoring drags, draw + eraser, annotation
 *   selection, pan, ping hold, cursor + move-preview streams, held-space, attack hover, and the two
 *   renderer-bridge hooks (`useBoardSync`, `useAuthoringPreviewSync`).
 * - [`combatStage/AnnotationInspector.tsx`](./combatStage/AnnotationInspector.tsx) — the tiny
 *   recolor/delete panel a double-clicked stroke opens.
 */
export { CombatStage } from "./combatStage/CombatStage";
export type { CombatTool, DrawTool } from "./combatStage/types";
