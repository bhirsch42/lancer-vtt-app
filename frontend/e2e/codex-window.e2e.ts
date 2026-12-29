/**
 * Flow — **the CODEX rail page.**
 *
 * `codex-v1` Phase 3 folded ROLODEX.reg and CHART.app into one CODEX surface; `website-shell`
 * re-hosted it as a wide rail page (`decisions/0203`) whose open file rides the path
 * (`/codex/rolodex/<id>`), and 2.6 removed CHART.app (`decisions/0203` point 10). `people-apps`
 * Phase 2 (`decisions/0205`) made the index the page's one list, with a brief beside it, and
 * added the LANCERS section. `CodexApp.flow.test.tsx` and `RolodexApp.flow.test.tsx` prove
 * everything RTL can reach; this flow proves what needs a real router, roster and session.
 *
 * Five things:
 *
 *  1. **One page, one list.** The CODEX strip button opens the page on the brief, exactly ONE
 *     rail panel (asserted by COUNTING it), with no tab strip and no register beside the index.
 *  2. **Deep links land.** `/codex/rolodex/beltran` opens on its record, the desktop-era
 *     `?rolodex=beltran` bookmark redirects there, and a removed CHART link (`/codex/chart/<id>`)
 *     lands on the registry rather than a dead page.
 *  3. **The page folds usably at 520×400.** On a window just big enough to leave the wide page
 *     520px wide and ~400px tall (the old window's declared floor), the tab strip and the pane stay
 *     reachable, with nothing spilling past the panel.
 *  4. **The served-payload integrity assertion** (plan §5 puts this HERE, not in a unit test):
 *     `GET /api/world/codex`, fetched over the real HTTP channel this stack serves, must carry
 *     none of the campaign's withheld content. `packages/domain/src/codex/seedIntegrity.test.ts`
 *     proves the repo SEED is clean; this proves the BYTES that actually reach a browser are —
 *     a genuinely different failure mode (a bad merge in `WorldRooms.boot`, a stray
 *     re-projection in `mountWorldCodex`, anything between the file and the wire).
 *  5. **The LANCERS section against a live roster.** The seeded player-owned pilot lists first
 *     with no file; its owner reads OPEN IN SQUAD, which opens that pilot's sheet in SQUAD, and
 *     EDIT IN PILOT, which lands on its edit page; the GM reads the entry to write and an OPEN IN
 *     PILOT button.
 *
 * **Seeded with the REAL repo file**, not a synthetic fixture — `codex/session-one.codex.json`,
 * the same one `seedIntegrity.test.ts` tripwires — so `beltran`/`rainier` are the campaign's own
 * entries (not stand-ins) and test 4 proves something about the actual served seed, not a
 * fixture standing in for it.
 *
 * **The withheld lists below mirror `seedIntegrity.test.ts`'s hardcoded ones.** That file's
 * constants aren't exported, and this project's constraint is to read from that file rather
 * than edit it — so this is a deliberate, visible transcription (not an independently-derived
 * guess), kept in sync by hand. If that file's lists ever change, update these too. Keyed on
 * the `(entryId, factId)` PAIR, never the bare fact id — `program` exists on both `beltran` and
 * `marie-curie`, so a bare-id check would be wrong in both directions.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { WORLD_CODEX_PATH } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitForAppBoot } from "./harness";
import { seedRoster } from "./seed";
import { loginAsGm, loginAsPlayer, openApp, railPage, stripApp } from "./steps";

const chrome = resolveChrome();

const SEED_PATH = join(import.meta.dir, "../../codex/session-one.codex.json");
const SEED_TEXT = readFileSync(SEED_PATH, "utf8");

/**
 * **A SECOND COPY of the withheld sets — the first is `packages/domain/src/codex/seedIntegrity.test.ts`.**
 * They are duplicated rather than shared because that test's constants aren't exported and
 * `frontend/e2e` doesn't import from `packages/domain`'s test files. The two prove different
 * things: that one checks the repo-versioned seed on disk, this one checks the bytes that
 * actually reach a browser over HTTP.
 *
 * **The duplication has one consequence: a real issuance must update BOTH lists.** When the
 * developer moves a record from the holding file into the served file, deleting its id (or its
 * `(entryId, factId)` pair) from `seedIntegrity.test.ts` alone leaves this flow red — and this
 * flow is not in `bun run test`, so that red surfaces only on the next e2e run, far from the
 * edit that caused it. `codex/README.md`'s "two-file split" section carries the full procedure
 * and names both files.
 */
const WITHHELD_ENTRY_IDS = ["night-guild", "withheld-person-a", "withheld-person-b", "withheld-person-c"] as const;

const WITHHELD_FACT_PAIRS: ReadonlyArray<readonly [entryId: string, factId: string]> = [["example-entry", "example-fact"]];

