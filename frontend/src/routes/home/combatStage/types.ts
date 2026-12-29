/**
 * `<CombatStage>`'s own vocabulary types — the two armed-intent unions the host (`CombatApp`) threads
 * down as props, plus the view transform every pan/zoom/anchor computation shares. Re-exported
 * verbatim from `../CombatStage` (the facade), which is where every consumer outside this directory
 * still imports them from.
 */

/** The "draw" pointer tool a mode-independent GM/player may arm on the stage — a click-vertex
 *  polyline, a freehand drag stroke, or the drag ERASER. Deliberately NOT folded into
 *  {@link CombatTool} — that union gates the EDIT+GM-only authoring rail (`toolsDisabled` in
 *  `CombatApp`), while Draw is reachable by everyone, in any view mode. **Named `"eraser"`, not `"erase"`** — `combatAuthoring.ts`
 *  already has an unrelated `erase` TERRAIN brush (cell-keyed tile clearing); the two enums sharing a
 *  string in adjacent modules is a reading trap (see `GLOSSARY.md`'s *eraser (drag tool)*). */
export type DrawTool = "polyline" | "freehand" | "eraser" | null;

/**
 * The pointer tool the rail arms — the left-button intent. `select` (move/select, the default),
 * `pan` (sticky hand-drag), `wall` (the rubber-band edge-wall tool), `room` (the drag-a-box room
 * authoring tool), or `object` (the click-to-place destructible-object tool). A tile
 * `CombatBrush` is a separate intent; `pan`/`wall`/`room`/`object`/a brush are mutually
 * exclusive (the parent's `pickTool`/`pickBrush` enforce it), and space/middle always pan.
 */
export type CombatTool = "select" | "pan" | "wall" | "room" | "object";

export type View = { x: number; y: number; scale: number };
