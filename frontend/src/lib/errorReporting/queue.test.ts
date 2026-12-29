import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CLIENT_ERROR_QUEUE_CAP, type ClientErrorReport } from "@lancer-vtt/shared";
import { dropDelivered, enqueue, readQueue, writeQueue } from "./queue";

const KEY = "lvtt.clientErrors.v1";

/**
 * A minimal `localStorage`, plus the ability to make it FAIL — which is half of what these
 * tests are for. The queue's contract is that a broken store degrades to "no queue" and never
 * throws into the app, and that's only provable against a store that actually breaks.
 */
function installStorage(impl?: Partial<Storage>): Record<string, string> {
  const data: Record<string, string> = {};
  const store: Storage = {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => void (data[k] = v),
    removeItem: (k: string) => void delete data[k],
    clear: () => void Object.keys(data).forEach((k) => delete data[k]),
    key: (i: number) => Object.keys(data)[i] ?? null,
    get length() {
      return Object.keys(data).length;
    },
    ...impl,
  };
  installGlobal(store);
  return data;
}

/**
 * Install a value as the `localStorage` global and register its teardown.
 *
 * **Install via a descriptor, never a bare `globalThis.localStorage = …`.** The bare form throws
 * `TypeError: Attempted to assign to readonly property` once any sibling test file in the same
 * process registers a DOM realm (`@happy-dom/global-registrator` defines these as accessors), and
 * `bun test` runs a whole shard in ONE process. Teardown restores the CAPTURED descriptor rather
 * than `delete`ing, so a host-provided store survives this file.
 */
let restoreGlobal: () => void = () => {};
function installGlobal(value: Storage | undefined): void {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value, configurable: true, writable: true });
  restoreGlobal = () => {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior);
    else delete (globalThis as Record<string, unknown>).localStorage;
    restoreGlobal = () => {};
  };
}

afterEach(() => restoreGlobal());

const report = (over: Partial<ClientErrorReport> = {}): ClientErrorReport => ({
  capturedAt: 1_760_000_000_000,
  source: "window.onerror",
  message: "boom",
  stack: "Error: boom\n    at f (https://x/assets/app.js:1:2)",
  ...over,
});

describe("queue — round trip", () => {
  beforeEach(() => void installStorage());

  test("an enqueued report reads back", () => {
    enqueue(report());
    expect(readQueue()).toHaveLength(1);
    expect(readQueue()[0]?.message).toBe("boom");
  });

  test("an empty queue clears the key rather than storing '[]'", () => {
    const data = installStorage();
    enqueue(report());
    writeQueue([]);
    expect(data[KEY]).toBeUndefined();
  });
});

describe("queue — the crash-loop defenses", () => {
  beforeEach(() => void installStorage());

  test("an identical repeat error does not accumulate", () => {
    // The scenario: a component throwing on every render. Without dedupe this is one bug
    // repeated until it has evicted every other error from the session.
    for (let i = 0; i < 200; i += 1) enqueue(report());
    expect(readQueue()).toHaveLength(1);
  });

  test("dedupe keeps the FIRST occurrence, so the earliest capture time survives", () => {
    enqueue(report({ capturedAt: 1000 }));
    enqueue(report({ capturedAt: 9999 }));
    expect(readQueue()[0]?.capturedAt).toBe(1000);
  });

  test("errors differing only by stack are treated as distinct bugs", () => {
    enqueue(report({ stack: "Error: boom\n    at alpha (https://x/assets/app.js:1:2)" }));
    enqueue(report({ stack: "Error: boom\n    at beta (https://x/assets/app.js:9:9)" }));
    expect(readQueue()).toHaveLength(2);
  });

  test("at the cap the OLDEST is dropped, so a later crash can still be recorded", () => {
    for (let i = 0; i < CLIENT_ERROR_QUEUE_CAP + 10; i += 1) enqueue(report({ message: `error ${i}` }));
    const queue = readQueue();
    expect(queue).toHaveLength(CLIENT_ERROR_QUEUE_CAP);
    // The most recent survived; the very first did not.
    expect(queue.at(-1)?.message).toBe(`error ${CLIENT_ERROR_QUEUE_CAP + 9}`);
    expect(queue.some((r) => r.message === "error 0")).toBe(false);
  });
});

describe("queue — hostile storage never reaches the app", () => {
  test("corrupt JSON reads as empty instead of throwing", () => {
    const data = installStorage();
    data[KEY] = "{not json at all";
    expect(readQueue()).toEqual([]);
  });

  test("a non-array payload reads as empty", () => {
    const data = installStorage();
    data[KEY] = JSON.stringify({ sneaky: true });
    expect(readQueue()).toEqual([]);
  });

  test("entries of the wrong shape are filtered out, valid siblings kept", () => {
    const data = installStorage();
    data[KEY] = JSON.stringify([{ message: "keep me" }, 42, null, { no: "message" }]);
    expect(readQueue()).toHaveLength(1);
  });

  test("a throwing setItem (quota exceeded) is swallowed", () => {
    installStorage({
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    expect(() => enqueue(report())).not.toThrow();
  });

  test("a throwing getItem (storage blocked) is swallowed", () => {
    installStorage({
      getItem: () => {
        throw new Error("SecurityError");
      },
    });
    expect(readQueue()).toEqual([]);
    expect(() => enqueue(report())).not.toThrow();
  });

  test("localStorage being absent entirely is survivable", () => {
    // Safari private browsing, or a sandboxed iframe.
    installGlobal(undefined);
    expect(readQueue()).toEqual([]);
    expect(() => enqueue(report())).not.toThrow();
  });
});

describe("dropDelivered", () => {
  beforeEach(() => void installStorage());

  test("removes exactly the delivered reports", () => {
    enqueue(report({ message: "a" }));
    enqueue(report({ message: "b" }));
    dropDelivered([report({ message: "a" })]);
    expect(readQueue().map((r) => r.message)).toEqual(["b"]);
  });

  test("a report queued DURING the flush is preserved", () => {
    // The race this guards: clearing the whole queue after a successful POST would silently
    // discard anything captured while that POST was in flight.
    const first = report({ message: "in flight" });
    enqueue(first);
    enqueue(report({ message: "arrived mid-flush" }));
    dropDelivered([first]);
    expect(readQueue().map((r) => r.message)).toEqual(["arrived mid-flush"]);
  });

  test("delivering nothing changes nothing", () => {
    enqueue(report());
    dropDelivered([]);
    expect(readQueue()).toHaveLength(1);
  });
});