/** True if any object anywhere in the tree carries a `hidden` key, own or inherited — mirrors `seedIntegrity.test.ts`'s helper of the same name. */
function containsHiddenKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsHiddenKey);
  if (value !== null && typeof value === "object") {
    if ("hidden" in (value as Record<string, unknown>)) return true;
    return Object.values(value as Record<string, unknown>).some(containsHiddenKey);
  }
  return false;
}

describe.skipIf(chrome === null)("CODEX page (codex-v1 Phase 3, website-shell 2.6, people-apps Phase 2)", () => {
  let stack: Stack;

  /** The rail panel — CODEX's page when it is the one open. */
  const codexWindow = (page: Page) => railPage(page);
  const windowTitle = (page: Page) => codexWindow(page).locator(".shell-panel-file");
  const path = (page: Page) => new URL(page.url()).pathname;

  beforeAll(async () => {
    // Explicit budget: `ensureBuilt()` inside `bootStack` blows through bun's 5s default hook
    // timeout on a cold worktree, and surfaces as a misleading "browser closed".
    stack = await bootStack(chrome!, seedRoster(), { codex: SEED_TEXT });
  }, 180000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("1 — the strip opens ONE page on the brief, with the index as its only list", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    const pick = page.getByRole("button", { name: "Select pilot Recon" });
    await waitForAppBoot(pick, "player pilot picker after login");
    await pick.click();
    await waitForAppBoot(stripApp(page, "CODEX"), "player shell CODEX strip button");

    await openApp(page, "CODEX");
    await windowTitle(page).filter({ hasText: "CODEX — CONTACT REGISTRY" }).waitFor({ timeout: 15000 });
    expect(path(page)).toBe("/codex");
    expect(await codexWindow(page).count()).toBe(1);
    // The brief and the index are up (the window for the absences below).
    await codexWindow(page).locator(".rlx-brief").waitFor({ timeout: 15000 });
    const seed = JSON.parse(SEED_TEXT) as { entries: unknown[] };
    // Every served entry plus the seeded lancer (Recon), each once, in the index.
    expect(await codexWindow(page).locator(".rlx-sp-row").count()).toBe(seed.entries.length + 1);
    expect(await codexWindow(page).locator(".gms-tab, .rlx-register, .rlx-reg-row-line").count()).toBe(0);
    expect(await codexWindow(page).getByText("CHART.app").count()).toBe(0);
    expect(await codexWindow(page).locator(".rlx-brief-card").count()).toBeGreaterThan(0);

    await page.close();
  }, 60000);

  test("2 — deep links land: /codex/rolodex/beltran, the old ?rolodex= bookmark, and a removed CHART link", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);

    await page.goto(`${stack.frontendUrl}/codex/rolodex/beltran`, { waitUntil: "domcontentloaded" });
    await waitForAppBoot(codexWindow(page), "GM CODEX page from /codex/rolodex/beltran");
    await codexWindow(page).locator(".rlx-band-title").filter({ hasText: "BELTRAN" }).waitFor({ timeout: 15000 });

    // The desktop-era bookmark redirects to the same page.
    await page.goto(`${stack.frontendUrl}/?rolodex=beltran`, { waitUntil: "domcontentloaded" });
    await waitForAppBoot(codexWindow(page), "GM CODEX page from ?rolodex=beltran");
    await windowTitle(page).filter({ hasText: "CODEX — CONTACT REGISTRY" }).waitFor({ timeout: 15000 });
    await codexWindow(page).locator(".rlx-band-title").filter({ hasText: "BELTRAN" }).waitFor({ timeout: 15000 });
    expect(path(page)).toBe("/codex/rolodex/beltran");

    // CHART was removed: its old link opens the registry.
    await page.goto(`${stack.frontendUrl}/codex/chart/rainier`, { waitUntil: "domcontentloaded" });
    await waitForAppBoot(codexWindow(page), "GM CODEX page from /codex/chart/rainier");
    await windowTitle(page).filter({ hasText: "CODEX — CONTACT REGISTRY" }).waitFor({ timeout: 15000 });
    await codexWindow(page).locator(".rlx-brief").waitFor({ timeout: 15000 });

    await page.close();
  }, 60000);

  test("3 — the page folds usably at 520×400", async () => {
    const page = await stack.newPage();
    // CODEX is a wide page: its width is the window less the strip (68) and COMMS (320), its height
    // the window less the panel header (44). 908×444 leaves it at the old window's 520×400 floor.
    await page.setViewportSize({ width: 908, height: 444 });
    await loginAsGm(page, stack.frontendUrl);
    await page.goto(`${stack.frontendUrl}/codex`, { waitUntil: "domcontentloaded" });
    await waitForAppBoot(codexWindow(page), "GM CODEX page from /codex");
    // Establish the pane before measuring the fold.
    await codexWindow(page).locator(".rlx-brief").waitFor({ timeout: 15000 });

    const card = codexWindow(page);
    const folded = (await card.boundingBox())!;
    expect(folded.width).toBeLessThanOrEqual(522);
    expect(folded.height).toBeLessThanOrEqual(446);

    // Nothing about the fold pushed the PAGE itself into horizontal overflow.
    const pageOverflows = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(pageOverflows).toBe(false);

    // The INDEX toggle stays inside the folded panel's own bounds (nothing spills past the
    // frame), and opening it shows the index over the brief.
    const index = card.getByRole("button", { name: "Toggle the codex index" });
    expect(await index.isVisible()).toBe(true);
    const indexBox = (await index.boundingBox())!;
    expect(indexBox.x).toBeGreaterThanOrEqual(folded.x - 1);
    expect(indexBox.x + indexBox.width).toBeLessThanOrEqual(folded.x + folded.width + 1);
    expect(await card.locator(".rlx-spine").isVisible()).toBe(false);
    await index.click();
    await card.locator(".rlx-spine").waitFor({ state: "visible", timeout: 5000 });

    await page.close();
  }, 60000);

  test("4 — GET /api/world/codex serves no withheld id and no `hidden` key over the real HTTP channel", async () => {
    const res = await fetch(`${stack.frontendUrl}${WORLD_CODEX_PATH}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entries?: Array<{ id?: string; facts?: Array<{ id?: string }> }> };
    const entries = body.entries ?? [];

    // Establish the window: the payload actually carries the campaign's real corpus before any
    // absence check below — an empty/broken response would satisfy every absence for the wrong
    // reason.
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((e) => e.id === "beltran")).toBe(true);

    const entryIds = new Set(entries.map((e) => e.id));
    for (const id of WITHHELD_ENTRY_IDS) {
      expect(entryIds.has(id)).toBe(false);
    }

    for (const [entryId, factId] of WITHHELD_FACT_PAIRS) {
      const entry = entries.find((e) => e.id === entryId);
      // The entry may itself be withheld (and thus absent) — either way the pair must not be
      // reachable in the served payload.
      if (entry === undefined) continue;
      const factIds = (entry.facts ?? []).map((f) => f.id);
      expect(factIds.includes(factId)).toBe(false);
    }

    expect(containsHiddenKey(body)).toBe(false);
  }, 30000);
  test("5 — LANCERS: the seeded pilot lists unfiled; its owner gets OPEN IN SQUAD and EDIT IN PILOT, the GM the entry to write", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    const pick = page.getByRole("button", { name: "Select pilot Recon" });
    await waitForAppBoot(pick, "player pilot picker after login (lancers)");
    await pick.click();
    await openApp(page, "CODEX");
    const panel = codexWindow(page);

    // The section heads the index, and the owner's own pilot is in it with no file.
    const group = panel.locator(".rlx-sp-group").first();
    await group.waitFor({ timeout: 15000 });
    expect(await group.textContent()).toBe("LANCERS · 1");
    const row = panel.locator(".rlx-sp-row--lancer");
    expect(await row.locator(".rlx-sp-name").textContent()).toBe("Recon");
    expect(await row.locator(".rlx-sp-tag").textContent()).toBe("NO FILE");
    await row.click();
    await panel.locator(".rlx-norec-stamp").waitFor({ timeout: 15000 });
    expect(path(page)).toBe("/codex/rolodex/seed-pilot-1");
    expect(await panel.locator(".rlx-norec-gm").count()).toBe(0);
    await panel.getByRole("button", { name: /OPEN IN SQUAD/ }).click();
    await page.waitForURL((url) => url.pathname === "/squad/seed-pilot-1", { timeout: 15000 });
    await railPage(page, "SQUAD —").locator(".squad-col--pilot .unit-sheet-build.is-pilot").waitFor({ timeout: 15000 });
    await page.goBack();
    await panel.getByRole("button", { name: "EDIT IN PILOT ›" }).click();
    await page.waitForURL((url) => url.pathname === "/pilot/seed-pilot-1/edit", { timeout: 15000 });
    await page.close();

    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await gm.goto(`${stack.frontendUrl}/codex/rolodex/seed-pilot-1`, { waitUntil: "domcontentloaded" });
    const gmPanel = codexWindow(gm);
    await waitForAppBoot(gmPanel.locator(".rlx-norec-gm"), "GM's no-record box on /codex/rolodex/seed-pilot-1");
    const skeleton = JSON.parse((await gmPanel.locator(".rlx-norec-gm-code").textContent())!) as { pilot?: string; kind?: string };
    expect(skeleton).toMatchObject({ kind: "person", pilot: "seed-pilot-1" });
    expect(await gmPanel.locator(".rlx-norec-edit").count()).toBe(0);
    await gmPanel.getByRole("button", { name: /OPEN IN PILOT/ }).click();
    await gm.waitForURL((url) => url.pathname === "/pilot/seed-pilot-1", { timeout: 15000 });
    await gm.close();
  }, 60000);
});
