import { describe, expect, test } from "bun:test";
import { zipSync, strToU8 } from "fflate";
import {
  InMemoryPackStore,
  rebuildCompendiumFromStore,
  storedPackFromZip,
  type StoredPack,
} from "./index";

const EVEREST = "mf_standard_pattern_i_everest";

function stats(hp: number) {
  return {
    size: 1, armor: 0, hp, evasion: 1, edef: 1, heatcap: 1, repcap: 1,
    sensor_range: 1, tech_attack: 0, save: 1, speed: 1, sp: 1, structure: 1, stress: 1,
  };
}

function makeLcp(name: string, frames: Array<{ id: string; name: string; hp: number }>): Uint8Array {
  return zipSync({
    "lcp_manifest.json": strToU8(JSON.stringify({ name, author: "t", version: "1.0.0" })),
    "frames.json": strToU8(
      JSON.stringify(frames.map((f) => ({ id: f.id, name: f.name, stats: stats(f.hp) }))),
    ),
  });
}

describe("PackStore interface (InMemoryPackStore fake)", () => {
  test("put / getAll round-trips and preserves insertion order", async () => {
    const store = new InMemoryPackStore();
    const a: StoredPack = { id: "a@1", bytes: new Uint8Array([1]), storedAt: 1 };
    const b: StoredPack = { id: "b@1", bytes: new Uint8Array([2]), storedAt: 2 };
    await store.put(a);
    await store.put(b);
    const all = await store.getAll();
    expect(all.map((p) => p.id)).toEqual(["a@1", "b@1"]);
  });

  test("re-put of an existing id overwrites value but keeps position", async () => {
    const store = new InMemoryPackStore();
    await store.put({ id: "a@1", bytes: new Uint8Array([1]), storedAt: 1 });
    await store.put({ id: "b@1", bytes: new Uint8Array([2]), storedAt: 2 });
    await store.put({ id: "a@1", bytes: new Uint8Array([9]), storedAt: 3 });
    const all = await store.getAll();
    expect(all.map((p) => p.id)).toEqual(["a@1", "b@1"]);
    expect(all[0]!.bytes).toEqual(new Uint8Array([9]));
  });

  test("delete and clear", async () => {
    const store = new InMemoryPackStore();
    await store.put({ id: "a@1", bytes: new Uint8Array([1]), storedAt: 1 });
    await store.put({ id: "b@1", bytes: new Uint8Array([2]), storedAt: 2 });
    await store.delete("a@1");
    expect((await store.getAll()).map((p) => p.id)).toEqual(["b@1"]);
    await store.delete("missing"); // no-op
    await store.clear();
    expect(await store.getAll()).toEqual([]);
  });
});

describe("storedPackFromZip", () => {
  test("derives the canonical pack id and carries bytes + source", () => {
    const bytes = makeLcp("Reload Pack", [{ id: "mf_r", name: "R", hp: 3 }]);
    const sp = storedPackFromZip(bytes, "reload-pack.lcp");
    expect(sp.id).toBe("Reload Pack@1.0.0");
    expect(sp.source).toBe("reload-pack.lcp");
    expect(sp.bytes).toBe(bytes);
    expect(typeof sp.storedAt).toBe("number");
  });

  test("throws before persisting if the archive is broken", () => {
    expect(() => storedPackFromZip(strToU8("not a zip"))).toThrow();
  });
});

describe("rebuildCompendiumFromStore — reload survives", () => {
  test("a persisted pack reloads and merges over core (later-pack-wins)", async () => {
    const store = new InMemoryPackStore();

    // Simulate a user loading two packs in a prior session.
    const dropIn = makeLcp("Drop-In", [{ id: "mf_dropped", name: "Dropped", hp: 4 }]);
    const errata = makeLcp("Errata", [{ id: EVEREST, name: "Patched Everest", hp: 99 }]);
    await store.put(storedPackFromZip(dropIn, "drop-in.lcp"));
    await store.put(storedPackFromZip(errata, "errata.lcp"));

    // "Reload": rebuild purely from the store (no in-memory state carried over).
    const c = await rebuildCompendiumFromStore(store);

    // The dropped-in frame survived the reload.
    expect(c.getById("frame", "mf_dropped")?.name).toBe("Dropped");
    // The errata pack still overrides core Everest.
    expect(c.getById("frame", EVEREST)!.name).toBe("Patched Everest");
    expect(c.getById("frame", EVEREST)!.stats.hp).toBe(99);
    expect(c.getOwned("frame", EVEREST)!.packId).toBe("Errata@1.0.0");
  });

  test("a corrupt stored pack is reported and skipped, not fatal", async () => {
    const store = new InMemoryPackStore();
    await store.put(storedPackFromZip(makeLcp("Good", [{ id: "mf_g", name: "G", hp: 1 }]), "g"));
    // Inject bytes that won't parse (bypassing storedPackFromZip's validation).
    await store.put({ id: "bad@1", source: "bad", bytes: strToU8("garbage"), storedAt: 99 });

    const errors: string[] = [];
    const c = await rebuildCompendiumFromStore(store, (s) => errors.push(s.id));

    expect(c.getById("frame", "mf_g")?.name).toBe("G"); // good pack still loaded
    expect(errors).toEqual(["bad@1"]); // bad one surfaced, not thrown
  });
});
