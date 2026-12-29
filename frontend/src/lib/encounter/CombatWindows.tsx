/**
 * `CombatWindows` — the **draggable GMS//OS window bodies** for COMBAT.app's combat-resolution UI.
 * Each is the `children` of a {@link WindowFrame} the {@link useCombatWindows} registry opens over the
 * combat canvas; together they are the whole fight loop.
 *
 *   - {@link InspectorBody} — bound to the current selection: HP/heat tracks, status chips, the
 *     Skirmish/Activate action bar (targets by clicking a token on the canvas), and mid-fight
 *     base-edit. Renders an empty hint when nothing is selected.
 *   - {@link TerrainLegendBody} — the presence-driven key to the board's terrain marks: what each
 *     hatch, veil, stipple, rim and wall means mechanically, listing ONLY the classes this board
 *     actually draws. Read-only and mode-independent (a GM needs it mid-fight at least as much as
 *     while authoring); its contents are the pure `routes/home/terrainLegend.ts`.
 *   - {@link TileInfoBody} — everything about the square under the cursor, in two structurally
 *     separate registers: the authored truth (four fixed channel rows plus whatever walls, objects
 *     and clouds stand here) and, only while an attack is armed, the resolved truth for that one
 *     shot. Where the legend explains a mark, this explains a tile; its contents are the pure
 *     `routes/home/terrainCellDescription.ts`.
 *
 * Pure presentation over props (the editor-kit discipline) — they hold no room authority; the host
 * (`CombatApp`) wires `encounter`/`roster`/`compendium` and owns the armed `ActionDraft` so the
 * canvas can consume the next token-click as the target.
 *
 * This file is the module's public surface. The implementations live in `combatWindows/`, one module
 * per window body plus the shared action/chooser/field kits they compose from.
 */
export { InspectorBody } from "./combatWindows/InspectorBody";
export { EditInspectorBody } from "./combatWindows/EditInspectorBody";
export { RoomInspectorBody } from "./combatWindows/RoomInspectorBody";
export { UnitsBody } from "./combatWindows/UnitsBody";
export { DeployPickerBody, type PickerKind } from "./combatWindows/DeployPickerBody";
export { MapSetupBody } from "./combatWindows/MapSetupBody";
export { TerrainLegendBody } from "./combatWindows/TerrainLegendBody";
export { TileInfoBody } from "./combatWindows/TileInfoBody";
export { resolveActionRiderChoices } from "./combatWindows/unitActions";
export {
  classifyBarrageSlot,
  classifySkirmishCard,
  classifySkirmishChooser,
  type SkirmishChooserState,
} from "./combatWindows/chooserClassify";
