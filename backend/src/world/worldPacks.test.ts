/**
 * The world-pack delivery path (`<world>/packs/*.lcp`), against the REAL Massif NPC fixtures:
 *  - **server reads packs:** both `WorldStore` impls enumerate `<world>/packs/*.lcp`, return the
 *    bytes sorted by name, filter non-`.lcp` files, and yield `[]` for an absent `packs/` dir
 *    (the absence-UX path).
 *  - **boot merge + server-side validation:** `WorldRooms.boot` reads the packs, validates each
 *    once via `parsePack`, and merges the valid ones into the server compendium — so an NPC class
 *    browses against real data. A structurally broken pack is skipped (logged), not fatal, and is
 *    dropped from the served set.
 *
 * The real `.lcp`s are paid GM content, kept as test fixtures only.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryWorldStore } from "./memoryStore";
import { FsWorldStore } from "./fsStore";
import { WorldRooms } from "./rooms";
import type { WorldPack } from "./store";

const FIXTURES = join(import.meta.dir, "..", "..", "..", "packages", "compendium", "test", "fixtures");
const V2_LCP = join(FIXTURES, "lancer-core-npcs-v2.lcp");
const V3_LCP = join(FIXTURES, "lancer-npc-data-v3.lcp");

function bytes(path: string): Uint8Array {
  return new Uint8Array(readFileSync(path));
}

describe("WorldStore.readPacks — InMemory fixture seam", () => {
  test("returns seeded packs sorted by name, with copied bytes", async () => {
    const store = InMemoryWorldStore.fixture({
      packs: [
        { name: "z-second.lcp", bytes: bytes(V2_LCP) },
        { name: "a-first.lcp", bytes: bytes(V3_LCP) },
      ],
    });
    const packs = await store.readPacks();
    expect(packs.map((p) => p.name)).toEqual(["a-first.lcp", "z-second.lcp"]);
    // The bytes are a copy, not an alias of the caller's input.
    const original = bytes(V3_LCP);
    expect(packs[0]!.bytes).toEqual(original);
    packs[0]!.bytes[0] = 0;
    expect((await store.readPacks())[0]!.bytes[0]).toBe(original[0]);
  });

  test("an unseeded store yields no packs", async () => {
    expect(await InMemoryWorldStore.fixture({}).readPacks()).toEqual([]);
  });
});

describe("WorldStore.readPacks — FsWorldStore against a temp dir", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lvtt-packs-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("absent packs/ dir → empty list (no error)", async () => {
    expect(await new FsWorldStore(dir).readPacks()).toEqual([]);
  });

  test("reads only *.lcp, sorted, with the right bytes", async () => {
    const packsDir = join(dir, "packs");
    await mkdir(packsDir, { recursive: true });
    await writeFile(join(packsDir, "core.lcp"), bytes(V2_LCP));
    await writeFile(join(packsDir, "extra.LCP"), bytes(V3_LCP)); // case-insensitive ext
    await writeFile(join(packsDir, "notes.txt"), "ignore me");
    await writeFile(join(packsDir, "readme.md"), "# also ignored");

    const packs = await new FsWorldStore(dir).readPacks();
    expect(packs.map((p) => p.name)).toEqual(["core.lcp", "extra.LCP"]);
    expect(packs[0]!.bytes).toEqual(bytes(V2_LCP));
    expect(packs[1]!.bytes).toEqual(bytes(V3_LCP));
  });
});

describe("WorldRooms.boot — pack merge + server-side validation", () => {
  test("a world with no packs builds a base-only compendium (zero NPC classes)", async () => {
    const store = InMemoryWorldStore.fixture({});
    const world = await WorldRooms.boot(store);
    // Base packs (core + long-rim) ship no NPC content — the absence path.
    expect(world.compendiumForTest().count("npc_class")).toBe(0);
    expect(world.packs).toEqual([]);
  });

  test("a real NPC .lcp boots, validates, and browses in the compendium", async () => {
    const store = InMemoryWorldStore.fixture({
      packs: [{ name: "npcs.lcp", bytes: bytes(V3_LCP) }],
    });
    const world = await WorldRooms.boot(store);
    const compendium = world.compendiumForTest();
    // 33 classes / 12 templates / 401 features — the v3 baseline counts, now in the
    // server's live compendium (a fresh client browsing /compendium sees these).
    expect(compendium.count("npc_class")).toBe(33);
    expect(compendium.count("npc_template")).toBe(12);
    expect(compendium.count("npc_feature")).toBe(401);
    // The validated pack is in the served set the join channel hands to clients.
    expect(world.packs.map((p) => p.name)).toEqual(["npcs.lcp"]);
  });

  test("a structurally broken pack is skipped (logged), never fatal", async () => {
    const broken: WorldPack = { name: "broken.lcp", bytes: new Uint8Array([1, 2, 3, 4]) };
    const store = InMemoryWorldStore.fixture({
      packs: [broken, { name: "good.lcp", bytes: bytes(V2_LCP) }],
    });
    const world = await WorldRooms.boot(store);
    // The good pack still loads; the broken one is dropped from both the compendium
    // and the served set.
    expect(world.compendiumForTest().count("npc_class")).toBe(33);
    expect(world.packs.map((p) => p.name)).toEqual(["good.lcp"]);
  });

  test("FS round-trip: a real .lcp on disk in <world>/packs/ boots into the compendium", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lvtt-world-"));
    try {
      const packsDir = join(dir, "packs");
      await mkdir(packsDir, { recursive: true });
      await writeFile(join(packsDir, "lancer-npcs.lcp"), bytes(V3_LCP));
      const world = await WorldRooms.boot(new FsWorldStore(dir));
      expect(world.compendiumForTest().count("npc_class")).toBe(33);
      expect(world.packs.map((p) => p.name)).toEqual(["lancer-npcs.lcp"]);
      // The served bytes are the exact file on disk (a client decodes these identically).
      expect(world.packBytes()[0]!.bytes).toEqual(bytes(V3_LCP));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
