/**
 * The crash-report path end to end, over a REAL HTTP server, with a REAL sourcemap.
 *
 * The unit suites cover the pieces (`clientErrors/*.test.ts`); this covers the thing that no
 * unit test can: that the routes are actually mounted, that a browser-shaped POST reaches the
 * world store, and that what comes back out has been symbolicated. It proves the headline four
 * ways:
 *
 *   1. **A minified stack goes in, an original source position comes out.** The bundle and its
 *      map are produced here by a real bundler, so the mapping is genuine, not a fixture.
 *   2. **The intake takes no credential** — a crash before login must still be reportable.
 *   3. **The review surface does** — reading other players' URLs/user-agents is GM-only.
 *   4. **The record survives a restart**, because it lives in the world folder rather than in
 *      the process.
 *
 * Self-contained (its own Hono app + store, NOT the `backend/src/index` singleton), so it never
 * collides with the other real-server tests over the shared module or `process.env`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLIENT_ERROR_PATH, HOST_KEY_HEADER, type ClientErrorAck, type ClientErrorListResponse } from "@lancer-vtt/shared";
import { FsWorldStore } from "./world/fsStore";
import { mountClientErrorRoutes } from "./clientErrors/routes";
import { clearSourcemapCache, candidateDistDirs } from "./clientErrors/symbolicate";

const HOST_KEY = "test-gm-key";
const MARKER = "integration-crash-marker";
const SOURCE_NAME = "boomSite.ts";

let dir = "";
let worldDir = "";
let distDir = "";
let server: ReturnType<typeof Bun.serve> | undefined;
let base = "";
let markerOriginalLine = 0;
let generated = { line: 0, column: 0 };

/** The stored shape, as this test reads it back off the wire. */
type Record_ = {
  message: string;
  slotId?: string;
  release?: string;
  receivedAt: number;
  frames?: { source?: string; sourceLine?: number; url?: string }[];
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "lvtt-clienterrors-"));
  worldDir = join(dir, "world");
  distDir = join(dir, "dist");
  await mkdir(join(distDir, "assets"), { recursive: true });
  await mkdir(worldDir, { recursive: true });

  const lines = [
    "export function unrelated(): number {",
    "  return 41;",
    "}",
    "",
    "export function boomSite(): never {",
    `  throw new Error("${MARKER}");`,
    "}",
    "",
  ];
  markerOriginalLine = lines.findIndex((l) => l.includes(MARKER)) + 1;
  const srcDir = join(dir, "src");
  await mkdir(srcDir, { recursive: true });
  const entry = join(srcDir, SOURCE_NAME);
  await writeFile(entry, lines.join("\n"), "utf8");

  const built = await Bun.build({
    entrypoints: [entry],
    outdir: join(distDir, "assets"),
    sourcemap: "external",
    minify: true,
    naming: "[dir]/index-TESTHASH.[ext]",
  });
  if (!built.success) throw new Error(`fixture build failed: ${built.logs.map(String).join("; ")}`);

  const outText = await Bun.file(join(distDir, "assets", "index-TESTHASH.js")).text();
  const index = outText.indexOf(MARKER);
  const before = outText.slice(0, index);
  generated = { line: before.split("\n").length, column: index - before.lastIndexOf("\n") };

  clearSourcemapCache();
  const app = new Hono();
  mountClientErrorRoutes(app, {
    store: new FsWorldStore(worldDir),
    distDirs: [distDir],
    hostKey: HOST_KEY,
    release: "deadbeefcafe",
  });
  server = Bun.serve({ port: 0, fetch: app.fetch });
  base = `http://localhost:${server.port}`;
});

afterAll(async () => {
  server?.stop(true);
  await rm(dir, { recursive: true, force: true });
  clearSourcemapCache();
});

