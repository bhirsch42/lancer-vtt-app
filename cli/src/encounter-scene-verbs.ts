import { type Annotation, type AnnotationColor, type Cell, type RoomRect, encounterRooms, type EdgeMap, type EncounterState, type TerrainMap, ANNOTATION_COLORS, DEFAULT_ANNOTATION_COLOR, encounterAnnotations, gridExtent, worldFor } from "@lancer-vtt/domain";
import { WORLD_SCENES_PATH, HOST_KEY_HEADER, type SceneListResponse, type ScenePresetPayload } from "@lancer-vtt/shared";
import { optionValue, optionValues, type ParsedArgs } from "./args";
import { addAnnotation, removeAnnotation, removeRoom, resizeGrid, setRoom, applyTerrainMap } from "./encounter-commands";
import { runEncounterOnce } from "./encounter-session";
import { findCombatant } from "./encounter-view";
import { EXIT } from "./report";
import { need, needEnum } from "./argHelpers";
import { renderTerrain } from "./encounter-terrain-verbs";
import { losBetween, measureBetween, type MeasureEnd, type SightReadout } from "@lancer-vtt/rules";
import { type EncCtx, cellArg, drive, fetchWorldOverlay } from "./encounter-verb-context";
import { EncounterSessionError } from "./encounter-session";

/**
 * Derive the REST base URL (`http://host:port`) from the encounter ws URL
 * (`ws://host:port/ws/encounter`). The scene library lives behind REST endpoints
 * (`/api/world/scenes`) on the same server the encounter ws talks to — the ws URL
 * already encodes host+port, so we map the scheme + drop the path.
 */
export function restBaseFromWsUrl(wsUrl: string): string {
  const u = new URL(wsUrl);
  u.protocol = u.protocol === "wss:" ? "https:" : "http:";
  u.pathname = "";
  u.search = "";
  return u.origin;
}

/**
 * `scene save|load|ls|rm` — the terrain-preset (scene) library. A preset is
 * *just the terrain layer* (cell terrain + edge walls + map
 * radius) of the active encounter, saved to `<world>/scenes/<name>.json` so a built
 * map is reusable across encounters. Persistence is the server's world folder
 * (behind REST + the WorldStore); the *load into an encounter* is the one undoable
 * `apply_terrain_map` command this verb sends over the encounter ws.
 *
 *   scene save <name>     Capture the active encounter's terrain layer as preset <name> (GM host key).
 *   scene load <name>     Load preset <name> into the active encounter — one undoable step.
 *   scene ls              List saved presets.
 *   scene rm <name>       Delete preset <name> (GM host key).
 *
 * save/rm require the GM host key (`--host-key`, env `LVTT_HOST_KEY`, default "gm"),
 * sent in the `x-lvtt-host-key` header — the same operator credential as elsewhere.
 */
