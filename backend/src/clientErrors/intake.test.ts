import { describe, expect, test } from "bun:test";
import { CLIENT_ERROR_BATCH_CAP, CLIENT_ERROR_FIELD_CAP } from "@lancer-vtt/shared";
import { InMemoryWorldStore } from "../world/memoryStore";
import { acceptClientErrors, describeRecord, normalizeBatch, normalizeReport } from "./intake";

const NOW = 1_760_000_000_000;

/**
 * The endpoint behind this module is **unauthenticated**, so every test here feeds it something
 * a well-behaved client would never send. The failure that matters is not a bogus report (those
 * only mislead us) — it's an unbounded or malformed write reaching the world folder.
 */
describe("normalizeReport — untrusted input", () => {
  test("a report with no message is rejected outright", () => {
    expect(normalizeReport({ source: "react" }, NOW)).toBeUndefined();
    expect(normalizeReport({ message: "   " }, NOW)).toBeUndefined();
  });

  test("non-object bodies are rejected", () => {
    for (const junk of [undefined, null, 42, "a string", []]) {
      expect(normalizeReport(junk, NOW)).toBeUndefined();
    }
  });

  test("an unknown source falls back rather than being stored verbatim", () => {
    const report = normalizeReport({ message: "x", source: "'; DROP TABLE --" }, NOW);
    expect(report?.source).toBe("window.onerror");
  });

  test("oversized fields are truncated to the shared cap", () => {
    const report = normalizeReport({ message: "m", stack: "x".repeat(CLIENT_ERROR_FIELD_CAP * 3) }, NOW);
    expect(report?.stack?.length).toBe(CLIENT_ERROR_FIELD_CAP);
  });

  test("wrong-typed fields are dropped, not coerced", () => {
    const report = normalizeReport({ message: "m", stack: { evil: true }, slotId: 42 }, NOW);
    expect(report?.stack).toBeUndefined();
    expect(report?.slotId).toBeUndefined();
  });

  test("a nonsense clock falls back to server time, so the log still sorts", () => {
    // A far-future stamp would otherwise sort forever at the end of the log.
    expect(normalizeReport({ message: "m", capturedAt: 9e15 }, NOW)?.capturedAt).toBe(NOW);
    expect(normalizeReport({ message: "m", capturedAt: -1 }, NOW)?.capturedAt).toBe(NOW);
    expect(normalizeReport({ message: "m", capturedAt: Number.NaN }, NOW)?.capturedAt).toBe(NOW);
  });

  test("a plausible client clock is preserved — an offline report keeps its real time", () => {
    const earlier = NOW - 3_600_000;
    expect(normalizeReport({ message: "m", capturedAt: earlier }, NOW)?.capturedAt).toBe(earlier);
  });
});

describe("normalizeBatch", () => {
  test("caps the batch, so one POST cannot write unbounded records", () => {
    const reports = Array.from({ length: CLIENT_ERROR_BATCH_CAP * 5 }, (_, i) => ({ message: `e${i}` }));
    expect(normalizeBatch({ reports }, NOW)).toHaveLength(CLIENT_ERROR_BATCH_CAP);
  });

  test("a malformed body yields nothing instead of throwing", () => {
    for (const junk of [undefined, null, {}, { reports: "nope" }, 7]) {
      expect(normalizeBatch(junk, NOW)).toEqual([]);
    }
  });

  test("invalid reports are skipped without discarding the valid ones beside them", () => {
    const batch = { reports: [{ message: "good" }, { nope: true }, { message: "also good" }] };
    expect(normalizeBatch(batch, NOW).map((r) => r.message)).toEqual(["good", "also good"]);
  });
});

