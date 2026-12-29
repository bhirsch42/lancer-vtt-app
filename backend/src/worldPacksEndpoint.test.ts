/**
 * The server→client pack channel (`GET /api/world/packs`) — the HTTP endpoint the client GETs
 * before opening its rooms. The backend module reads `LVTT_WORLD` at import time, so a default
 * import here runs against whatever the process-wide singleton (`backend/src/index`, imported
 * exactly once across the whole shard) booted from.
 *
 * **That is genuinely one of TWO outcomes, not the single "memory-only" one this header used to
 * claim** — `testWorldEnv.ts`'s own doc names the race: only the FIRST co-scheduled file to
 * import `backend/src/index` (directly, or via `testWorldEnv.ts`'s side-effecting import) decides
 * the boot for every other file sharing the process. If nothing wins that race before this file's
 * own `import app from "./index"` runs, `LVTT_WORLD` is genuinely unset and the world is
 * memory-only (`packs: []`). If a `testWorldEnv.ts`-importing file wins it first, this file
 * inherits THAT world instead — which stages the shipped core-rulebook sidecar AND (as of
 * `npc-features-fielded-roster` Phase 3.5, needed to keep the sidecar's `npcf_*`-keyed entries
 * from dropping the whole pack) the purchased v3 NPC fixture into `<world>/packs/`. Both
 * outcomes are legitimate. **Don't branch on the LIVE `process.env.LVTT_WORLD` value at test-run
 * time to tell them apart** — measured live: several sibling files (`worldScenesEndpoint.test.ts`,
 * `worldCodex.test.ts`, `encounterIdTraversal.integration.test.ts`) `delete
 * process.env.LVTT_WORLD` in their own setup/teardown for THEIR isolation, which is a
 * process-global mutation this file's test body can observe with NO relation to what the
 * long-since-booted singleton module actually captured at ITS OWN import time (`WORLD_DIR` is
 * resolved once, at first import, into a closed-over constant — the env var can freely drift
 * afterward). So assert on the SHAPE of the two legitimate outcomes directly instead. The
 * populated-pack CONTRACT (bytes read, validated, merged)
 * is proven directly against `WorldRooms.boot` in `world/worldPacks.test.ts`; this test pins the
 * route shape and the base64 transport contract.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WORLD_PACKS_PATH, type WorldPacksResponse } from "@lancer-vtt/shared";
import { loadPackFromZip } from "@lancer-vtt/compendium";
import app from "./index";

describe("GET /api/world/packs", () => {
  test("the singleton's pack list is EITHER genuinely empty (a true memory-only boot) OR exactly the v3 NPC fixture testWorldEnv.ts stages — never anything else", async () => {
    const res = await app.fetch(new Request(`http://localhost${WORLD_PACKS_PATH}`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as WorldPacksResponse;
    const names = body.packs.map((p) => p.name);
    // Either a genuine memory-only boot (nobody won the import race before this file) or the
    // `testWorldEnv.ts`-seeded world (some sibling file won it first) — see the header comment.
    // Never anything else, and never BOTH branches' shapes mixed.
    expect(names.length === 0 || (names.length === 1 && names[0] === "lancer-npc-data-v3.lcp")).toBe(true);
  });

  test("base64 transport round-trips a real .lcp back to a parseable pack", async () => {
    // The contract the route encodes against: bytes → base64 → bytes → parsePack.
    // (The route's own world-folder population is exercised in WorldRooms.boot.)
    const FIXTURES = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures");
    const bytes = new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp")));
    const b64 = Buffer.from(bytes).toString("base64");
    // Mirror the client's `base64ToBytes` decode (atob path) using Buffer here.
    const decoded = new Uint8Array(Buffer.from(b64, "base64"));
    expect(decoded).toEqual(bytes);
    const pack = loadPackFromZip(decoded);
    expect(pack.items.npc_class.length).toBe(33);
  });
});