export const vScene = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const sub = parsed.positionals[2] ?? "ls";
  const base = restBaseFromWsUrl(ctx.url);
  const scenesUrl = `${base}${WORLD_SCENES_PATH}`;
  const hostKey = optionValue(parsed, "host-key") ?? ctx.env.LVTT_HOST_KEY ?? "gm";

  if (sub === "ls") {
    const resp = await fetch(scenesUrl);
    if (!resp.ok) return ctx.r.fail(`scene ls: server returned ${resp.status}`, EXIT.failed);
    const body = (await resp.json()) as SceneListResponse;
    ctx.r.out(
      () => {
        if (body.scenes.length === 0) console.log("(no saved scene presets)");
        else for (const scene of body.scenes) console.log(`  ${scene}`);
      },
      { ok: true, scenes: body.scenes },
    );
    return EXIT.ok;
  }

  if (sub !== "save" && sub !== "load" && sub !== "rm") {
    return ctx.r.fail(`scene: needs a sub-action "save", "load", "ls", or "rm" (got "${sub}")`, EXIT.usage);
  }
  const name = parsed.positionals[3];
  if (!name) {
    return ctx.r.fail(`scene ${sub}: needs a <name> (e.g. \`lvtt encounter scene ${sub} my-map\`)`, EXIT.usage);
  }
  const sceneUrl = `${scenesUrl}/${encodeURIComponent(name)}`;

  if (sub === "save") {
    // Read the active encounter's authoritative terrain layer (a read-only ws round-trip),
    // then PUT it as a preset — awaiting the fetch before returning.
    const res = await runEncounterOnce({ url: ctx.url, encounterId: ctx.encounterId, build: null, actorId: ctx.actorId, token: ctx.token });
    // Save the *effective* extent (via `gridExtent`) alongside the radius, so a square
    // map reloads at the size it was built for instead of inheriting whatever extent
    // the target encounter happened to have.
    const extent = gridExtent(res.state);
    const preset: ScenePresetPayload = {
      name,
      terrain: res.state.terrain as Record<string, unknown>,
      edges: res.state.edges as Record<string, unknown>,
      mapRadius: res.state.mapRadius,
      gridWidth: extent.width,
      gridHeight: extent.height,
    };
    const resp = await fetch(sceneUrl, {
      method: "PUT",
      headers: { "content-type": "application/json", [HOST_KEY_HEADER]: hostKey },
      body: JSON.stringify(preset),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
      return ctx.r.fail(`scene save: ${(err as { error?: string }).error ?? resp.status}`, EXIT.failed);
    }
    ctx.r.out(
      () =>
        console.log(
          `saved scene "${name}" (${Object.keys(preset.terrain).length} terrain cell(s), ` +
            `${Object.keys(preset.edges).length} wall(s), ${preset.gridWidth}×${preset.gridHeight}, radius ${preset.mapRadius})`,
        ),
      {
        ok: true, name, terrain: preset.terrain, edges: preset.edges,
        mapRadius: preset.mapRadius, gridWidth: preset.gridWidth, gridHeight: preset.gridHeight,
      },
    );
    return EXIT.ok;
  }

  if (sub === "load") {
    // GET the preset (public read), then send the one undoable apply_terrain_map command.
    const resp = await fetch(sceneUrl);
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
      return ctx.r.fail(`scene load: ${(err as { error?: string }).error ?? resp.status}`, EXIT.failed);
    }
    const preset = (await resp.json()) as ScenePresetPayload;
    return drive(
      ctx,
      (actorId) => {
        const apply = applyTerrainMap({
          actorId,
          terrain: preset.terrain as TerrainMap,
          edges: preset.edges as EdgeMap,
          mapRadius: preset.mapRadius,
        });
        // A preset carrying its own extent restores it in the SAME batch as its terrain
        // (mirrors `applyTerrainMapFromScene`), so size and contents undo as one step.
        // A preset without one loads exactly as it always did, extent untouched.
        return preset.gridWidth === undefined || preset.gridHeight === undefined
          ? apply
          : { type: "batch", commands: [resizeGrid(actorId, preset.gridWidth, preset.gridHeight), apply] };
      },
      (res) =>
        ctx.r.out(() => console.log(`loaded scene "${name}"\n${renderTerrain(res.state)}`), {
          ok: true,
          name,
          terrain: res.state.terrain,
          edges: res.state.edges,
          mapRadius: res.state.mapRadius,
          undoState: res.undoState,
        }),
    );
  }

  // sub === "rm"
  const resp = await fetch(sceneUrl, {
    method: "DELETE",
    headers: { [HOST_KEY_HEADER]: hostKey },
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
    return ctx.r.fail(`scene rm: ${(err as { error?: string }).error ?? resp.status}`, EXIT.failed);
  }
  ctx.r.out(() => console.log(`deleted scene "${name}"`), { ok: true, name });
  return EXIT.ok;
};

