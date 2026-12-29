/**
 * The **world sidecar-pack** REST route-mounter, backing the client-side sidecar-overlay load.
 * Factored the same way `./scenes`' `mountScenes` is: the production server and the browser-e2e
 * harness (`frontend/e2e/harness.ts`) mount this SAME function against their own `WorldRooms`
 * instance instead of the harness hand-rolling a duplicate route body (a known repeat failure mode
 * in this repo — a hand-rolled harness route silently drifting from the real one and running the
 * whole e2e tier against a stale path).
 *
 * Public, read-only (mirrors {@link WORLD_PACKS_PATH}'s pack channel — no GM gate, same as
 * `mountScenes`' GET routes): every client needs the SAME merged overlay the server derives
 * `resolvable` against, not just the GM.
 *
 *   GET /api/world/sidecars → {@link WorldSidecarsResponse} (every validated world sidecar; public)
 *
 * `load` (the additive {@link import("@lancer-vtt/shared").WorldSidecarLoadReport}, `decisions/0135`'s
 * 2026-09-03 amendment) rides the SAME response, straight off `world.sidecarLoadReport` — no
 * second endpoint, one fetch. `lvtt world sidecars` reads it; the browser's `fetchWorldSidecars`
 * (`frontend/src/lib/compendium.ts`) ignores it and maps `name`+`files` only.
 */
import type { Hono } from "hono";
import { WORLD_SIDECARS_PATH, type WorldSidecarsResponse } from "@lancer-vtt/shared";
import type { WorldRooms } from "./world";

/** Mount the read-only world-sidecars REST route on `app`, backed by `world.sidecarFiles()`. */
export function mountWorldSidecars(app: Hono, world: WorldRooms): void {
  app.get(WORLD_SIDECARS_PATH, (c) => {
    const payload: WorldSidecarsResponse = {
      sidecars: world.sidecarFiles().map((s) => ({ name: s.name, files: s.files })),
      load: world.sidecarLoadReport,
    };
    return c.json(payload);
  });
}