const post = (body: unknown) =>
  fetch(`${base}${CLIENT_ERROR_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("POST — the unauthenticated intake", () => {
  test("a browser-shaped report is accepted with NO credential and lands symbolicated", async () => {
    const stack = [
      "Error: something broke",
      `    at boomSite (${base}/assets/index-TESTHASH.js:${generated.line}:${generated.column})`,
    ].join("\n");

    const response = await post({
      reports: [
        {
          capturedAt: Date.now(),
          source: "react",
          message: "Error: something broke",
          stack,
          url: `${base}/`,
          userAgent: "Mozilla/5.0 (integration test)",
          slotId: "pax",
        },
      ],
    });

    expect(response.status).toBe(202);
    expect(((await response.json()) as ClientErrorAck).stored).toBe(1);

    const list = await fetch(`${base}${CLIENT_ERROR_PATH}`, { headers: { [HOST_KEY_HEADER]: HOST_KEY } });
    const records = ((await list.json()) as ClientErrorListResponse).records as Record_[];
    expect(records).toHaveLength(1);

    // THE headline: the wire carried a minified frame; the log holds the original source.
    const resolved = records[0]?.frames?.find((f) => f.source !== undefined);
    expect(resolved?.source).toContain(SOURCE_NAME);
    expect(resolved?.sourceLine).toBe(markerOriginalLine);
    expect(records[0]?.slotId).toBe("pax");
    expect(records[0]?.release).toBe("deadbeefcafe");
  });

  test("a malformed JSON body is refused, not stored", async () => {
    const response = await fetch(`${base}${CLIENT_ERROR_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(response.status).toBe(400);
  });

  test("a valid body carrying only junk reports is still a 2xx, so the client stops retrying", async () => {
    const response = await post({ reports: [{ nope: true }, 42] });
    expect(response.status).toBe(202);
    expect(((await response.json()) as ClientErrorAck).stored).toBe(0);
  });
});

describe("GET — the GM-gated review surface", () => {
  test("no host key is refused", async () => {
    expect((await fetch(`${base}${CLIENT_ERROR_PATH}`)).status).toBe(403);
  });

  test("a wrong host key is refused", async () => {
    const response = await fetch(`${base}${CLIENT_ERROR_PATH}`, { headers: { [HOST_KEY_HEADER]: "not-the-key" } });
    expect(response.status).toBe(403);
  });

  test("?limit bounds the tail", async () => {
    for (let i = 0; i < 5; i += 1) await post({ reports: [{ message: `bounded ${i}` }] });
    const response = await fetch(`${base}${CLIENT_ERROR_PATH}?limit=2`, { headers: { [HOST_KEY_HEADER]: HOST_KEY } });
    const records = ((await response.json()) as ClientErrorListResponse).records as Record_[];
    expect(records).toHaveLength(2);
    // Oldest→newest within the tail, matching how the log reads on disk.
    expect(records.at(-1)?.message).toBe("bounded 4");
  });
});

describe("durability", () => {
  test("records survive a server restart, because they live in the world folder", async () => {
    await post({ reports: [{ message: "written before the restart" }] });

    // The kill/reboot: a brand-new store over the SAME directory, as a restarted process gets.
    const rebooted = new FsWorldStore(worldDir);
    const records = await rebooted.readClientErrors(100);
    expect(records.some((r) => r.message === "written before the restart")).toBe(true);
  });

  test("the log is newline-delimited JSON on disk, one record per line", async () => {
    const text = await Bun.file(join(worldDir, "client-errors.jsonl")).text();
    const lines = text.split("\n").filter((l) => l.trim() !== "");
    expect(lines.length).toBeGreaterThan(1);
    // Every line independently parses — the property that makes a torn write cost one record.
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
  });
});

describe("candidateDistDirs — the deployed layout is the one that matters", () => {
  test("the deployed sibling layout is probed", () => {
    // scripts/deploy.sh puts server.js at /srv/lancer-vtt/server.js and dist at .../dist.
    expect(candidateDistDirs("/srv/lancer-vtt")[0]).toBe("/srv/lancer-vtt/dist");
  });
});
