/**
 * The campaign-codex REST channel (`GET /api/world/codex`) — proves the
 * **one-payload, no-audience-branch** property directly against a real, booted server:
 * the route must return the identical bytes whether or not a host-key header is present,
 * and regardless of what it names. This is the load-bearing behavior change of
 * codex-v1 Phase 2 — the audience split (`hostKey` branch + `projectCodexForPlayers`)
 * is gone, and this test is what proves it stayed gone rather than reading it off the
 * source.
 *
 * Mirrors `worldScenesEndpoint.test.ts`'s world-backed-app setup: `LVTT_WORLD` is set to a
 * temp dir seeded with a real `codex.json` **before** `./index` is imported, so `app` is a
 * genuinely world-backed server rather than the memory-only default.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORLD_CODEX_PATH, HOST_KEY_HEADER } from "@lancer-vtt/shared";

const HOST_KEY = "test-gm-key";
let worldDir: string;
// The world-backed app, dynamically imported after LVTT_WORLD is set.
let app: { fetch: (req: Request) => Response | Promise<Response> };

const CODEX = JSON.stringify({
  entries: [
    {
      id: "beltran",
      kind: "person",
      name: "M. Beltran",
      facts: [{ id: "role", text: "Dispatch officer, Union Colonial Escort Desk." }],
    },
  ],
});

beforeAll(async () => {
  worldDir = await mkdtemp(join(tmpdir(), "lvtt-codex-ep-"));
  await writeFile(join(worldDir, "codex.json"), CODEX, "utf8");
  process.env.LVTT_WORLD = worldDir;
  process.env.LVTT_HOST_KEY = HOST_KEY;
  // A fresh temp dir has no sidecar content — the sidecarless-boot backstop would otherwise
  // `process.exit(1)` inside this in-process dynamic import, killing the whole `bun test`
  // process. This file tests the codex REST channel, not sidecar content.
  process.env.LVTT_ALLOW_SIDECARLESS = "1";
  // Cache-bust so a prior default import (memory-only, from a sibling endpoint test) doesn't
  // satisfy this one.
  const mod = await import(`./index?world=${encodeURIComponent(worldDir)}`);
  app = mod.default;
});

afterAll(async () => {
  delete process.env.LVTT_WORLD;
  delete process.env.LVTT_HOST_KEY;
  delete process.env.LVTT_ALLOW_SIDECARLESS;
  await rm(worldDir, { recursive: true, force: true });
});

const get = (headers?: Record<string, string>) =>
  app.fetch(new Request(`http://localhost${WORLD_CODEX_PATH}`, { headers }));

describe("GET /api/world/codex — one payload, no audience branch", () => {
  test("serves the authored content", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entries: Array<{ id: string }> };
    expect(body.entries.map((e) => e.id)).toEqual(["beltran"]);
  });

  test("the response is byte-identical with no host-key header, the correct one, and a wrong one", async () => {
    const noKey = await get();
    const rightKey = await get({ [HOST_KEY_HEADER]: HOST_KEY });
    const wrongKey = await get({ [HOST_KEY_HEADER]: "definitely-not-the-key" });

    expect(noKey.status).toBe(200);
    expect(rightKey.status).toBe(200);
    expect(wrongKey.status).toBe(200);

    const [noKeyText, rightKeyText, wrongKeyText] = await Promise.all([
      noKey.text(),
      rightKey.text(),
      wrongKey.text(),
    ]);
    expect(rightKeyText).toBe(noKeyText);
    expect(wrongKeyText).toBe(noKeyText);
  });
});
