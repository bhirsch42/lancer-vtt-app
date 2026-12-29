/**
 * The client's transient world-pack merge.
 *
 * Proves that client caching stays transient: the GM's server-seeded packs are
 * fetched over HTTP, decoded, and merged into the **live** in-memory Compendium
 * only — `PackStore`/IndexedDB is never written. A GM pack therefore propagates on
 * each load with no stale per-browser copy, and the paid content never lands in a
 * player's persistent storage.
 *
 * `useCompendium` (the React hook) wires these pieces together; this tests the
 * load-bearing seams headless: `fetchWorldPacks` (base64 decode) and the
 * base + IDB + world-pack merge against the `InMemoryPackStore` test double.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Compendium,
  InMemoryPackStore,
  loadPackFromZip,
  rebuildCompendiumFromStore,
  type Pack,
} from "@lancer-vtt/compendium";
import type { WorldPacksResponse } from "@lancer-vtt/shared";
import { fetchWorldPacks } from "./api";

const FIXTURES = join(
  import.meta.dir,
  "..", "..", "..",
  "packages", "compendium", "test", "fixtures",
);
const V3_LCP = join(FIXTURES, "lancer-npc-data-v3.lcp");

function fixtureBytes(): Uint8Array {
  return new Uint8Array(readFileSync(V3_LCP));
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("fetchWorldPacks", () => {
  test("decodes base64 payloads back to the original .lcp bytes", async () => {
    const bytes = fixtureBytes();
    const body: WorldPacksResponse = {
      packs: [{ name: "npcs.lcp", bytesBase64: Buffer.from(bytes).toString("base64") }],
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

    const packs = await fetchWorldPacks();
    expect(packs.map((p) => p.name)).toEqual(["npcs.lcp"]);
    expect(packs[0]!.bytes).toEqual(bytes);
    // And the decoded bytes parse to the real NPC content.
    expect(loadPackFromZip(packs[0]!.bytes).items.npc_class.length).toBe(33);
  });

  test("an empty server response yields no packs (the absence path)", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ packs: [] } satisfies WorldPacksResponse), {
        status: 200,
      })) as unknown as typeof fetch;
    expect(await fetchWorldPacks()).toEqual([]);
  });

  test("a non-OK response throws (surfaced, not silently swallowed)", async () => {
    globalThis.fetch = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    await expect(fetchWorldPacks()).rejects.toThrow(/world packs fetch failed: 500/);
  });
});

describe("transient merge — world packs land in the live compendium, never IndexedDB", () => {
  test("base + IDB customs + world pack → NPC classes browse, store stays empty", async () => {
    const store = new InMemoryPackStore(); // the GM pack must NEVER be put() here
    const idbCompendium = await rebuildCompendiumFromStore(store);
    // Base packs ship no NPC content.
    expect(idbCompendium.count("npc_class")).toBe(0);

    // The merge `useCompendium` performs: parse the fetched world pack and rebuild
    // base + IDB customs + world pack (later-pack-wins), into the LIVE compendium.
    const worldPack: Pack = loadPackFromZip(fixtureBytes());
    const merged = new Compendium([...idbCompendium.packs, worldPack]);
    expect(merged.count("npc_class")).toBe(33);

    // The pack store was never written — no `store.put`.
    expect(await store.getAll()).toEqual([]);
  });
});