/**
 * `los --from <ref> --to <ref>` — query footprint-folding line-of-sight + cover
 * between two placed combatants (obstacles Increment B). This is the CLI-first
 * validation that `visibility` works end-to-end over real footprints + the live
 * terrain/edge layers: it resolves both combatants against the authoritative
 * state, folds `sight` across their footprint cross-product via
 * `terrainVisibility`, and reports `{ visible, cover }`. Read-only (no command). A character that
 * is hard cover for its allies (the Goliath's Guardian) counts, off the world overlay — the same
 * `alliedCoverCells` the attack's to-hit folds, so `los` and the attack agree.
 */
export const vLos = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const fromRef = need({ r: ctx.r, parsed, key: "from", verb: "los" });
  if (fromRef === null) return EXIT.usage;
  const toRef = need({ r: ctx.r, parsed, key: "to", verb: "los" });
  if (toRef === null) return EXIT.usage;
  const overlay = await fetchWorldOverlay(ctx);
  if (!overlay.ok) return ctx.r.fail(`los: ${overlay.error}`, EXIT.failed);
  return drive(ctx, null, (res) => {
    const fromC = findCombatant(res.state, fromRef);
    const toC = findCombatant(res.state, toRef);
    if (!fromC || !toC) {
      const which = !fromC ? fromRef : toRef;
      ctx.r.out(() => console.error(`los: no combatant matching "${which}"`), {
        ok: false,
        error: `no combatant matching "${which}"`,
      });
      return;
    }
    if (!fromC.pos || !toC.pos) {
      const which = !fromC.pos ? fromC.name : toC.name;
      ctx.r.out(() => console.error(`los: ${which} is not placed on the map (no pos)`), {
        ok: false,
        error: `${which} is unplaced`,
      });
      return;
    }
    const result = losBetween({ state: res.state, from: fromC, to: toC, overlay: overlay.value });
    ctx.r.out(
      () =>
        console.log(
          `los ${fromC.name} → ${toC.name}: ` +
            (result.visible ? `visible (cover: ${result.cover})` : "NOT visible (blocked)"),
        ),
      { ok: true, from: fromC.id, to: toC.id, result },
    );
  });
};

/** A `measure` end arg: a cell key (`x,y`) is a cell; anything else is a unit ref. */
const CELL_KEY = /^-?\d+,-?\d+$/;

function measureEnd(state: EncounterState, raw: string, flag: string): { end: MeasureEnd; label: string } {
  if (CELL_KEY.test(raw)) return { end: { cell: cellArg(state, raw, `measure --${flag}`) }, label: raw };
  const c = findCombatant(state, raw);
  if (!c) throw new EncounterSessionError(`measure: no combatant matching "${raw}"`);
  if (!c.pos) throw new EncounterSessionError(`measure: ${c.name} is not placed on the map (no pos)`);
  return { end: { unit: c.id }, label: c.name };
}

/** The sight half of the measure readout (`projects/measurement-tool.md` ruling 3). */
function sightLabel(sight: SightReadout): string {
  return sight.visible ? `line of sight · ${sight.cover === "none" ? "no" : sight.cover} cover` : "no line of sight";
}

/**
 * `measure --from <unit|x,y> --to <unit|x,y>` — the distance between two ends, counted exactly as
 * the engine counts range (`measureBetween`: a unit end measures from its nearest footprint edge, a
 * cell end is that cell), plus the same line of sight and cover `los` reports. Read-only. The board's
 * Measure tool reads the same fold.
 */
export const vMeasure = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const fromRaw = need({ r: ctx.r, parsed, key: "from", verb: "measure" });
  if (fromRaw === null) return EXIT.usage;
  const toRaw = need({ r: ctx.r, parsed, key: "to", verb: "measure" });
  if (toRaw === null) return EXIT.usage;
  const overlay = await fetchWorldOverlay(ctx);
  if (!overlay.ok) return ctx.r.fail(`measure: ${overlay.error}`, EXIT.failed);
  return drive(ctx, null, (res) => {
    const from = measureEnd(res.state, fromRaw, "from");
    const to = measureEnd(res.state, toRaw, "to");
    const m = measureBetween({ state: res.state, from: from.end, to: to.end, overlay: overlay.value })!;
    const world = worldFor(res.state);
    const keys = (cells: readonly Cell[]) => cells.map((c) => world.key(c));
    ctx.r.out(
      () => {
        console.log(`measure ${from.label} → ${to.label}: ${m.distance} space${m.distance === 1 ? "" : "s"} · ${sightLabel(m.sight)}`);
        console.log(`  nearest ${world.key(m.nearest[0])} → ${world.key(m.nearest[1])}; counted ${keys(m.counted).join(" ") || "(none)"}`);
      },
      {
        ok: true,
        from: from.end,
        to: to.end,
        distance: m.distance,
        nearest: keys(m.nearest),
        counted: keys(m.counted),
        fromCells: keys(m.fromCells),
        toCells: keys(m.toCells),
        sight: m.sight,
      },
    );
  });
};

