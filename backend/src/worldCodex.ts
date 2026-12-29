/**
 * The **campaign codex content** REST route-mounter.
 *
 * Factored the same way `./scenes`' `mountScenes` and `./worldSidecars`' `mountWorldSidecars`
 * are, and for the same reason: the production server (`./index.ts`) and the browser-e2e
 * harness (`frontend/e2e/harness.ts`) mount this SAME function against their own `WorldRooms`,
 * so a flow can never test a fiction.
 *
 *   GET /api/world/codex → {@link CodexContent}
 *
 * **One payload, every recipient.** The codex is a plain read-only browser over whatever is
 * in `<world>/codex.json`: no host-key branch, no reveal state, no per-viewer projection. The
 * route is unauthenticated, as are its sibling world-content routes — `decisions/0144`
 * deliberately deprioritises hardening past the authenticated-session wall for a game whose
 * players are the developer's invited friends. Issuing a new record to the table is an edit
 * to the served file (`codex/README.md`'s two-file convention), not a runtime distinction.
 */
import type { Hono } from "hono";
import { WORLD_CODEX_PATH } from "@lancer-vtt/shared";
import type { WorldRooms } from "./world";

/** Mount the campaign-codex content route on `app` — one payload for every recipient. */
export function mountWorldCodex(app: Hono, world: WorldRooms): void {
  app.get(WORLD_CODEX_PATH, (c) => c.json(world.codexContent()));
}
