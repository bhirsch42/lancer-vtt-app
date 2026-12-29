/**
 * The encounter room's **ephemeral broadcast frames** — map pings, live cursors, live move-path
 * previews, the table-wide move-paused notice, and the on-disconnect cursor/preview clears.
 *
 * Every function here is **pure over an explicit context**: it builds a wire frame and hands it to
 * the transport it was given, touching no state. None of these frames is a command — no reducer,
 * no forward log, no undo, no flush, no `undo_state` fan-out, no persistence. `EncounterRoom`
 * remains the single wire-facing object and keeps every `this` field; its methods are thin
 * call-throughs that pass {@link EphemeralBroadcastContext}.
 *
 * ## The context-passing shape (`decisions/0159`)
 *
 * This module is the **first** extraction of the `encounter-room-class-decomposition` plan and it
 * establishes the shape the later pipeline extractions copy. The rules:
 *
 * - **One context type per concern, holding exactly the seams that concern needs** — not a
 *   god-context, and not the room itself. `EncounterRoom`'s transport helpers are `protected` on
 *   `CommandRoom`, so the room can never satisfy a public structural type; the room builds a small
 *   adapter object instead, once, and passes it down.
 * - **The context carries seams, never state.** Everything in it is either an injected `readonly`
 *   collaborator or a base-class transport helper. If an extraction would need genuinely *mutable*
 *   room state, that state is the wrong thing to pass — see `decisions/0159`'s revisit tripwire.
 * - **Context first, then the call's own arguments.** Keeps the extracted functions inside the
 *   repo's `max-params-3` lint rule (`CODE_STYLE.md`) without a payload bag.
 * - **The doc comments travel with the code they document.** The size bar for a module is ~250
 *   *code* lines with comments excluded, so a contract comment is never dropped to fit it.
 */
import { encode, type EncounterServerMessage, type WireCell, type WireMeasureEnd } from "@lancer-vtt/shared";

/**
 * The transport seams an ephemeral broadcast needs, and nothing else — the room supplies these
 * three by delegating to its own `CommandRoom` base.
 *
 * - `sendAll` — fan a raw frame to **every** connected socket.
 * - `sendAllExcept` — fan a raw frame to every socket **except** the sender's slot `by` (used by
 *   the streams whose sender already renders its own local copy).
 * - `logPrefix` — the room's log tag, so a dropped malformed frame is attributable to the encounter.
 */
export type EphemeralBroadcastContext = {
  sendAll(raw: string): void;
  sendAllExcept(by: string, raw: string): void;
  logPrefix(): string;
}

/**
 * A defensive ceiling on a broadcast move-path preview's cell count. A legitimate path is a
 * footprint swept along a route bounded by Speed (tens of cells at most); this cap only exists so a
 * malformed/hostile client can't make the server fan a giant array out to every screen.
 */
const MAX_MOVE_PREVIEW_CELLS = 400;

/**
 * Re-broadcast a map ping to every connected socket (the attention pulse). Purely
 * ephemeral — no apply, no flush, no undo-state fan-out (it touches no state): just
 * the `encounter_ping_event` to everyone, attributed to the bound slot `by`. A
 * non-finite coordinate (malformed client) is dropped rather than propagated.
 */
export function broadcastPing(ctx: EphemeralBroadcastContext, at: { x: number; y: number }, by: string): void {
  if (!Number.isFinite(at?.x) || !Number.isFinite(at?.y)) {
    console.warn(`${ctx.logPrefix()}: dropped ping from ${by} (non-finite coords)`);
    return;
  }
  const raw = encode({
    type: "encounter_ping_event",
    at: { x: at.x, y: at.y },
    by,
  } satisfies Extract<EncounterServerMessage, { type: "encounter_ping_event" }>);
  ctx.sendAll(raw);
}

/**
 * Re-broadcast a live cursor update to every **other** connected socket (the presence-cursor
 * stream). Purely ephemeral — no apply, no flush, no undo-state fan-out: just an
 * `encounter_cursor_event` to everyone but the sender (which already sees its own pointer),
 * attributed to the bound slot `by`. `at === null` clears the sender's cursor (left the board);
 * a non-finite coordinate (malformed client) is dropped rather than propagated.
 */
export function broadcastCursor(
  ctx: EphemeralBroadcastContext,
  at: { x: number; y: number } | null,
  by: string,
): void {
  if (at !== null && (!Number.isFinite(at.x) || !Number.isFinite(at.y))) {
    console.warn(`${ctx.logPrefix()}: dropped cursor from ${by} (non-finite coords)`);
    return;
  }
  const raw = encode({
    type: "encounter_cursor_event",
    at: at === null ? null : { x: at.x, y: at.y },
    by,
  } satisfies Extract<EncounterServerMessage, { type: "encounter_cursor_event" }>);
  ctx.sendAllExcept(by, raw);
}

/**
 * Re-broadcast a live move-path preview to every **other** connected socket (the ghost-trail
 * stream for an in-progress token drag). Purely ephemeral — no apply, no flush, no undo-state
 * fan-out: just an `encounter_move_preview_event` to everyone but the sender (which sees its own
 * local trail), attributed to the bound slot `by`. `preview === null` clears the sender's trail
 * (drag ended). A malformed payload is sanitized — non-string cells dropped and the list capped —
 * rather than propagated, so a hostile client can't flood every screen.
 */
