/**
 * The **terrain-preset (scene) library** REST route-mounter — a scene is a per-encounter terrain
 * preset. It lives here rather than in `index.ts` so the browser-e2e harness
 * (`frontend/e2e/harness.ts`) can mount the SAME routes it drives against a throwaway
 * `WorldRooms`, mirroring the `mountUploads`/`mountGameLogin` pattern — the production server and
 * the harness share one route implementation instead of the harness silently lacking a real
 * capability.
 *
 * World-folder-backed (`<world>/scenes/<name>.json`), and **GM-only** for the
 * mutating verbs (save/delete pass the host key in the {@link HOST_KEY_HEADER} —
 * the same operator credential the Game-room `game_hello` checks). A preset is
 * just the terrain layer (cell terrain + edge walls + map radius), reusable across
 * encounters because it carries no combatants. The actual *load into an
 * encounter* is not here — it's the one undoable `apply_terrain_map` encounter
 * command a GM client builds from the fetched preset and sends over the encounter
 * ws (the command-first spine; the server gate is `canIssueEncounter`).
 *
 *   GET    /api/world/scenes            → {@link SceneListResponse} (names; public)
 *   GET    /api/world/scenes/<name>     → {@link ScenePresetPayload} (one preset; public read)
 *   PUT    /api/world/scenes/<name>     → save (GM host key); body is a {@link ScenePresetPayload}
 *   DELETE /api/world/scenes/<name>     → delete (GM host key)
 */
import type { Hono } from "hono";
import {
  WORLD_SCENES_PATH,
  HOST_KEY_HEADER,
  type ScenePresetPayload,
  type SceneListResponse,
} from "@lancer-vtt/shared";
import { MAX_GRID_DIM, MIN_GRID_DIM } from "@lancer-vtt/domain";
import { isSafeSceneName, sceneTerrainProblem, type ScenePreset, type WorldRooms } from "./world";
import { readJsonBody } from "./httpBody";

/** Mount the scene-library REST routes on `app`, backed by `world.store` and gated on `hostKey`. */
export function mountScenes(app: Hono, world: WorldRooms, hostKey: string): void {
  const sceneStore = () => world.store;
  const gmAuthed = (c: { req: { header(name: string): string | undefined } }): boolean =>
    c.req.header(HOST_KEY_HEADER) === hostKey;

  app.get(WORLD_SCENES_PATH, async (c) => {
    const payload: SceneListResponse = { scenes: await sceneStore().listScenes() };
    return c.json(payload);
  });

  app.get(`${WORLD_SCENES_PATH}/:name`, async (c) => {
    const store = sceneStore();
    const name = c.req.param("name");
    if (!isSafeSceneName(name)) return c.json({ error: `invalid scene name ${JSON.stringify(name)}` }, 400);
    const scene = await store.readScene(name);
    if (!scene) return c.json({ error: `no scene preset "${name}"` }, 404);
    // The scene half of the v20 wall: a flag-format (pre-v20) preset is refused, named.
    const refused = sceneTerrainProblem(scene);
    if (refused !== null) return c.json({ error: refused }, 409);
    const payload: ScenePresetPayload = {
      name: scene.name,
      terrain: scene.terrain,
      edges: scene.edges,
      mapRadius: scene.mapRadius,
      gridWidth: scene.gridWidth,
      gridHeight: scene.gridHeight,
    };
    return c.json(payload);
  });

  app.put(`${WORLD_SCENES_PATH}/:name`, async (c) => {
    const store = sceneStore();
    if (!gmAuthed(c)) return c.json({ error: "scene save is GM-only (bad or missing host key)" }, 403);
    const name = c.req.param("name");
    if (!isSafeSceneName(name)) return c.json({ error: `invalid scene name ${JSON.stringify(name)}` }, 400);
    const parsed = await readJsonBody<ScenePresetPayload>(c);
    if (!parsed.ok) return c.json({ error: "scene save: malformed JSON body" }, 400);
    const body = parsed.value;
    if (typeof body?.mapRadius !== "number" || body.mapRadius < 0 || !Number.isFinite(body.mapRadius)) {
      return c.json({ error: "scene save: mapRadius must be a finite number >= 0" }, 400);
    }
    // The extents are optional, but a *present* one must be a legal dimension — this is
    // a persistence boundary, so a malformed value would otherwise sit on disk until
    // some later load fed it to `resize_grid` and got rejected far from the cause.
    for (const dim of ["gridWidth", "gridHeight"] as const) {
      const v = body[dim];
      if (v !== undefined && (!Number.isInteger(v) || v < MIN_GRID_DIM || v > MAX_GRID_DIM)) {
        return c.json(
          { error: `scene save: ${dim} must be an integer in [${MIN_GRID_DIM}, ${MAX_GRID_DIM}] when present` },
          400,
        );
      }
    }
    // Persistence boundary: never write a scene the load wall would refuse (a flag-format or
    // unknown-id cell), so a bad save fails here, at its cause.
    const refused = sceneTerrainProblem({ name, terrain: body.terrain ?? {} });
    if (refused !== null) return c.json({ error: `scene save: ${refused}` }, 400);
    // The URL name is authoritative (the body's name is advisory) — a preset is keyed by
    // its filename stem.
    const scene: ScenePreset = {
      name,
      terrain: (body.terrain ?? {}) as ScenePreset["terrain"],
      edges: (body.edges ?? {}) as ScenePreset["edges"],
      mapRadius: body.mapRadius,
      gridWidth: body.gridWidth,
      gridHeight: body.gridHeight,
    };
    await store.writeScene(scene);
    return c.json({ ok: true, name });
  });

  app.delete(`${WORLD_SCENES_PATH}/:name`, async (c) => {
    const store = sceneStore();
    if (!gmAuthed(c)) return c.json({ error: "scene delete is GM-only (bad or missing host key)" }, 403);
    const name = c.req.param("name");
    if (!isSafeSceneName(name)) return c.json({ error: `invalid scene name ${JSON.stringify(name)}` }, 400);
    const removed = await store.deleteScene(name);
    if (!removed) return c.json({ error: `no scene preset "${name}"` }, 404);
    return c.json({ ok: true, name });
  });
}