describe("acceptClientErrors", () => {
  test("stores normalized records and reports how many landed", async () => {
    const store = new InMemoryWorldStore();
    const stored = await acceptClientErrors(
      { reports: [{ message: "boom", source: "react", capturedAt: NOW }] },
      { store, distDirs: [], release: "abc123", now: () => NOW },
    );
    expect(stored).toBe(1);

    const records = await store.readClientErrors(10);
    expect(records).toHaveLength(1);
    expect(records[0]?.message).toBe("boom");
    expect(records[0]?.receivedAt).toBe(NOW);
    expect(records[0]?.release).toBe("abc123");
  });

  test("a report with no stack stores no frames rather than an empty array", async () => {
    const store = new InMemoryWorldStore();
    await acceptClientErrors({ reports: [{ message: "no stack here" }] }, { store, distDirs: [], now: () => NOW });
    expect((await store.readClientErrors(1))[0]?.frames).toBeUndefined();
  });

  test("a stack with no resolvable map still stores its parsed frames", async () => {
    // The degrade path: unsymbolicated frames are worth keeping — this is what a dev-mode or
    // post-deploy report looks like, and it is still the difference between a lead and nothing.
    const store = new InMemoryWorldStore();
    await acceptClientErrors(
      { reports: [{ message: "boom", stack: "Error: boom\n    at f (https://x.example.com/assets/gone.js:1:2)" }] },
      { store, distDirs: ["/nonexistent"], now: () => NOW },
    );
    const frames = (await store.readClientErrors(1))[0]?.frames;
    expect(frames).toHaveLength(1);
    expect(frames?.[0]?.source).toBeUndefined();
    expect(frames?.[0]?.url).toBe("https://x.example.com/assets/gone.js");
  });

  test("a garbage body is accepted as zero records rather than throwing", async () => {
    const store = new InMemoryWorldStore();
    expect(await acceptClientErrors("not even an object", { store, distDirs: [], now: () => NOW })).toBe(0);
  });

  test("a failing store does not abort the rest of the batch", async () => {
    // The subsystem exists to preserve evidence; one bad append must not lose the others.
    const store = new InMemoryWorldStore();
    let calls = 0;
    const flaky = {
      ...store,
      appendClientError: async (record: Parameters<InMemoryWorldStore["appendClientError"]>[0]) => {
        calls += 1;
        if (calls === 1) throw new Error("disk hiccup");
        await store.appendClientError(record);
      },
      readClientErrors: (limit: number) => store.readClientErrors(limit),
    } as unknown as InMemoryWorldStore;

    const stored = await acceptClientErrors(
      { reports: [{ message: "first" }, { message: "second" }] },
      { store: flaky, distDirs: [], now: () => NOW },
    );
    expect(stored).toBe(1);
    expect((await store.readClientErrors(10))[0]?.message).toBe("second");
  });

  test("onRecord fires once per stored record", async () => {
    const store = new InMemoryWorldStore();
    const seen: string[] = [];
    await acceptClientErrors(
      { reports: [{ message: "a" }, { message: "b" }] },
      { store, distDirs: [], now: () => NOW, onRecord: (r) => seen.push(r.message) },
    );
    expect(seen).toEqual(["a", "b"]);
  });
});

describe("describeRecord", () => {
  test("names the first SYMBOLICATED frame, not the minified one", () => {
    const line = describeRecord({
      capturedAt: NOW,
      receivedAt: NOW,
      source: "react",
      message: "TypeError: x is not a function",
      slotId: "pax",
      frames: [
        { raw: "at a (bundle.js:1:1)" },
        { raw: "at b (bundle.js:1:2)", source: "src/routes/home/PlayerHome.tsx", sourceLine: 212 },
      ],
    });
    expect(line).toContain("pax");
    expect(line).toContain("src/routes/home/PlayerHome.tsx:212");
  });

  test("an anonymous, unsymbolicated report still renders a useful line", () => {
    const line = describeRecord({ capturedAt: NOW, receivedAt: NOW, source: "window.onerror", message: "boom" });
    expect(line).toContain("anonymous");
    expect(line).toContain("boom");
  });
});