/**
 * Parse a `--point <x>,<y>` value into a world-px `{x, y}` vertex. Both axes accept a
 * plain or decimal number: annotation points are continuous world-px coordinates at
 * scale 1, deliberately NOT quantized to cell indices.
 */
export function parsePoint(raw: string): { x: number; y: number } | null {
  const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(raw);
  if (!m) return null;
  return { x: Number(m[1]), y: Number(m[2]) };
}

/**
 * `annotate add|remove|list` — author/inspect the visual-only annotation layer. This is
 * the one player-writable map surface: unlike `terrain`/`edge`/rooms (GM-only authoring),
 * a non-GM caller is gated to their own strokes (`authorSlotId === actorId`) at the
 * server. **That wall is not exercised from here** — `runEncounter` always authenticates
 * as the GM, so every `annotate` from this CLI rides the GM bypass.
 *
 *   annotate add --kind polyline|freehand --point <x,y> [--point <x,y> ...]
 *                [--color cyan|amber|pink|green] [--id <id>] [--author <slotId>]
 *   annotate remove --id <id>
 *   annotate list
 *
 * `--author` names the annotation's `authorSlotId` (defaults to the issuing
 * actor — the GM slot here); pass `--author none` for a GM-authored/unowned
 * stroke (`authorSlotId: null`). `--id` defaults to a fresh `crypto.randomUUID()`
 * (the same convention as every other CLI-minted id, e.g. `add --combatant-id`).
 */
export const vAnnotate = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const sub = parsed.positionals[2];

  if (sub === "list") {
    return drive(ctx, null, (res) => {
      const annotations = Object.values(encounterAnnotations(res.state));
      ctx.r.out(
        () => {
          console.log(`encounter ${res.encounterId} — ${annotations.length} annotation(s)`);
          for (const a of annotations) {
            console.log(`  ${a.id} [${a.kind}] ${a.color} · ${a.points.length} pt(s) · author=${a.authorSlotId ?? "(gm)"}`);
          }
        },
        { ok: true, annotations },
      );
    });
  }

  if (sub !== "add" && sub !== "remove") {
    return ctx.r.fail(`annotate: needs a sub-action "add", "remove", or "list" (got "${sub ?? ""}")`, EXIT.usage);
  }

  if (sub === "remove") {
    const id = need({ r: ctx.r, parsed, key: "id", verb: "annotate remove" });
    if (id === null) return EXIT.usage;
    return drive(
      ctx,
      (actorId) => removeAnnotation(actorId, id),
      (res) =>
        ctx.r.out(() => console.log(`annotate remove ${id}`), {
          ok: true,
          annotationId: id,
          state: res.state,
          undoState: res.undoState,
        }),
    );
  }

  // sub === "add"
  const kind = needEnum({ r: ctx.r, parsed, key: "kind", verb: "annotate add", allowed: ["polyline", "freehand"] as const });
  if (kind === null) return EXIT.usage;

  const pointsRaw = optionValues(parsed, "point");
  if (pointsRaw.length === 0) {
    return ctx.r.fail("annotate add requires at least one --point <x,y>", EXIT.usage);
  }
  const points: { x: number; y: number }[] = [];
  for (const raw of pointsRaw) {
    const p = parsePoint(raw);
    if (p === null) return ctx.r.fail(`annotate add: --point must be "<x>,<y>" (got "${raw}")`, EXIT.usage);
    points.push(p);
  }

  const colorRaw = optionValue(parsed, "color");
  let color: AnnotationColor = DEFAULT_ANNOTATION_COLOR;
  if (colorRaw !== undefined) {
    if (!(ANNOTATION_COLORS as readonly string[]).includes(colorRaw)) {
      return ctx.r.fail(`annotate add: --color must be one of ${ANNOTATION_COLORS.join("|")} (got "${colorRaw}")`, EXIT.usage);
    }
    color = colorRaw as AnnotationColor;
  }

  const id = optionValue(parsed, "id") ?? crypto.randomUUID();
  const authorRaw = optionValue(parsed, "author");
  const authorSlotId = authorRaw === undefined ? ctx.actorId : authorRaw === "none" ? null : authorRaw;

  return drive(
    ctx,
    (actorId) => {
      const annotation: Annotation = { id, kind, points, color, authorSlotId };
      return addAnnotation(actorId, annotation);
    },
    (res) =>
      ctx.r.out(() => console.log(`annotate add ${id} [${kind}] ${points.length} pt(s) ${color} author=${authorSlotId ?? "(gm)"}`), {
        ok: true,
        annotationId: id,
        state: res.state,
        undoState: res.undoState,
      }),
  );
};

