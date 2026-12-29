/**
 * The precache queue's pure half: ordering, dedupe, the concurrency cap, and the connection gate.
 * No DOM — `createPrecacher` takes its loader injected precisely so these can be driven with
 * hand-resolved promises instead of real image fetches (the browser-tier claims this file cannot
 * make — that a warmed frame is a genuine cache hit — are the e2e flow's job, not this one's).
 */
import { describe, expect, it } from "bun:test";
import { createPrecacher, shouldPrecache, type Precacher } from "./assetPrecache";

/** A loader whose every fetch is held open until the test resolves it by URL. */
function controllableLoader() {
  const open = new Map<string, () => void>();
  const started: string[] = [];
  const load = (url: string): Promise<void> => {
    started.push(url);
    return new Promise<void>((resolve) => open.set(url, resolve));
  };
  /** Finish one fetch and let the pump's `.then` run. */
  const finish = async (url: string): Promise<void> => {
    const resolve = open.get(url);
    if (!resolve) throw new Error(`finish(${url}): not in flight`);
    open.delete(url);
    resolve();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { load, started, finish };
}

describe("shouldPrecache", () => {
  it("sweeps when the browser reports nothing (Safari/Firefox have no Network Information API)", () => {
    expect(shouldPrecache(undefined)).toBe(true);
    expect(shouldPrecache(null)).toBe(true);
    expect(shouldPrecache({})).toBe(true);
  });

  it("bails on an explicit save-data request", () => {
    expect(shouldPrecache({ saveData: true })).toBe(false);
    expect(shouldPrecache({ saveData: true, effectiveType: "4g" })).toBe(false);
  });

  it("bails on a slow connection class and sweeps on a fast one", () => {
    expect(shouldPrecache({ effectiveType: "slow-2g" })).toBe(false);
    expect(shouldPrecache({ effectiveType: "2g" })).toBe(false);
    expect(shouldPrecache({ effectiveType: "3g" })).toBe(false);
    expect(shouldPrecache({ effectiveType: "4g" })).toBe(true);
  });
});

describe("createPrecacher — the concurrency cap", () => {
  it("never exceeds maxInFlight, and starts the next only as one finishes", async () => {
    const { load, started, finish } = controllableLoader();
    const p: Precacher = createPrecacher({ load, maxInFlight: 2 });

    p.add(["/a", "/b", "/c", "/d"]);
    expect(started).toEqual(["/a", "/b"]);
    expect(p.inFlight()).toBe(2);
    expect(p.pending()).toEqual(["/c", "/d"]);

    await finish("/a");
    expect(started).toEqual(["/a", "/b", "/c"]);
    expect(p.inFlight()).toBe(2);

    await finish("/b");
    await finish("/c");
    await finish("/d");
    expect(p.inFlight()).toBe(0);
    expect(p.pending()).toEqual([]);
  });

  it("keeps sweeping after a failed load — one 404 must not strand the rest", async () => {
    const failures = new Set(["/b"]);
    const started: string[] = [];
    const load = (url: string): Promise<void> => {
      started.push(url);
      return failures.has(url) ? Promise.reject(new Error("404")) : Promise.resolve();
    };
    const p = createPrecacher({ load, maxInFlight: 1 });

    p.add(["/a", "/b", "/c"]);
    // Let the serial chain drain: each `.then` schedules the next fetch a microtask later.
    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    expect(started).toEqual(["/a", "/b", "/c"]);
    expect(p.inFlight()).toBe(0);
  });
});

describe("createPrecacher — dedupe", () => {
  it("queues a URL once, however many times it is added", async () => {
    const { load, started, finish } = controllableLoader();
    const p = createPrecacher({ load, maxInFlight: 1 });

    p.add(["/a", "/b"]);
    p.add(["/a", "/b"]);
    expect(p.pending()).toEqual(["/b"]);

    await finish("/a");
    await finish("/b");
    expect(started).toEqual(["/a", "/b"]);
  });

  it("does not re-fetch a URL that already finished", async () => {
    const { load, started, finish } = controllableLoader();
    const p = createPrecacher({ load, maxInFlight: 1 });

    p.add(["/a"]);
    await finish("/a");
    p.add(["/a"], { front: true });

    expect(started).toEqual(["/a"]);
    expect(p.pending()).toEqual([]);
  });
});

describe("createPrecacher — tier ordering", () => {
  it("puts a front batch at the head, ahead of everything still queued", () => {
    const { load } = controllableLoader();
    const p = createPrecacher({ load, maxInFlight: 1 });

    p.add(["/a", "/b", "/c"]);
    p.add(["/x", "/y"], { front: true });

    expect(p.pending()).toEqual(["/x", "/y", "/b", "/c"]);
  });

  it("DRAGS AN ALREADY-QUEUED URL FORWARD — the tiering would be a no-op without it", () => {
    const { load } = controllableLoader();
    const p = createPrecacher({ load, maxInFlight: 1 });

    // Boot queues the whole corpus first; the roster's frames are only known afterwards, so
    // every priority URL is already in the queue by the time the hint arrives. A plain
    // seen-set dedupe would drop this add entirely and silently disable the feature.
    p.add(["/a", "/b", "/c", "/d"]);
    p.add(["/d", "/c"], { front: true });

    expect(p.pending()).toEqual(["/d", "/c", "/b"]);
  });

  it("preserves the caller's order within a front batch", () => {
    const { load } = controllableLoader();
    const p = createPrecacher({ load, maxInFlight: 1 });

    p.add(["/a", "/b", "/c", "/d", "/e"]);
    p.add(["/e", "/c", "/z"], { front: true });

    expect(p.pending()).toEqual(["/e", "/c", "/z", "/b", "/d"]);
  });

  it("leaves an in-flight URL alone rather than double-fetching it to jump the queue", async () => {
    const { load, started, finish } = controllableLoader();
    const p = createPrecacher({ load, maxInFlight: 1 });

    p.add(["/a", "/b"]);
    expect(started).toEqual(["/a"]);

    p.add(["/a"], { front: true });
    expect(started).toEqual(["/a"]);
    expect(p.pending()).toEqual(["/b"]);

    await finish("/a");
    expect(started).toEqual(["/a", "/b"]);
  });
});
