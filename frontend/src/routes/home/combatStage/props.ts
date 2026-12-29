/**
 * `<CombatStage>`'s prop contract — the whole surface the host (`CombatApp`) drives the tabletop
 * through, lifted verbatim out of the component's inline parameter type. Every member, doc comment
 * and optionality is unchanged; the component now annotates its one destructured parameter with
 * {@link CombatStageProps} instead of restating the object type inline.
 */
import type { Container, Ticker } from "pixi.js";
import type { Annotation, AnnotationColor, AnnotationId, AreaEffect, AreaEffectId, Cell, Combatant, CombatantId, DamageType, EdgeMap, EncounterCommand, EncounterGround, MovePathPreview, OptInActionRiderPrompt, Room, RoomId, SquareCell, TerrainMap, TileTypeId } from "@lancer-vtt/domain";
import type { EncounterDispatchResult } from "../../../lib/encounter/remoteEncounterController";
import type { EscLayers } from "../../../lib/encounter/escLayers";
import type { FloatItem, ProjectileItem, ImpactItem } from "../../../lib/encounter/usePresentationDirector";
import type { CellSightline } from "../../../lib/encounter/combatInspector";
import type { ThreatRingsView } from "../../../lib/encounter/hoverIntel";
import type { CombatBrush, CoverGrade, WallHeight } from "../combatAuthoring";
import type { ReactNode, RefObject } from "react";
import type { MeasureRenderSpec, SitrepZoneRender, TargetBadgeSpec, TargetingKind } from "../pixiCombatBoard";
import type { MeasureDebug, MeasurePointer } from "../combatApp/useMeasureTool";
import type { ObjectAuthoringPlan } from "../objectAuthoring";
import type { MoveForecast } from "@lancer-vtt/rules";
import type { CombatTool, DrawTool } from "./types";
import type { TokenImageCtx } from "../../../lib/tokenArt";
import type { TokenChrome } from "../../../lib/encounter/tokenChrome";

/**
 * A drag's rings at one drop cell. `settled: false` marks plain geometric rings, drawn because the
 * unit's cover-aware pass is too slow for every cell (`range-preview-cover` F4).
 */
export type DragRings = ThreatRingsView & { settled: boolean };

/** A Trampler's drag trail after one pointer cell: the anchor path, the footprint cells it sweeps, and whether it reached the pointer's cell (`false` keeps the old trail). */
export type TrampleTrail = { trail: Cell[]; cells: Set<string>; reached: boolean };

