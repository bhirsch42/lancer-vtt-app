import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { storageGet, storageGetJson, storageRemove, storageSet, storageSetJson, type StorageArea } from "./browserStorage";

/**
 * A throwaway in-memory `Storage` stand-in (Bun has no DOM), optionally sabotaged so the
 * failure arm is reachable — half of what these tests are for. The module's whole contract
 * is "a broken store degrades to `err`, never a throw," and that's only provable against a
 * store that actually breaks.
 */
function fakeStorage(sabotage?: Partial<Storage>): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
    ...sabotage,
  } as Storage;
}

/**
 * Install a store as the global and return its restore function.
 *
 * **Install via a descriptor, never a bare `globalThis.localStorage = …`.** The bare form
 * throws `TypeError: Attempted to assign to readonly property` once any sibling test file in
 * the same process registers a DOM realm (`@happy-dom/global-registrator` defines these as
 * accessors), and `bun test` runs a whole shard in ONE process — so the bare form is green
 * alone and red only once the two files meet. Teardown restores the CAPTURED descriptor
 * rather than `delete`ing, so a host-provided store survives this file.
 */
function installStorage(name: "localStorage" | "sessionStorage", value: Storage | undefined): () => void {
  const prior = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  return () => {
    if (prior) Object.defineProperty(globalThis, name, prior);
    else delete (globalThis as Record<string, unknown>)[name];
  };
}

/** Install a store whose very *property read* throws — the sandboxed-iframe failure mode. */
function installThrowingGetter(name: "localStorage" | "sessionStorage"): () => void {
  const prior = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    configurable: true,
    get() {
      throw new Error("SecurityError: access denied");
    },
  });
  return () => {
    if (prior) Object.defineProperty(globalThis, name, prior);
    else delete (globalThis as Record<string, unknown>)[name];
  };
}

describe("browserStorage — round trip", () => {
  let restore: Array<() => void> = [];
  beforeEach(() => {
    restore = [installStorage("localStorage", fakeStorage()), installStorage("sessionStorage", fakeStorage())];
  });
  afterEach(() => {
    for (const r of restore.reverse()) r();
  });

  test("an unset key reads ok(undefined), not err — absent is not a failure", () => {
    expect(storageGet("nope")).toEqual({ ok: true, value: undefined });
  });

  test("a written value reads back", () => {
    expect(storageSet("k", "v").ok).toBe(true);
    expect(storageGet("k")).toEqual({ ok: true, value: "v" });
  });

  test("a removed key reads ok(undefined) again", () => {
    storageSet("k", "v");
    expect(storageRemove("k").ok).toBe(true);
    expect(storageGet("k")).toEqual({ ok: true, value: undefined });
  });

  test("removing an unset key is ok, not err", () => {
    expect(storageRemove("never-set").ok).toBe(true);
  });

  test("local and session are separate areas — one's write never reads back from the other", () => {
    storageSet("k", "local-value", "local");
    storageSet("k", "session-value", "session");
    expect(storageGet("k", "local")).toEqual({ ok: true, value: "local-value" });
    expect(storageGet("k", "session")).toEqual({ ok: true, value: "session-value" });
  });

  test("the default area is local", () => {
    storageSet("k", "v");
    expect(storageGet("k", "local")).toEqual({ ok: true, value: "v" });
    expect(storageGet("k", "session")).toEqual({ ok: true, value: undefined });
  });
});

describe("browserStorage — JSON composites", () => {
  let restore: Array<() => void> = [];
  beforeEach(() => {
    restore = [installStorage("localStorage", fakeStorage()), installStorage("sessionStorage", fakeStorage())];
  });
  afterEach(() => {
    for (const r of restore.reverse()) r();
  });

  test("a JSON value round-trips through storageSetJson/storageGetJson", () => {
    expect(storageSetJson("k", { a: 1, b: ["x"] }).ok).toBe(true);
    expect(storageGetJson<{ a: number; b: string[] }>("k")).toEqual({ ok: true, value: { a: 1, b: ["x"] } });
  });

  test("an unset key reads ok(undefined) — no parse is attempted", () => {
    expect(storageGetJson("nope")).toEqual({ ok: true, value: undefined });
  });

  test("a corrupt stored value reads err, not a throw — this is the hand-edit case", () => {
    storageSet("k", "{not json");
    const r = storageGetJson("k");
    expect(r.ok).toBe(false);
  });

  test("storageSetJson reports err for an unserializable value instead of throwing", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const r = storageSetJson("k", cyclic);
    expect(r.ok).toBe(false);
    // And it left nothing behind for a later read to trip over.
    expect(storageGet("k")).toEqual({ ok: true, value: undefined });
  });

  test("storageGetJson honours the area argument", () => {
    storageSetJson("k", { where: "session" }, "session");
    expect(storageGetJson<{ where: string }>("k", "session")).toEqual({ ok: true, value: { where: "session" } });
    expect(storageGetJson("k", "local")).toEqual({ ok: true, value: undefined });
  });
});

describe("browserStorage — the store itself is broken", () => {
  const areas: StorageArea[] = ["local", "session"];
  const globalFor = (a: StorageArea): "localStorage" | "sessionStorage" => (a === "session" ? "sessionStorage" : "localStorage");

  test("a missing global reads err on every accessor, and never throws", () => {
    for (const area of areas) {
      const restore = installStorage(globalFor(area), undefined);
      try {
        expect(storageGet("k", area).ok).toBe(false);
        expect(storageSet("k", "v", area).ok).toBe(false);
        expect(storageRemove("k", area).ok).toBe(false);
        expect(storageGetJson("k", area).ok).toBe(false);
        expect(storageSetJson("k", { a: 1 }, area).ok).toBe(false);
      } finally {
        restore();
      }
    }
  });

  test("a property getter that throws (sandboxed iframe) reads err, and never throws", () => {
    for (const area of areas) {
      const restore = installThrowingGetter(globalFor(area));
      try {
        expect(() => storageGet("k", area)).not.toThrow();
        expect(storageGet("k", area).ok).toBe(false);
        expect(storageSet("k", "v", area).ok).toBe(false);
        expect(storageRemove("k", area).ok).toBe(false);
        expect(storageGetJson("k", area).ok).toBe(false);
      } finally {
        restore();
      }
    }
  });

  test("a quota-exceeded setItem reads err, and never throws", () => {
    const restore = installStorage(
      "localStorage",
      fakeStorage({
        setItem: () => {
          throw new DOMException("QuotaExceededError", "QuotaExceededError");
        },
      }),
    );
    try {
      expect(() => storageSet("k", "v")).not.toThrow();
      expect(storageSet("k", "v").ok).toBe(false);
      expect(storageSetJson("k", { a: 1 }).ok).toBe(false);
      // Reads still work — only the write arm is broken.
      expect(storageGet("k").ok).toBe(true);
    } finally {
      restore();
    }
  });

  test("a getItem that throws reads err, and never throws", () => {
    const restore = installStorage(
      "localStorage",
      fakeStorage({
        getItem: () => {
          throw new Error("nope");
        },
      }),
    );
    try {
      expect(() => storageGet("k")).not.toThrow();
      expect(storageGet("k").ok).toBe(false);
      expect(storageGetJson("k").ok).toBe(false);
    } finally {
      restore();
    }
  });
});
