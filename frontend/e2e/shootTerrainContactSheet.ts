#!/usr/bin/env bun
/**
 * Screenshot the dev-only terrain art contact sheet (`frontend/terrain-contact-sheet.html`,
 * `projects/terrain-tile-art.md` 3.5) with headless system Chrome.
 *
 *   bun frontend/e2e/shootTerrainContactSheet.ts <out-dir> [port]
 *
 * Starts the Vite dev server on `port` (default 5790), waits for the sheet to finish painting,
 * prints any page errors and each board's cold build time, and writes one JPEG per tile row, the
 * grounds, and landing-zone at 1× and 2×. Exits non-zero on a page error. Not a flow (no `.e2e.ts`
 * suffix, so no runner picks it up). Launches Chrome, so take the e2e token first when other lanes
 * share the machine.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { resolveChrome } from "./harness";

const outDir = process.argv[2];
if (!outDir) {
  console.error("usage: bun frontend/e2e/shootTerrainContactSheet.ts <out-dir> [port]");
  process.exit(2);
}
const port = Number(process.argv[3] ?? 5790);
mkdirSync(outDir, { recursive: true });

const frontend = join(import.meta.dir, "..");
const vite = Bun.spawn(["bunx", "vite", "--port", String(port), "--strictPort"], { cwd: frontend, stdout: "pipe", stderr: "inherit" });
const url = `http://localhost:${port}/terrain-contact-sheet.html`;

async function waitForServer(): Promise<void> {
  for (let k = 0; k < 150; k++) {
    const up = await fetch(url).then(
      (r) => r.ok,
      () => false,
    );
    if (up) return;
    await Bun.sleep(200);
  }
  throw new Error(`vite did not serve ${url}`);
}

type SheetStatus = { ready: boolean; errors: string[]; buildMs: Record<string, number> };

let failed = false;
const exe = resolveChrome();
if (!exe) throw new Error("no Chrome found");
await waitForServer();
const browser = await chromium.launch({ executablePath: exe, headless: true });
const page = await browser.newPage({ viewport: { width: 1900, height: 1200 }, deviceScaleFactor: 1 });
page.on("pageerror", (e) => {
  failed = true;
  console.error(`pageerror: ${e.message}`);
});
page.on("console", (m) => {
  if (m.type() === "error") {
    failed = true;
    console.error(`console error: ${m.text()}`);
  }
});
await page.goto(url);
await page.waitForFunction(() => (window as unknown as { __terrainSheet?: SheetStatus }).__terrainSheet?.ready === true, null, { timeout: 180_000 });
const status = await page.evaluate(() => (window as unknown as { __terrainSheet: SheetStatus }).__terrainSheet);
for (const e of status.errors) {
  failed = true;
  console.error(`sheet error: ${e}`);
}
for (const [name, ms] of Object.entries(status.buildMs)) console.log(`${name.padEnd(36)} ${ms.toFixed(0)} ms`);

const shots = await page.evaluate(() => [...document.querySelectorAll(".row[id], #landing-zone, #landing-zone-2x")].map((e) => e.id));
for (const id of shots) await page.locator(`[id="${id}"]`).screenshot({ path: join(outDir, `${id}.jpg`), type: "jpeg", quality: 86 });
console.log(`${shots.length} shots -> ${outDir}`);
await browser.close();
vite.kill();
process.exit(failed ? 1 : 0);
