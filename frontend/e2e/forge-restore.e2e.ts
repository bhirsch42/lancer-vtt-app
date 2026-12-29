/**
 * Flow — FORGE's old links land where FORGE lives now (`decisions/0204`): FORGE is no page of its
 * own, so `/forge/<id>` (the rail page) and `/?forge=<id>` (the desktop era) both redirect, with a
 * replace, to that pilot's PILOT page, where the FORGE key sits while the build is incomplete.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { RECON_ID, seedForgeRoster } from "./seed-forge";
import { buildSheet, loginAsPlayer } from "./steps";

const chrome = resolveChrome();

describe.skipIf(chrome === null)("forge-restore — old FORGE links redirect to the pilot's PILOT page", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedForgeRoster().state);
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  test("/forge/<id> and /?forge=<id> land on /pilot/<id> with the FORGE key, replacing the old entry", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1280, height: 820 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await page.locator(".shell-strip").waitFor({ timeout: 15000 });
    const landed = new URL(page.url()).pathname;

    for (const old of [`/forge/${RECON_ID}`, `/?forge=${RECON_ID}`]) {
      await page.goto(`${stack.frontendUrl}${old}`, { waitUntil: "domcontentloaded" });
      await waitFor(() => new URL(page.url()).pathname === `/pilot/${RECON_ID}`, `${old} redirects to the PILOT page`);
      await buildSheet(page, "pilot").waitFor({ timeout: 15000 });
      await page.locator(".forge-key").waitFor({ timeout: 15000 });
      // The redirect replaced the old entry: Back returns to the page before it, not to the old link.
      await page.goBack({ waitUntil: "domcontentloaded" });
      await waitFor(() => new URL(page.url()).pathname === landed, `Back from ${old}'s redirect skips the old link`);
    }

    await page.close();
  }, 45000);
});