export type CombatStageProps = {
  cols: number;
  rows: number;
  /** The encounter's combatants (placed ones draw as tokens; unplaced are skipped). */
  combatants: Combatant[];
  /** What each token's image resolves against (`buildTokenImageCtx`): roster, NPC roles, and this
   *  viewer's disclosure. */
  tokenImageCtx: TokenImageCtx;
  /** Each token's turn state + vitals, projected for this viewer (`tokenChromeFor`). The board draws
   *  the activation mark and vitals from this and never reads them off `combatants`. */
  tokenChrome: Record<CombatantId, TokenChrome>;
  /** The whole-cell terrain layer (drawn as tile fills, read from encounter state). */
  terrain: TerrainMap;
  /** The per-edge wall layer (drawn as boundary segments, read from encounter state). */
  edges: EdgeMap;
  /** The map ground the terrain art paints under every untiled cell (`encounterGround`). */
  ground: EncounterGround;
  /**
   * The authored rooms layer — read for both the drag-a-box room tool's
   * start-cell union decision + the next `ROOM N` name AND the persisted render: each
   * room's glowing floor + name + `N□ · V m³` label, drawn UNDER terrain/walls/tokens by
   * `pixiCombatBoard.ts`'s `buildRoomContainer`. Purely visual — no LoS/movement/cover meaning.
   */
  rooms: Record<RoomId, Room>;
  /**
   * The encounter's authored **sitrep zones**, already paired with their live clearance.
   * Render-only, same posture as `rooms`: `lvtt encounter sitrep` remains the authoring surface,
   * there is no zone gesture on this stage.
   *
   * **Resolved by `CombatApp.tsx`, not here**, because clearance is a whole-state read (terrain +
   * edges + combatants) and this component only receives slices. **Visibility is NOT re-derived on
   * either side** — and note what the server's redaction actually is: `projectSitrepFor` strips the
   * `hidden` FLAG off every zone for a non-GM viewer and **leaves the zone** (`id`/`kind`/`rects`
   * all survive, which is exactly Recon's read — players see every CZ and don't know which is the
   * True one). So every viewer gets the same zones and the same clearance; the `hidden` flag only
   * *decorates* (dashed border + "GM ONLY"), reaching the GM alone because it's the one thing
   * redacted.
   */
  sitrepZones: SitrepZoneRender[];
  /**
   * Live standing **area effects** on the map — the smoke Blast a Smoke Grenade actually creates.
   * Read straight off encounter state (projection is free —
   * the slice is public, `ProjectedEncounterState = Omit<EncounterState,"combatants"> & {…}`) and
   * drawn by `pixiCombatBoard.ts`'s `setAreaEffects` as a smoke-specific treatment — deliberately NOT
   * the terrain soft-cover border and NOT an object token. Cover itself is a live positional query
   * (D4) computed server-side; this prop is render-only, same posture as `rooms`.
   */
  areaEffects: Record<AreaEffectId, AreaEffect>;
  /**
   * The persisted **draw annotations** layer — every table-shared polyline/freehand stroke, read
   * straight from encounter state and drawn ABOVE the token layer (below only transient
   * VFX/pings/cursors) so a mark reads over the unit it circles. Purely visual — never
   * LoS/movement/cover.
   */
  annotations: Record<AnnotationId, Annotation>;
  /**
   * The armed **draw** brush — `null` when
   * Draw isn't armed. Deliberately independent of {@link CombatTool}/{@link CombatBrush}: Draw is
   * mode-independent and everyone-reachable (GM + players, EDIT + PLAY), so it is never GM/EDIT-
   * gated the way the terrain rail's `brush`/`tool` are. Mutual exclusion with the rail (arming one
   * disarms the other) is the HOST's job (`CombatApp`'s `pickBrush`/`pickTool`/`pickDrawTool`), not
   * this component's — the stage just renders whichever is armed and routes pointer events to it.
   */
  drawTool: DrawTool;
  /** COMBAT.app's Esc registry: the stage's in-progress gestures (layer 2) and the selected annotation (layer 6) register here. */
  esc: EscLayers;
  /** The color a fresh annotation is drawn in (`ANNOTATION_COLORS`) — the tool rail strip's swatch pick. */
  drawColor: AnnotationColor;
  /** Whether the faint full grid shows over the terrain (the PLAY view toggle; always false in EDIT). */
  fullGrid: boolean;
  /** Whether the terrain mechanics overlay shows (the rail's VIEW toggle O, both modes). */
  terrainMechanics: boolean;
  /** The active tile brush (solid/cover/difficult/dangerous/erase), or `null` when no tile brush is armed. */
  brush: CombatBrush | null;
  /** The pointer tool: `pan` arms left-drag panning; `wall` arms the rubber-band edge-wall tool; `select` (default) moves/selects tokens. */
  tool: CombatTool;
  /** The cover brush's degree (soft/hard) — threaded into the tile commit so soft cover is authorable. */
  coverGrade: CoverGrade;
  /** The dangerous brush's hazard damage type (default kinetic) — threaded into the tile commit (`dangerous-terrain`). */
  hazard: DamageType;
  /** The tile brush's picked catalogue tile (`terrain-tile-types` Phase 4) — threaded into the tile commit like `hazard`. */
  tile: TileTypeId;
  /**
   * The armed **wall height** — `"full"` (blocks
   * movement + sight + flight, the default) or `"low"` (blocks ground movement only, flyable,
   * sight passes) — threaded into the wall run commit exactly like `coverGrade`.
   */
  wallHeight: WallHeight;
  /**
   * The **low wall's** cover grade — `"soft"` (default) or
   * `"hard"`, threaded into the wall run commit exactly like `wallHeight`. A SEPARATE value from the
   * Cover cell brush's `coverGrade` above (different default, different brush) — see
   * `combatAuthoring.ts`'s `edgeFlagsFor` doc comment for why they can't share state. Only meaningful
   * while `wallHeight` is `"low"`; ignored by a full-height run.
   */
  wallCoverGrade: CoverGrade;
  /**
   * The sticky **erase direction**: when true a paint gesture (tile box / freehand /
   * wall / room) CLEARS instead of fills — OR-ed with a momentary Alt-held at press. Bound to `X`
   * in the host; the host already forces it false when authoring is disabled.
   */
  eraseMode: boolean;
  /**
   * **Auto-wall mode**: when true, a room gesture (create / extend / erase)
   * also walls the affected rooms' new perimeters and clears their interior edges in the SAME batch
   * (one undo). When false the room gesture commits exactly today's room-only batch. A per-GM client
   * authoring preference threaded down from the TERRAIN toolbar — never synced encounter state.
   */
  autoWall: boolean;
  /**
   * The OBJECTS tool's currently-configured pick (preset/SIZE/armor/orientation), or `null` when
   * nothing's picked yet. Read only while `tool === "object"`:
   * a board click builds + dispatches the whole placement `batch` via {@link objectPlacementCommand}
   * (the SAME `add_combatant`+`place_token` path the CLI/engine use) — a `null` plan makes the click
   * a no-op rather than guessing a default.
   */
  objectPlan: ObjectAuthoringPlan | null;
  /** The single-selected token, or null. */
  selectedId: string | null;
  /**
   * The cell keys (`"x,y"`) the selected unit's **footprint** can come to cover within its
   * Speed — the movement-range overlay, computed from the *same* rule `move_token` enforces
   * (`@lancer-vtt/domain`'s `reachableCells`, the footprint union over the reachable anchors,
   * so a Size > 1 unit's wash aligns with its body). `null` when nothing should be shown (no
   * selection, the unit is unplaced, or not in PLAY mode).
   */
  reachable: Set<string> | null;
  /**
   * The Sensors (TECH-RANGE) reach wash: every cell key (`"x,y"`)
   * within the armed attacker's frozen `base.sensors`, range-only (no LoS filter — mirrors the
   * range-only `checkTechRange` wall). `null` when nothing is armed with a Sensors-scoped aim (the
   * shipped `search` aim mode today; the tech aim modes join without reshaping this prop).
   */
  sensorRange: Set<string> | null;
  /** The boost ring (v20): cells the selected unit reaches only with a Boost, beyond `reachable`. Optional. */
  boostRange?: Set<string> | null;
  /**
   * Hover intel's weapon rings (`projects/hover-intel.md`): one dashed red edge per cell set, over one
   * cover hatch (`range-preview-cover`). Optional.
   */
  threatRings?: ThreatRingsView | null;
  /**
   * A drag's weapon rings (`projects/intel-follows-selection.md`): `combatantId`'s rings measured
   * from anchor `at`, or `null` when hover intel is off. Called per drag cell change, like
   * {@link pathPreview}; while a PLAY drag is open its result replaces {@link threatRings}. An
   * unsettled result is a slow unit's plain rings: the stage asks again with `rest` once the pointer
   * rests ({@link DragRings}).
   */
  threatRingsAt?: (combatantId: string, at: SquareCell, rest?: boolean) => DragRings | null;
  /**
   * The live move-path preview: the cell keys (`"x,y"`) a drag of `combatantId` to anchor `dest`
   * would sweep its footprint through, from the *same* `move_token` rule the server enforces
   * (`@lancer-vtt/domain`'s `movePathPreview`), with the part only a folded Boost pays for in
   * `boostCells`. `null` for an illegal drop, even after a Boost (nothing commits), or outside PLAY mode. Called per drag-cell-change while a token is dragged; the result
   * is highlighted beneath the token layer so the user sees the route a drop would travel.
   */
  pathPreview: (combatantId: string, dest: SquareCell) => MovePathPreview | null;
  /**
   * A Trampler's drag trail (`landing-zone-full-automation` Q3): given the trail so far and the
   * anchor the pointer just entered, the trail it becomes (entered cells join it, a cell back on it
   * cuts it there, a gap fills with the no-crossing route) and the cells it sweeps. `null` for any
   * other mover, whose drag keeps {@link pathPreview}'s engine route. The drop sends the trail as
   * the move's `path`.
   */
  trampleTrail?: (combatantId: string, trail: readonly Cell[], dest: SquareCell) => TrampleTrail | null;
  /**
   * May the viewer PLAN this unit's move but not commit it (`useTargetingWashes`' `moveStateFor(id)
   * .planning`, `projects/off-turn-planning.md` 2.3)? A PLAY press on such a unit opens a planning
   * drag: ghost, path dots and forecast only. Its release dispatches nothing, and it never streams
   * a move preview. {@link canPlayMove} still decides whether a drag may commit.
   */
  isPlanningMove: (combatantId: string) => boolean;
  /**
   * What committing a drag of `combatantId` to `dest` would cause (`forecastMove` over the same
   * state {@link pathPreview} reads), or `null` for an illegal drop / outside PLAY. Called per drag
   * cell change, like `pathPreview`; its moves left and entries render in the ghost's callout.
   */
  moveForecast: (combatantId: string, dest: SquareCell, path?: readonly Cell[]) => MoveForecast | null;
  /**
   * The Boost opt-in riders a PLAY drop of `combatantId` to `dest` asks about (`boostDropRiders`):
   * non-null only when the drop folds a Boost whose riders are non-empty. Read per drag cell change
   * for the drag hint, and on the drop, where non-null holds the ghost and opens the Boost card
   * instead of sending. Optional: absent, every drop sends at once.
   */
  boostDropRiders?: (combatantId: string, dest: SquareCell, path?: readonly Cell[]) => OptInActionRiderPrompt[] | null;
  /** The unit whose turn it is, by display name, or `null` between turns: the planning callout's heading. */
  activeUnitName: string | null;
  /**
   * Register / clear a token's Pixi `Container` by combatant id, so the central
   * `PresentationDirector` can slide it for a `MoveBeat` (the move animation is no longer inferred
   * per-token —). Wired straight into {@link mountCombatBoard} (`pixiCombatBoard.ts`'s
   * `setTokens` calls these on every token rebuild —).
   */
  registerNode: (id: string, node: Container) => void;
  unregisterNode: (id: string) => void;
  /**
   * Read a token's live Pixi `Container` by id — the container the Director tweens / a live drag
   * moves imperatively, so it carries the LIVE position the lagging `pos` prop doesn't. Wired from
   * `usePresentationDirector`.
   */
  getNode: (id: string) => Container | undefined;
  /**
   * Populate the animator's live ticker handle once `mountCombatBoard`'s async `Application`
   * resolves — called with `handle.app.ticker` in the SAME `.then(handle)` that sets
   * `boardHandleRef`, and with `null` on this effect's cleanup. Wired from
   * `usePresentationDirector`.
   */
  setTicker: (ticker: Ticker | null) => void;
  /**
   * Commit a locally-accepted move to presentation immediately (own-drag dedup #5):
   * the drag already showed the travel, so jumping presentation to the dropped cell makes the server
   * echo diff to a no-op — no re-walk. Called by the token's `onMoveTo` only when the dispatch accepts.
   */
  onLocalMove: (id: string, to: SquareCell) => void;
  /**
   * Register interest in combatant `id`'s next terminal move resolution (`ghost-drag-movement` Phase
   * 1, D2 Option B) — the PLAY drag-ghost's teardown seam. Wired from `usePresentationDirector`
   * (`presentationDirector.ts`'s `watchSettle` doc has the full terminal-shape enumeration).
   */
  watchSettle: (id: string, onSettle: () => void) => () => void;
  /**
   * Mark combatant `id`'s PLAY move outstanding — `finishTokenDrag`
   * calls `noteMoveHeld(id, true)` the instant an accepted PLAY drop's `move_token` becomes
   * outstanding (BEFORE its own authoritative echo can possibly have arrived), covering the WHOLE
   * in-flight window, not only a genuine checkpoint hold — this is what stops an unrelated
   * reconcile's `sweepImmediateSettles` from tearing the ghost down a beat early (see
   * `presentationDirector.ts`'s `noteMoveHeld` doc). Released (`false`) once this drag's own
   * `watchSettle` callback fires, or (the strand guard) on the next move-rejection signal
   * ({@link moveRejectionSeq}) if this move's own echo never arrives at all (a server-side reject).
   * Wired from `usePresentationDirector`.
   */
  noteMoveHeld: (id: string, held: boolean) => void;
  /**
   * A monotonic counter that bumps on every `encounter_command_rejected` this client receives — the
   * strand-guard signal for {@link noteMoveHeld}. NOT precise to a single combatant (the wire
   * message carries no combatant id, so ANY rejection — a move OR something else this client
   * dispatched — releases every drag this client currently believes is outstanding): a
   * false-positive early release is a cosmetic early ghost-clear (dragger-only), a missed release
   * is a permanently stranded ghost, so this deliberately favors over-releasing. In practice a
   * client has at most one outstanding PLAY drag most of the time, so the imprecision is rarely
   * exercised.
   */
  moveRejectionSeq: number;
  /**
   * A monotonic counter that bumps every time THIS client issues an undo or redo (`ghost-drag-movement`
   * follow-up — the lingering-ghost fix). A second strand-guard for {@link noteMoveHeld}, peer to
   * {@link moveRejectionSeq}: an undo/redo rewinds the encounter, so any PLAY move this client is still
   * holding a ghost for is void — its awaited authoritative echo will never arrive as the expected
   * displacement. Crucially, an undo that reverts the mover to its ORIGIN produces NO positional diff
   * (presentation never optimistically moved in PLAY), so `ingest` sees it as identical to the ordinary
   * in-flight gap / a genuine checkpoint hold and `noteMoveHeld` keeps the ghost held forever — the
   * Director cannot tell "reverted" from "still coming" by state alone. This gesture-level signal is the
   * missing causal fact. Like {@link moveRejectionSeq} it's NOT combatant-precise (favors over-releasing:
   * a false early clear is cosmetic, a strand is permanent) and a no-op mid-walk (the beat is pending).
   */
  undoRedoSeq: number;
  /**
   * The live floating-combat-text items: the
   * Director's event path spawns one per outcome beat (`-N` / heal / `MISS` / a status name), already
   * positioned in board world-px above the target token. Each item is handed off, one at a time in
   * recorded order (the serial beat queue paces them), to `pixiCombatBoard.ts`'s `spawnFloat` (a
   * Pixi-pooled, ticker-driven, self-removing VFX —'s re-home
   * of the deleted `<DamageFloat>` React component) via the effect below, then immediately dropped
   * from this array via `onFloatDone` — nothing here re-reads an item once handed off. Wired from
   * `usePresentationDirector`.
   */
  floats: FloatItem[];
  /** Called once a float item has been handed to `pixiCombatBoard.ts`'s `spawnFloat`, so the host drops it. */
  onFloatDone: (key: number) => void;
  /**
   * The live projectile-trail items: the Director's event path spawns
   * one per `to_hit` step, already positioned in board world-px between the attacker's and target's
   * tokens. Handed to `pixiCombatBoard.ts`'s `spawnProjectile`, the same hand-off-then-drop pattern
   * as `floats`. Wired from `usePresentationDirector`.
   */
  projectiles: ProjectileItem[];
  /** Called once a projectile item has been handed to `pixiCombatBoard.ts`'s `spawnProjectile`, so the host drops it. */
  onProjectileDone: (key: number) => void;
  /**
   * The live impact-burst items: the Director's event path spawns one
   * per HIT `to_hit` step (the burst where the projectile lands, before the outcome floats), already
   * positioned in board world-px at the target's cell centre. Handed to `pixiCombatBoard.ts`'s
   * `spawnImpact`, the same hand-off-then-drop pattern as `projectiles`/`floats`. Wired from
   * `usePresentationDirector`.
   */
  impacts: ImpactItem[];
  /** The tokens the chain link now playing rings (`usePresentationDirector`'s `focus`, `chained-resolution-sequence` 2.2). */
  chainFocus: readonly string[];
  /** Called once an impact item has been handed to `pixiCombatBoard.ts`'s `spawnImpact`, so the host drops it. */
  onImpactDone: (key: number) => void;
  /**
   * Whether the Director is mid-animation (a beat playing or queued). While true, the map shows a
   * transient "skip animations" control; clicking it calls
   * {@link onSkipAnimations} (the Director's `skip` → `snap` to current).
   */
  isAnimating: boolean;
  /** Skip the queued combat animations and jump the map to current (the Director's one `snap` primitive). */
  onSkipAnimations: () => void;
  /**
   * The attack-range **reach wash**: the cell keys (`"x,y"`) the armed Skirmish weapon can target —
   * the Chebyshev disk around the attacker's footprint (`attackReachCells`). `null` when no attack is
   * armed / the weapon has no frozen range / not in PLAY. **A real boundary**: it mirrors the
   * server's `checkAttackRange` gate, like {@link reachable} mirrors `move_token` — out-of-range
   * tokens are un-targetable (see {@link outOfRangeTargetIds}). The on-canvas dot painting itself
   * reads from {@link cellSightlines} (LoS-filtered), not this raw
   * set directly — this set stays the range-gating source of truth for click legality.
   */
  attackRange: Set<string> | null;
  /**
   * The ids of placed combatants the armed Skirmish weapon can NOT reach (`combatantInReach` false
   * against {@link attackRange}). Their tokens render **dimmed + un-targetable** while the attack is
   * armed (the wash made literal), and the parent's `onSelect` refuses to fire at them. `null` when no
   * attack is armed or the weapon has no usable range (then nothing is gated — the reach is unknown,
   * not zero, matching the server's carve-out).
   */
  outOfRangeTargetIds: Set<string> | null;
  /**
   * The hovered **affected template** for an armed attack: given the cell under the cursor, the cells a
   * committed shot would hit — the target plus its Blast/Line/Cone area (`attackAffectedCells`). `null`
   * when no attack is armed. Called per hovered-cell-change while an attack is armed (the attack twin of
   * {@link pathPreview}'s drag-driven trail, but driven by free hover); the result is emphasized in
   * brighter red over the reach wash.
   */
  attackAffected: (hovered: SquareCell) => Set<string> | null;
  /**
   * The hovered AoE template's **LoS-excluded** cells — the
   * footprint cells of any combatant {@link attackAffected} catches geometrically but the measuring
   * center can't SEE. RAW never shrinks the painted template, only who it resolves against, so this
   * is drawn as a SEPARATE muted marker over the affected wash, not a smaller version of it. `null`
   * (no markers) when nothing is armed, the weapon isn't an area template, or nothing is excluded.
   */
  attackLosExcluded: (hovered: SquareCell) => Set<string> | null;
  /**
   * Whether the armed attack's weapon projects an **area template** (Blast/Line/Cone/Burst). When
   * true, a click on a *bare board cell* commits the attack at that cell ({@link onCommitCell}) — the
   * AoE origin — instead of clearing the selection; a click on a unit token still fires at that unit
   * (the resolver fans the template around it). `false` for single-target weapons (click a unit to
   * fire; an empty-cell click just deselects, as before).
   */
  attackArea: boolean;
  /**
   * Whether a cell-pick deploy/throw is armed (`activate_cell` — Smoke/HEX Charges). While true, a
   * **token press** must NOT claim the click for select/drag the way it normally does — a cell-pick
   * throw's site can legally be an occupied cell (RAW puts no restriction on a Blast center; a smoke
   * grenade can land on an ally, or the thrower's own cell), so `onMouseDown`'s token-hit branch
   * stands down (no `onSelect`, no `tokenPressRef`, no drag arm) when the clicked cell is inside
   * {@link attackRange} (or {@link attackRange} is `null`, meaning the action is ungated), letting
   * the trailing click fall through to the SAME `attackArea` bare-cell commit an empty cell already
   * reaches. An out-of-range occupied cell is refused (falls through to plain select —
   * `onCommitCell`'s own range guard would no-op it anyway, but selecting instead of silently
   * eating the click matches the reach-wash dimming convention: an illegal target still selects).
   * `false` for every other mode (an area Skirmish/Barrage weapon still fires directly AT a clicked
   * token, a distinct gesture from clicking its cell — see {@link aimResolvesToFire} in
   * `combatInspector.ts`).
   */
  cellPickArmed: boolean;
  /**
   * The armed unit's **per-cell targeting advisory** (`los-per-cell-visualization`): one
   * {@link CellSightline} per cell in the reach wash — targetable (LoS-clear) + cover degree,
   * computed straight from the attacker's footprint to that cell via `armedCellSightlines`
   * (`combatInspector.ts`), not per occupying combatant. `pixiCombatBoard.ts`'s `setTargeting` reads
   * this instead of the raw {@link attackRange} set: a cell only gets a dot when its `visible` is true,
   * and a targetable cell under cover gets an additional ring. `null`/`[]` when no Skirmish/Barrage
   * is armed.
   */
  cellSightlines: CellSightline[] | null;
  /**
   * The **already-picked cells of a live directed multi-pick placement** — `activate_sites`'
   * accumulated `picks` plus the section footprint `size`, or `null` whenever no such gesture is
   * armed. The board paints one
   * translucent section silhouette per cell, so a section appears **as its cell is committed**
   * instead of both appearing at once when the final pick fires the single `request_activate`.
   *
   * **This is a render affordance, not state.** The picks never leave the client until the gesture
   * completes, the deploy stays ONE atomic resolution, and ONE undo still removes both sections.
   * That atomicity costs a *visible* gap — the player gets no mark at the cell they just clicked —
   * and this closes exactly that gap without moving any authority.
   *
   * **Never broadcast.** It is derived from client-local aim state, so no other client (GM included)
   * can see it — a peer only ever learns about the sections when the real spawn broadcasts.
   *
   * Passing `null` tears the whole layer down, which is what makes every exit path safe: the parent
   * derives this straight off `aim`, so commit, cancel, Esc, back-a-pick, a turn change and unmount
   * all collapse to "`aim` is no longer an `activate_sites` draft" ⇒ `null` ⇒ cleared. There is no
   * separate teardown call for a future exit path to forget.
   */
  pendingDeploy: { cells: string[]; size: number } | null;
  /**
   * Whether an attack is armed and the board is the **target picker** — true while a Skirmish or
   * Barrage aim is live (in PLAY). Purely a cursor affordance: the surface wears a crosshair so it
   * reads as "click a target here", matching the per-tool authoring crosshair. The pan cursor still
   * wins when a left-drag actually pans.
   */
  targetPicking: boolean;
  /** Commit the armed attack at a bare cell (the AoE origin). Only reached when {@link attackArea}. */
  onCommitCell: (cell: SquareCell) => void;
  /**
   * Whether a pending spatial `needs_decision` prompt is awaiting THIS client's answer — the
   * board's **click-a-cell** mode. Takes precedence over every other click gesture
   * (brush/tool/Draw/attackArea/select): the stage's own click handler checks this first and, when
   * true, a click anywhere on bare board commits the answer via {@link onCommitDirection} instead
   * of running any other gesture. No candidate-cell wash — any cell is a valid click (the engine
   * clamps travel distance itself); the affordance is the shared crosshair cursor (folded into
   * {@link targetPicking}'s styling) plus the `PromptModal`'s own "click a cell" instruction.
   */
  directionPicking: boolean;
  /** Commit the pending direction prompt's answer at a clicked bare cell. Only reached when {@link directionPicking}. */
  onCommitDirection: (cell: SquareCell) => void;
  /** Select a token (or `null` to clear); a placement click also clears via the parent. */
  onSelect: (id: string | null) => void;
  /**
   * **Double-click** a token → open/focus its per-unit inspector.
   * Independent of {@link onSelect} (single-click = select/target): the two
   * gestures coexist; the double-click-while-aiming edge (the first click fires the armed action) is
   * accepted, not suppressed.
   */
  onInspect: (id: string) => void;
  /**
   * **Double-click** a rendered room's glowing floor → open/focus its per-room inspector — rename /
   * delete / per-rect ✕. Twin of {@link onInspect} for rooms; the floor layer only listens for this
   * gesture (single-click still bubbles to the stage so select/deselect + authoring are untouched).
   */
  onInspectRoom: (roomId: string) => void;
  /** Issue an encounter command through the live room (optimistic + LWW). `opts.choices` rides a PLAY move's `request_move` (the Boost card's answers). */
  dispatch: (command: EncounterCommand, opts?: { choices?: Record<string, string> }) => EncounterDispatchResult;
  /** The session's bound slot id, stamped onto `move_token` (the server re-authors it). */
  actorId: string;
  /**
   * Whether this client is the GM — the annotation select gesture's OWNERSHIP AFFORDANCE:
   * the tiny inspector's recolor/delete
   * controls render only for the annotation's own author OR the GM, mirroring the server gate
   * exactly (`canIssueEncounter`'s `authorSlotId === actorId`, GM bypasses). This is UI convenience
   * ONLY — the Delete/Backspace key and the gate itself never consult it; a bypassed attempt is
   * still denied server-side — never a UI-only guard.
   */
  isGm: boolean;
  /** Affordance mirror of the ownership gate: may this actor command this combatant? */
  canControl: (c: Combatant) => boolean;
  /**
   * Affordance mirror of the activation wall ({@link mayPlayMove}): may this unit make a real PLAY
   * `move_token` right now — i.e. is it the one mid-turn, **or** the one whose `request_move` the
   * room would auto-activate first? Used in PLAY mode to keep a non-active
   * token un-draggable (so it can't be dragged into a snapback); EDIT-mode `place_token` ignores
   * this (free authoring placement). A *placed* unit only; first-placement is gated by `placing`.
   *
   * The parent composes the untouched `mayPlayMove` against `previewIfControlled`
   * (`lib/encounter/activationPreview.ts`) rather than loosening it, so a `"ready"` unit the viewer
   * controls by **strict slot identity** is draggable before its turn has formally opened
   * (`projects/pre-activation-affordances.md` 2.4 / D4). Note this predicate is ANDed with
   * `canControl` at {@link canDrag}, and `canControl` is the GM-inclusive one — a GM inspecting a
   * ready unit it does not control still gets `false` here, which is correct: the room waves that
   * caller through without folding, so the `move_token` conversion would reducer-reject.
   */
  canPlayMove: (c: Combatant) => boolean;
  /** The combatant armed for first-placement (selected + unplaced + controllable), or null. */
  placing: Combatant | null;
  /**
   * The command a token drag / placement click issues: `move_token` (PLAY mode — budget-checked)
   * or `place_token` (EDIT mode — footprint-only authoring placement). The
   * parent picks it from the local edit/play view-mode; the stage just stamps it.
   */
  moveCommandType: "move_token" | "place_token";
  /**
   * Drop a **map ping** at a board world point (scale-1 px) — the long-press-on-empty-board
   * attention gesture (held still for {@link PING_HOLD_MS}). Optional: when absent the gesture
   * is inert (no charging, no fire). The host wires it to the encounter room's `sendPing`.
   */
  onPing?: (at: { x: number; y: number }) => void;
  /**
   * The most recent map ping the room broadcast (any participant's, including our own echo) —
   * `at` is the board world point to pulse at, `seq` a monotonic id so a *repeat* ping at the
   * same spot still re-animates. `null`/unchanged `seq` ⇒ nothing new to show.
   */
  ping?: { at: { x: number; y: number }; by: string; seq: number } | null;
  /**
   * A camera-focus request (`combat-chip-camera-focus`) — pans (never zooms) the view so this board
   * world point centers in the viewport, e.g. double-clicking a unit's chip in the off-canvas turn
   * panel. `seq` is a monotonic id so a REPEAT focus on the same point still re-centers (mirrors
   * `ping`'s seq-gate immediately above); `null`/unchanged `seq` ⇒ nothing new to pan to. The host
   * resolves WHICH unit/point (`CombatApp.tsx`'s `focusOnCombatant`) — this stage only ever centers a
   * point, no combatant lookup here.
   */
  focusPoint?: { x: number; y: number; seq: number } | null;
  /**
   * Stream this client's live cursor to the room as the pointer moves over the board (a board
   * world point, scale-1 px), or `null` when it leaves. Optional: when absent the cursor stream
   * is inert. The host wires it to the encounter room's `sendCursor` (throttling happens here).
   */
  onCursor?: (at: { x: number; y: number } | null) => void;
  /**
   * The board cell under this client's own cursor, reported at **cell-change granularity** — the
   * Map key's hovered-tile source (`terrain-legibility` Phase 2). `null` when the pointer is off the board or
   * outside its bounds. Optional: absent ⇒ nothing is reported and the path costs one ref compare.
   *
   * **Deliberately separate from the authoring `hoverCell` state this component already keeps.**
   * That one is gated on an armed tile brush and drives the EDIT authoring ghost — what a press
   * *would write*. This one is ungated and answers what is *already there*, in either mode, with no
   * brush and no attack armed. Folding the two would either drag the authoring ghost into PLAY or
   * leave the pane blank whenever the GM is not mid-authoring, and those are different questions
   * with different lifetimes.
   */
  onHoverCell?: (cell: SquareCell | null) => void;
  /**
   * The other participants' live cursors to render (board world points, tinted by slot id `by`,
   * LABELLED with the pre-resolved display name `label` the host already looked up via
   * `useSlotNames` —; this component/the board stay dumb and never
   * resolve a name themselves). Our own cursor is never included (the server excludes the sender).
   * `undefined`/empty ⇒ nothing drawn.
   */
  cursors?: { at: { x: number; y: number }; by: string; label: string }[];
  /**
   * Resolve a slot id to its display name (callsign / `"GM"`), pre-wired by the host via
   * `useSlotNames` — same convention as `cursors`' `label` above, this component never resolves a
   * name itself. `AnnotationInspector`'s read-only ownership line uses it instead of the raw
   * `annotation.authorSlotId` (, Job A — the same leak class as the
   * cursor chip, just a second render site).
   */
  slotNameOf: (slotId: string) => string;
  /**
   * Stream this client's in-progress move-path preview as a token is dragged — the cell keys (`"x,y"`)
   * the dragged footprint would sweep to its hovered drop (the same `movePathCells` trail rendered
   * locally), or `null` when the drag ends / the drop is illegal. Optional: absent ⇒ the stream is
   * inert. The host wires it to the encounter room's `sendMovePreview`. Already coalesced to
   * cell-change granularity by the drag handler — no extra throttle here.
   */
  onMovePreview?: (preview: { cells: string[] } | null) => void;
  /**
   * The other participants' in-progress move-path previews to render (cell keys `"x,y"`, tinted by
   * slot id `by` — matching that user's cursor colour). Our own is never included (the server excludes
   * the sender). `undefined`/empty ⇒ nothing drawn.
   */
  movePreviews?: { cells: string[]; by: string }[];
  /**
   * DOM overlays rendered inside the stage wrap above the canvas (the docked token command menu
   * and its targeting mode, `projects/token-command-menu.md` 2.1/2.5). They sit beside the Pixi
   * host rather than in it, so the board's native listeners never see their clicks or wheel.
   */
  overlay?: ReactNode;
  /** The token under the pointer changed (`null` when none, or the pointer left the board). Optional. */
  onTokenHover?: (id: string | null) => void;
  /**
   * The units an action can legally target, ringed on the board (the command menu's hover preview
   * and targeting mode, `projects/token-command-menu.md` 2.4/2.5). `null`/absent clears the rings.
   */
  targetRings?: TargetRingSpec | null;
  /**
   * The armed attack's mini forecast badges, one per legal target with a forecast
   * (`projects/target-mini-forecasts.md` 1.3; `useTargetMiniForecasts`). `null`/absent clears them.
   */
  targetBadges?: ReadonlyMap<string, TargetBadgeSpec> | null;
  /** The target whose full forecast card is open: its badge hides while the card shows. */
  expandedTargetId?: string | null;
  /**
   * Whether the rail's Measure tool is armed (`useMeasureTool`). While it is, a left press on a cell
   * or unit starts or ends a ruler, and never selects, drags, pings or double-click-inspects.
   */
  measureArmed?: boolean;
  /** The Measure tool's pointer feed: `move` on every pointer cell or unit change (hold-M reads it too), `press` and `release` while armed. */
  onMeasurePointer?: MeasurePointer;
  /** The Measure rulers to draw, this viewer's last; absent draws none. */
  measureRender?: readonly MeasureRenderSpec[];
  /** What `__combatBoardDebug.getMeasure()` reads. */
  measureDebugRef?: RefObject<MeasureDebug>;
  /**
   * Whether the rail's Inspect tool is armed (`useInspectTool`). The tool is read-only: a left press
   * or a tap only inspects the cell under it, and never selects, drags, pings or double-click-inspects.
   */
  inspectArmed?: boolean;
  /**
   * The Inspect readout to show: the inspected cell and its body (`InspectReadout.tsx`). The stage
   * places it beside the cell, never over it, and outlines the terrain mechanics pieces containing
   * the cell. `null`/absent shows nothing.
   */
  inspect?: { cell: SquareCell; body: ReactNode } | null;
};

/** {@link CombatStageProps.targetRings}: which units, in which wash colour, pulsing at which rate. */
export type TargetRingSpec = { ids: string[]; kind: TargetingKind; phase: "hover" | "armed" };

