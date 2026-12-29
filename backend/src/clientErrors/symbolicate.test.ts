import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearSourcemapCache, mapPathForUrl, symbolicateStack, candidateDistDirs } from "./symbolicate";

/**
 * The whole value of client error reporting is the difference between
 * `index-B3WV1EK2.js:1:284915` and `crashSite.ts:11`. So this suite does NOT hand-write a
 * sourcemap fixture — a fixture proves only that we can read the map we invented. It runs a
 * **real bundler** (`Bun.build`, minified, external sourcemap — the same shape vite produces),
 * locates a marker in the *generated* output, and asserts the mapping lands back on the right
 * line of the *original* file.
 *
 * If minification, column bases, or the map format ever drift, this goes red.
 */
let dir = "";
let distDir = "";
/** The 1-based line of the marker in the ORIGINAL source — what symbolication must recover. */
let markerOriginalLine = 0;
/** The generated position of the marker in the BUILT bundle — what a browser would report. */
let generated: { line: number; column: number } = { line: 0, column: 0 };

const SOURCE_NAME = "crashSite.ts";
const MARKER = "deliberate-crash-marker";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "lvtt-symbolicate-"));
  const srcDir = join(dir, "src");
  distDir = join(dir, "dist");
  await mkdir(srcDir, { recursive: true });
  await mkdir(join(distDir, "assets"), { recursive: true });

  // Padding lines exist so the answer can't be "line 1" by accident — a mapper that silently
  // returned the first line would pass a one-line fixture.
  const lines = [
    "export function padA(): number {",
    "  return 1;",
    "}",
    "",
    "export function padB(): number {",
    "  return 2;",
    "}",
    "",
    "export function crashSite(): never {",
    "  const label = String(Math.random());",
    `  throw new Error("${MARKER}" + label);`,
    "}",
    "",
  ];
  markerOriginalLine = lines.findIndex((l) => l.includes(MARKER)) + 1;
  const entry = join(srcDir, SOURCE_NAME);
  await writeFile(entry, lines.join("\n"), "utf8");

  const built = await Bun.build({
    entrypoints: [entry],
    outdir: join(distDir, "assets"),
    sourcemap: "external",
    minify: true,
    naming: "[dir]/app.[ext]",
  });
  if (!built.success) throw new Error(`fixture build failed: ${built.logs.map(String).join("; ")}`);

  // Where did the marker end up in the MINIFIED output? That generated (line, column) is
  // exactly what a browser's stack would report, so feeding it back through the mapper is the
  // real round-trip rather than a simulated one.
  const outText = await Bun.file(join(distDir, "assets", "app.js")).text();
  const index = outText.indexOf(MARKER);
  if (index === -1) throw new Error("fixture marker not found in built output");
  const before = outText.slice(0, index);
  const lastNewline = before.lastIndexOf("\n");
  generated = {
    line: before.split("\n").length,
    // Engines report a 1-based column; `index - lastNewline` yields exactly that.
    column: index - lastNewline,
  };
  clearSourcemapCache();
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  clearSourcemapCache();
});

describe("symbolicateStack — real bundler round-trip", () => {
  test("a minified frame resolves back to the original file and line", async () => {
    const stack = `Error: boom\n    at crashSite (https://vtt.example.com/assets/app.js:${generated.line}:${generated.column})`;
    const frames = await symbolicateStack(stack, [distDir]);

    expect(frames).toHaveLength(1);
    const frame = frames[0];
    expect(frame?.source).toContain(SOURCE_NAME);
    expect(frame?.sourceLine).toBe(markerOriginalLine);
    // The padding above the marker is what makes this assertion mean something.
    expect(markerOriginalLine).toBeGreaterThan(1);
  });

  test("the raw frame survives alongside the resolved one", async () => {
    const stack = `    at crashSite (https://vtt.example.com/assets/app.js:${generated.line}:${generated.column})`;
    const frames = await symbolicateStack(stack, [distDir]);
    expect(frames[0]?.url).toBe("https://vtt.example.com/assets/app.js");
    expect(frames[0]?.line).toBe(generated.line);
    expect(frames[0]?.raw).toContain("crashSite");
  });

  test("a frame with no matching map degrades to the raw frame instead of throwing", async () => {
    const stack = "    at whatever (https://vtt.example.com/assets/does-not-exist.js:1:1)";
    const frames = await symbolicateStack(stack, [distDir]);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.source).toBeUndefined();
    expect(frames[0]?.url).toBe("https://vtt.example.com/assets/does-not-exist.js");
  });

  test("an extension/cross-origin frame is kept unresolved, not dropped", async () => {
    const stack = "    at onMessage (chrome-extension://abcdef/content.js:12:3)";
    const frames = await symbolicateStack(stack, [distDir]);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.raw).toContain("chrome-extension");
  });
});

describe("mapPathForUrl — the path-traversal boundary", () => {
  // The URL in a frame arrives from an UNAUTHENTICATED POST body, so this is a real boundary,
  // not a formality: a frame that can steer a file read chooses what the server opens.
  //
  // The guarantee is **containment**, not rejection — and the two inputs below reach it by
  // different routes, which is why both are here. An absolute URL is normalized by `new URL()`
  // (`/assets/../../x.js` collapses to `/x.js`) so it can never escape in the first place; a
  // BARE path skips that parser entirely, and only the explicit `startsWith(base)` check keeps
  // it in. Testing just the URL form would leave the branch that actually needs the check
  // unproven.
  test("an absolute URL with traversal segments stays inside the dist dir", () => {
    const path = mapPathForUrl("https://x.example.com/assets/../../../../etc/passwd.js", "/srv/app/dist");
    expect(path).toBe("/srv/app/dist/etc/passwd.js.map");
    expect(path?.startsWith("/srv/app/dist/")).toBe(true);
  });

  test("a BARE path that would escape is refused outright", () => {
    // No URL parser normalizes this one — `join` resolves the `..` to /srv/etc, outside the
    // dist root, and the containment check is the only thing that catches it.
    expect(mapPathForUrl("/assets/../../etc/passwd.js", "/srv/app/dist")).toBeUndefined();
  });

  test("an encoded traversal is normalized, and still contained", () => {
    const path = mapPathForUrl("https://x.example.com/assets/%2e%2e/%2e%2e/secret.js", "/srv/app/dist");
    expect(path?.startsWith("/srv/app/dist/")).toBe(true);
  });

  test("a non-.js asset is refused", () => {
    expect(mapPathForUrl("https://x.example.com/assets/styles.css", "/srv/app/dist")).toBeUndefined();
  });

  test("an ordinary bundle path resolves under the dist dir", () => {
    const path = mapPathForUrl("https://x.example.com/assets/index-abc.js", "/srv/app/dist");
    expect(path).toBe("/srv/app/dist/assets/index-abc.js.map");
  });

  test("a bare path (no origin) is accepted — some engines report one", () => {
    expect(mapPathForUrl("/assets/index-abc.js", "/srv/app/dist")).toBe("/srv/app/dist/assets/index-abc.js.map");
  });
});

describe("candidateDistDirs", () => {
  test("covers both the deployed and in-repo layouts", () => {
    // Deployed: server.js and dist/ are siblings under /srv/lancer-vtt.
    expect(candidateDistDirs("/srv/lancer-vtt")).toContain("/srv/lancer-vtt/dist");
    // In-repo: the module is backend/src, the build output is frontend/dist.
    expect(candidateDistDirs("/repo/backend/src")).toContain("/repo/frontend/dist");
  });
});
