import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clearSelectedPilot, readSelectedPilot, writeSelectedPilot } from "./selectedPilot";

/**
 * A throwaway in-memory `localStorage` stand-in installed as the global for the duration
 * of the test (Bun has no DOM). It's the minimal surface these helpers touch
 * (`getItem`/`setItem`/`removeItem`), so the persist/read/clear logic runs unchanged.
 *
 * **Install it with {@link installLocalStorage}, never a bare `globalThis.localStorage = …`.**
 * This file is the one other localStorage-backed tests copy, so the pattern here propagates —
 * see that helper for why the bare form is a latent, merge-only failure.
 */
function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
}

/**
 * Install a `localStorage` stand-in as the global and return its restore function.
 *
 * **Why not a bare `(globalThis as {…}).localStorage = fake`.** That form throws
 * `TypeError: Attempted to assign to readonly property` the moment any sibling test file in the
 * same process registers a DOM environment (`@happy-dom/global-registrator` defines these globals
 * as accessors). `bun test` runs a whole shard in ONE process, so the bare form is green when the
 * file runs alone and red only once the two files meet — a merge-only failure neither side can see.
 *
 * And restore the captured DESCRIPTOR rather than `delete`ing: a `delete` teardown removes a
 * host-provided `localStorage` from every test that runs afterwards, which converts a contained
 * problem into one that surfaces somewhere else entirely.
 */
function installLocalStorage(value: Storage): () => void {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value, configurable: true, writable: true });
  return () => {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior);
    else delete (globalThis as Record<string, unknown>).localStorage;
  };
}

describe("selectedPilot persistence", () => {
  let restoreStorage: () => void = () => {};
  beforeEach(() => {
    restoreStorage = installLocalStorage(fakeStorage());
  });
  afterEach(() => {
    restoreStorage();
  });

  test("reads null for a slot with no remembered selection (default unset)", () => {
    expect(readSelectedPilot("alice")).toBeNull();
  });

  test("persists then reads back the selection for a slot", () => {
    writeSelectedPilot("alice", "p_rook");
    expect(readSelectedPilot("alice")).toBe("p_rook");
  });

  test("keys per slot — one slot's pick never leaks into another", () => {
    writeSelectedPilot("alice", "p_rook");
    writeSelectedPilot("bob", "p_bishop");
    expect(readSelectedPilot("alice")).toBe("p_rook");
    expect(readSelectedPilot("bob")).toBe("p_bishop");
  });

  test("a later write overwrites the slot's earlier pick", () => {
    writeSelectedPilot("alice", "p_rook");
    writeSelectedPilot("alice", "p_knight");
    expect(readSelectedPilot("alice")).toBe("p_knight");
  });

  test("clear removes the slot's selection, leaving other slots intact", () => {
    writeSelectedPilot("alice", "p_rook");
    writeSelectedPilot("bob", "p_bishop");
    clearSelectedPilot("alice");
    expect(readSelectedPilot("alice")).toBeNull();
    expect(readSelectedPilot("bob")).toBe("p_bishop");
  });
});

describe("selectedPilot storage-unavailable tolerance", () => {
  let restoreStorage: () => void = () => {};
  beforeEach(() => {
    // Simulate disabled/blocked storage (e.g. private mode): every access throws.
    const throwing = new Proxy(
      {},
      {
        get() {
          throw new Error("storage disabled");
        },
      },
    ) as Storage;
    restoreStorage = installLocalStorage(throwing);
  });
  afterEach(() => {
    restoreStorage();
  });

  test("read degrades to null instead of throwing", () => {
    expect(readSelectedPilot("alice")).toBeNull();
  });

  test("write and clear swallow the error instead of throwing", () => {
    expect(() => writeSelectedPilot("alice", "p_rook")).not.toThrow();
    expect(() => clearSelectedPilot("alice")).not.toThrow();
  });
});