/**
 * `room set|remove|list` — author the visual-only rooms layer (a named glowing floor) from the
 * CLI, as the BUILD Room tool does in the browser. GM-only, like the tool.
 *
 *   room set --id <id> --name <name> --rect <x,y,w,h> [--rect <x,y,w,h> ...]
 *   room remove --id <id>
 *   room list
 *
 * `set` stores the room wholesale: a new id creates it, an existing one is replaced.
 */
export const vRoom = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const sub = parsed.positionals[2];
  if (sub === "list") {
    return drive(ctx, null, (res) => {
      const rooms = Object.values(encounterRooms(res.state));
      ctx.r.out(
        () => {
          console.log(`encounter ${res.encounterId} — ${rooms.length} room(s)`);
          for (const r of rooms) console.log(`  ${r.id} "${r.name}" ${r.rects.map((x) => `${x.x},${x.y},${x.w},${x.h}`).join(" ")}`);
        },
        { ok: true, rooms },
      );
    });
  }
  if (sub !== "set" && sub !== "remove") return ctx.r.fail(`room: needs a sub-action "set", "remove", or "list" (got "${sub ?? ""}")`, EXIT.usage);
  const id = need({ r: ctx.r, parsed, key: "id", verb: `room ${sub}` });
  if (id === null) return EXIT.usage;
  if (sub === "remove") {
    return drive(
      ctx,
      (actorId) => removeRoom(actorId, id),
      (res) => ctx.r.out(() => console.log(`room remove ${id}`), { ok: true, roomId: id, state: res.state, undoState: res.undoState }),
    );
  }
  const name = need({ r: ctx.r, parsed, key: "name", verb: "room set" });
  if (name === null) return EXIT.usage;
  const rectsRaw = optionValues(parsed, "rect");
  if (rectsRaw.length === 0) return ctx.r.fail("room set requires at least one --rect <x,y,w,h>", EXIT.usage);
  const rects: RoomRect[] = [];
  for (const raw of rectsRaw) {
    const m = /^(-?\d+),(-?\d+),(\d+),(\d+)$/.exec(raw);
    if (!m || Number(m[3]) < 1 || Number(m[4]) < 1) return ctx.r.fail(`room set: --rect must be "<x>,<y>,<w>,<h>" with w,h >= 1 (got "${raw}")`, EXIT.usage);
    rects.push({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) });
  }
  return drive(
    ctx,
    (actorId) => setRoom(actorId, { id, name, rects }),
    (res) => ctx.r.out(() => console.log(`room set ${id} "${name}" ${rectsRaw.join(" ")}`), { ok: true, roomId: id, state: res.state, undoState: res.undoState }),
  );
};
