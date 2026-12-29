/**
 * The scene-preset REST channel (`/api/world/scenes`): the world-folder-backed preset library
 * behind REST, GM-gated for the mutating verbs.
 *
 * The backend reads `LVTT_WORLD` at import time, so this file sets it to a temp dir **before**
 * importing `./index`, getting a world-backed `app` whose scene endpoints write real files. The
 * memory-only path (no world folder → list is `[]`, mutating verbs 404) is pinned via the
 * already-imported default `app` in `worldPacksEndpoint.test.ts`'s sibling case; here we cover
 * the populated + GM-gating contract.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORLD_SCENES_PATH, HOST_KEY_HEADER, type SceneListResponse, type ScenePresetPayload } from "@lancer-vtt/shared";

const HOST_KEY = "test-gm-key";
let worldDir: string;
// The world-backed app, dynamically imported after LVTT_WORLD is set.
let app: { fetch: (req: Request) => Response | Promise<Response> };

beforeAll(async () => {
  worldDir = await mkdtemp(join(tmpdir(), "lvtt-scenes-ep-"));
  process.env.LVTT_WORLD = worldDir;
  process.env.LVTT_HOST_KEY = HOST_KEY;
  // This world is a fresh temp dir with no sidecar content — the sidecarless-boot backstop would
  // otherwise `process.exit(1)` INSIDE this in-process dynamic import, which kills the whole
  // `bun test` process (not just this test). This file tests the scene-preset REST channel, not
  // sidecar content, so the flag is the correct, explicit opt-out.
  process.env.LVTT_ALLOW_SIDECARLESS = "1";
  // Cache-bust so a prior default import (memory-only) doesn't satisfy this one.
  const mod = await import(`./index?world=${encodeURIComponent(worldDir)}`);
  app = mod.default;
});

afterAll(async () => {
  delete process.env.LVTT_WORLD;
  delete process.env.LVTT_HOST_KEY;
  delete process.env.LVTT_ALLOW_SIDECARLESS;
  await rm(worldDir, { recursive: true, force: true });
});

const url = (path = "") => new Request(`http://localhost${WORLD_SCENES_PATH}${path}`);

const preset: ScenePresetPayload = {
  name: "arena",
  terrain: { "1,0": { tile: "rock-outcrop" }, "2,0": { tile: "custom", properties: { moveCost: 3 } } },
  edges: { "0,0|1,0": { blocksSight: true } },
  mapRadius: 5,
};

describe("GET/PUT/DELETE /api/world/scenes (world-backed)", () => {
  test("list is empty on a fresh world", async () => {
    const res = await app.fetch(url());
    expect(res.status).toBe(200);
    expect(((await res.json()) as SceneListResponse).scenes).toEqual([]);
  });

  test("PUT without the host key is rejected (GM-only)", async () => {
    const res = await app.fetch(
      new Request(`http://localhost${WORLD_SCENES_PATH}/arena`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(preset),
      }),
    );
    expect(res.status).toBe(403);
  });

  test("PUT with the host key saves; GET reads it back; list shows it", async () => {
    const put = await app.fetch(
      new Request(`http://localhost${WORLD_SCENES_PATH}/arena`, {
        method: "PUT",
        headers: { "content-type": "application/json", [HOST_KEY_HEADER]: HOST_KEY },
        body: JSON.stringify(preset),
      }),
    );
    expect(put.status).toBe(200);

    const get = await app.fetch(url("/arena"));
    expect(get.status).toBe(200);
    const body = (await get.json()) as ScenePresetPayload;
    expect(body).toEqual(preset);

    const list = await app.fetch(url());
    expect(((await list.json()) as SceneListResponse).scenes).toEqual(["arena"]);
  });

  test("GET a missing preset is 404", async () => {
    const res = await app.fetch(url("/ghost"));
    expect(res.status).toBe(404);
  });

  test("a malformed name is 400", async () => {
    const res = await app.fetch(url("/..%2Fescape"));
    expect(res.status).toBe(400);
  });

  test("DELETE without the host key is rejected, with it removes the preset", async () => {
    const denied = await app.fetch(
      new Request(`http://localhost${WORLD_SCENES_PATH}/arena`, { method: "DELETE" }),
    );
    expect(denied.status).toBe(403);

    const ok = await app.fetch(
      new Request(`http://localhost${WORLD_SCENES_PATH}/arena`, {
        method: "DELETE",
        headers: { [HOST_KEY_HEADER]: HOST_KEY },
      }),
    );
    expect(ok.status).toBe(200);
    const list = await app.fetch(url());
    expect(((await list.json()) as SceneListResponse).scenes).toEqual([]);
  });
});

// The scene half of the v20 wall (`decisions/0185`): a terrain cell stores a tile reference, and a
// flag-format (pre-v20) scene is refused by name rather than served to load as open ground.
describe("the v20 wall on scenes", () => {
  test("a flag-format scene file on disk is refused on GET, naming the scene, the cell and the fix", async () => {
    await mkdir(join(worldDir, "scenes"), { recursive: true });
    await writeFile(
      join(worldDir, "scenes", "old-map.json"),
      JSON.stringify({ name: "old-map", terrain: { "3,4": { blocksMovement: true, blocksSight: true } }, edges: {}, mapRadius: 5 }),
    );
    const res = await app.fetch(url("/old-map"));
    expect(res.status).toBe(409);
    const { error } = (await res.json()) as { error: string };
    expect(error).toContain('scene "old-map"');
    expect(error).toContain("terrain cell 3,4");
    expect(error).toContain("flag-format");
    expect(error).toContain("decisions/0185");
    expect(error).toContain("landing-zone-tile-swap");
  });

  test("PUT refuses a flag-format or unknown-tile body, so a bad scene never reaches disk", async () => {
    for (const terrain of [{ "1,0": { blocksMovement: true } }, { "1,0": { tile: "lava-lake" } }]) {
      const put = await app.fetch(
        new Request(`http://localhost${WORLD_SCENES_PATH}/bad`, {
          method: "PUT",
          headers: { "content-type": "application/json", [HOST_KEY_HEADER]: HOST_KEY },
          body: JSON.stringify({ ...preset, name: "bad", terrain }),
        }),
      );
      expect(put.status).toBe(400);
      expect(((await put.json()) as { error: string }).error).toContain("terrain cell 1,0");
    }
    expect((await app.fetch(url("/bad"))).status).toBe(404);
  });
});