export function broadcastMovePreview(
  ctx: EphemeralBroadcastContext,
  preview: { cells: string[] } | null,
  by: string,
): void {
  const clean =
    preview === null
      ? null
      : { cells: preview.cells.filter((c) => typeof c === "string").slice(0, MAX_MOVE_PREVIEW_CELLS) };
  const raw = encode({
    type: "encounter_move_preview_event",
    preview: clean,
    by,
  } satisfies Extract<EncounterServerMessage, { type: "encounter_move_preview_event" }>);
  ctx.sendAllExcept(by, raw);
}

/** A defensive ceiling on a measure end's unit id, so a hostile client can't fan a huge string out. */
const MAX_MEASURE_UNIT_ID = 128;

/** A square/hex cell of finite integers, or `null`. */
function cleanCell(cell: unknown): WireCell | null {
  if (typeof cell !== "object" || cell === null) return null;
  const c = cell as Record<string, unknown>;
  const int = (v: unknown): v is number => Number.isInteger(v);
  if (c.grid === "square" && int(c.x) && int(c.y)) return { grid: "square", x: c.x, y: c.y };
  if (c.grid === "hex" && int(c.q) && int(c.r) && int(c.s)) return { grid: "hex", q: c.q, r: c.r, s: c.s };
  return null;
}

/** A well-formed measure end, or `null`: a short unit id (with its pointed cell `at`, if well-formed), or a cell. */
function cleanMeasureEnd(end: unknown): WireMeasureEnd | null {
  if (typeof end !== "object" || end === null) return null;
  if ("unit" in end) {
    if (typeof end.unit !== "string" || end.unit.length > MAX_MEASURE_UNIT_ID) return null;
    const at = "at" in end ? cleanCell(end.at) : null;
    return at ? { unit: end.unit, at } : { unit: end.unit };
  }
  const cell = "cell" in end ? cleanCell(end.cell) : null;
  return cell ? { cell } : null;
}

/**
 * Re-broadcast a live Measure ruler to every **other** connected socket (`measurement-tool` Phase
 * 4), attributed to the bound slot `by`. Purely ephemeral, like the move preview. `measure === null`
 * clears the sender's ruler. A malformed end is dropped rather than propagated.
 */
export function broadcastMeasure(
  ctx: EphemeralBroadcastContext,
  measure: { from: WireMeasureEnd; to: WireMeasureEnd } | null,
  by: string,
): void {
  let clean: { from: WireMeasureEnd; to: WireMeasureEnd } | null = null;
  if (measure !== null) {
    const from = cleanMeasureEnd(measure?.from);
    const to = cleanMeasureEnd(measure?.to);
    if (!from || !to) {
      console.warn(`${ctx.logPrefix()}: dropped measure from ${by} (malformed end)`);
      return;
    }
    clean = { from, to };
  }
  const raw = encode({
    type: "encounter_measure_event",
    measure: clean,
    by,
  } satisfies Extract<EncounterServerMessage, { type: "encounter_measure_event" }>);
  ctx.sendAllExcept(by, raw);
}

/**
 * Broadcast the table-wide "a move is paused" notice to **every** connected socket
 * — unlike the cursor/preview streams above, there is no
 * sender to exclude (this is server-originated, off the checkpoint gather's own halt/clear, not a
 * client gesture). Ephemeral, mirroring the ping/cursor/preview streams: no apply, no flush, no
 * undo-state fan-out. `combatantId: null` clears it.
 */
export function broadcastMovePaused(ctx: EphemeralBroadcastContext, combatantId: string | null): void {
  const raw = encode({
    type: "encounter_move_paused_event",
    combatantId,
  } satisfies Extract<EncounterServerMessage, { type: "encounter_move_paused_event" }>);
  ctx.sendAll(raw);
}

/**
 * Clear a departed participant's live cursor, any in-progress move-path preview and any Measure
 * ruler everywhere (a frozen ghost cursor / trail / ruler would otherwise linger): a `null` of each
 * for `id`, to every remaining socket. Ephemeral — no state touched, mirroring the streams themselves.
 *
 * The caller owns the **"is this slot fully gone?"** guard — that reads the room's own socket map,
 * which is state, not a seam. See {@link import("./encounterRoomCore").EncounterRoom.leave}.
 */
export function broadcastPresenceClear(ctx: EphemeralBroadcastContext, id: string): void {
  const cursorClear = encode({
    type: "encounter_cursor_event",
    at: null,
    by: id,
  } satisfies Extract<EncounterServerMessage, { type: "encounter_cursor_event" }>);
  const previewClear = encode({
    type: "encounter_move_preview_event",
    preview: null,
    by: id,
  } satisfies Extract<EncounterServerMessage, { type: "encounter_move_preview_event" }>);
  const measureClear = encode({
    type: "encounter_measure_event",
    measure: null,
    by: id,
  } satisfies Extract<EncounterServerMessage, { type: "encounter_measure_event" }>);
  ctx.sendAll(cursorClear);
  ctx.sendAll(previewClear);
  ctx.sendAll(measureClear);
}
