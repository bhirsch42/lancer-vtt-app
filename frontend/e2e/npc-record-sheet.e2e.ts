/**
 * NPC record sheets in the COMPENDIUM archive — the browser tier for `npc-compendium-rendering`
 * Phases 1-3, in one flow.
 *
 * The developer's report was two symptoms on the live app: an NPC class showing a stat array and
 * nothing else (no feature groups, so none of its weapons were reachable), and a v3 feature whose
 * rules text lives in `actions[]` rendering a completely blank body. This drives the real archive
 * and asserts the fixes end to end:
 *
 *   1.6 — the Ace class sheet shows BASE FEATURES / OPTIONAL FEATURES, and a chip NAVIGATES.
 *   2.2/2.3 — Strafe renders its action, with `{speed}` / `{3/4/6}` resolved rather than braced.
 *   3.1 — the Missile Launcher's weapon stat block renders its printed numbers.
 *   3.2 — the T1/T2/T3 toggle moves every one of those numbers, and the stat array shows the
 *         scalar stats that used to be silently dropped.
 *   3.4 — a feature whose ENTIRE content is a deployable renders a body.
 *   Finding 3 — a deprecated tombstone is browsable and badged.
 *
 * **`packs: [npcPack()]` is MANDATORY and is the whole reason this is a separate flow rather than
 * an extension of `compendium.e2e.ts`.** The bundled base packs ship ZERO NPC content
 * (`loadBasePacks`'s own doc comment says so; measured `npc_class` count 0), and `compendium.e2e.ts`
 * boots with no `packs:` seed. Without the seed `buildDetail` returns null and the NPCS browse list
 * is empty, so the flow would die as "the row never appears" — an opaque `waitFor` timeout that
 * reads as a product bug rather than a fixture bug. Measured in a headless pre-flight probe before
 * this flow was written, precisely so the Chrome window went on confirmation rather than discovery.
 *
 * Every string asserted below was verified against real rendered markup in that same probe, so a
 * red here is a product regression, not a selector guess.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitForAppBoot } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp, railPage } from "./steps";

const chrome = resolveChrome();

describe.skipIf(chrome === null)("NPC record sheets — feature groups, actions, weapons, tiers", () => {
  let stack: Stack;
  let page: Awaited<ReturnType<Stack["browser"]["newPage"]>>;

  /**
   * ONE page, one login, one open archive, shared by all three tests.
   *
   * The seed defines a single player slot, so a second `loginAsPlayer` finds its option
   * `aria-disabled` and hangs for 30s on an un-clickable element — and a test that fails before
   * its own `page.close()` holds the slot for every test after it, turning one real failure into
   * three. Logging in once removes that coupling entirely and cuts two SPA boots.
   */
  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), { packs: [npcPack()] });
    page = await stack.browser.newPage();
    // 1440 wide → the COMPENDIUM page is 1440 − 68 (strip) − 320 (COMMS) = 1052px, above the
    // archive's RAIL_FOLD_W (900), so the category rail `browseToNpc` clicks is on screen.
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "COMPENDIUM");
    await waitForAppBoot(page.getByText("COMPENDIUM — OMNINET ARCHIVE"), "COMPENDIUM page mounts");
  }, 120_000);

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Open one record through the omninet query.
   *
   * `exact` matters and is measured, not defensive: `button:has-text("Ace")` is a case-insensitive
   * SUBSTRING match, and the query "ace" also returns Displacer, Aceso Stabilizer, Realspace
   * Breach, Blinkspace Tunneler and Spaceborn EVA — `.first()` lands on Displacer and the flow then
   * fails on an assertion about a record it never opened.
   */
  async function openRecord(query: string, rowName: string | RegExp): Promise<void> {
    await page.locator("#compendium-search").fill(query);
    await page.getByText("QUERYING OMNINET…").waitFor({ timeout: 15000 });
    // Settle race: "QUERYING OMNINET…" appears while the result list is still being built, and
    // clicking there raced the render — measured on the "ace" query, which returns 30+ rows
    // because the omninet matches record IDS too (every `npcf_*_ace` feature). The single-row
    // queries settled fast enough to pass, so this presented as "only the Ace test is broken".
    // Wait for the result COUNT — the app's own "N RECORDS" summary — then for the row itself.
    await page.getByText(/\d+ RECORDS?/).first().waitFor({ timeout: 15000 });
    const row = page.getByRole("button", { name: rowName, exact: typeof rowName === "string" }).first();
    await row.waitFor({ state: "visible", timeout: 15000 });
    await row.click();
  }

  /**
   * Open an NPC record by BROWSING to it — NPCS section → rail category → row.
   *
   * Type-scoped by construction, which the omninet query is not: the archive also ships a PILOT
   * TALENT named "Ace", so `getByRole("button", { name: "Ace", exact: true }).first()` on the
   * search view opens the talent and every NPC assertion after it fails against a record the flow
   * never meant to open. Measured, not guessed — the probe that caught it dumped the sheet and
   * found "PILOT TALENT | Ace". Names are not unique across record types; the rail is.
   */
  async function browseToNpc(rail: "Classes" | "Templates" | "Features", rowName: RegExp): Promise<void> {
    await page.locator("#compendium-search").fill("");
    await page.getByRole("button", { name: /^NPCS/ }).click();
    await page.getByRole("button", { name: new RegExp(`^${rail}`) }).click();
    // A BROWSE row renders name + subtitle, so its accessible name is "Ace STRIKER", not "Ace" —
    // unlike a search-result row, which is name-only. Hence an anchored regex rather than `exact`.
    const row = page.getByRole("button", { name: rowName }).first();
    await row.waitFor({ state: "visible", timeout: 15000 });
    await row.click();
  }

  test("an NPC class sheet carries its feature groups, and the chips navigate", async () => {
    // Browse to the Ace the way a GM would look up an NPC class: NPCS → Classes → Ace.
    await browseToNpc("Classes", /^Ace\b/);
    await page.getByText(/REF · NPC-CLASS \/ NPCC_ACE/).waitFor({ timeout: 15000 });

    // ---- 1.6: the two feature groups render, with real record names on the chips.
    // Before Phase 1 the v3 shredder never reconstructed the class→feature edges, so BOTH of
    // these were absent and none of the Ace's weapons were reachable from its sheet.
    await page.getByText("BASE FEATURES", { exact: true }).waitFor({ timeout: 15000 });
    await page.getByText("OPTIONAL FEATURES", { exact: true }).waitFor({ timeout: 15000 });
    const chips = page.locator(".compendium-hover-link");
    expect(await chips.count()).toBe(8); // 3 base + 5 optional, matching v2's hand-authored lists

    // ---- 3.2: the stat array shows the SCALAR stats that used to be dropped entirely.
    // `npcStatArray` skipped any non-array value; v3 stores tier-invariant stats as scalars, so
    // the Ace's sheet showed 8 of its 14 stats and eight OTHER classes showed no HP at all.
    await page.getByText("STAT ARRAY · TIER 1", { exact: true }).waitFor({ timeout: 15000 });
    const statArray = railPage(page, "COMPENDIUM —");
    for (const stat of ["ARMOR", "HEAT", "SENSORS", "SIZE", "ACTIVATIONS", "HULL"]) {
      expect(await statArray.getByText(stat, { exact: true }).count()).toBeGreaterThan(0);
    }

    // ---- 3.2: the toggle actually re-renders the sheet at another tier. The discriminating
    // number assertions live on the weapon record below (4 Explosive -> 8 Explosive), which is
    // unambiguous text; here the point is that the control drives the class sheet at all.
    await page.getByRole("button", { name: "Tier 3" }).click();
    await page.getByText("STAT ARRAY · TIER 3", { exact: true }).waitFor({ timeout: 15000 });
    // The pressed state follows the selection, so a GM can see which tier they are reading.
    expect(await page.getByRole("button", { name: "Tier 3" }).getAttribute("aria-pressed")).toBe("true");
    expect(await page.getByRole("button", { name: "Tier 1" }).getAttribute("aria-pressed")).toBe("false");
    await page.getByRole("button", { name: "Tier 1" }).click();
    await page.getByText("STAT ARRAY · TIER 1", { exact: true }).waitFor({ timeout: 15000 });

    // ---- 1.6: a chip NAVIGATES to the real feature record. This is the half a unit test cannot
    // make — "the chips navigate" is a claim about the browser, not about `buildDetail`.
    await page.locator('.compendium-hover-link:has-text("Missile Launcher")').first().click();
    await page.getByText(/REF · NPC-FEATURE \/ NPCF_MISSILE_LAUNCHER_ACE/).waitFor({ timeout: 15000 });

    // ---- 3.1: and the record it lands on renders its weapon stat block, not a blank body.
    // This feature has NO `effect` at all — every fact about it is in these fields.
    await page.getByText("MAIN LAUNCHER", { exact: true }).waitFor({ timeout: 15000 });
    await page.getByText("4 Explosive", { exact: true }).waitFor({ timeout: 15000 });
    await page.getByText("Range 10", { exact: true }).waitFor({ timeout: 15000 });
    await page.getByText("Blast 1", { exact: true }).waitFor({ timeout: 15000 });

    // ---- 3.2 again, on a weapon: the tier moves damage and attack bonus, not the range bands.
    await page.getByRole("button", { name: "Tier 3" }).click();
    await page.getByText("8 Explosive", { exact: true }).waitFor({ timeout: 15000 });
    await page.getByText("Range 10", { exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: "Tier 1" }).click();
    await page.getByText("4 Explosive", { exact: true }).waitFor({ timeout: 15000 });

  }, 90_000);

  test("Strafe — the reported blank body — renders its action with tokens resolved", async () => {
    await openRecord("strafe", /^Strafe/);
    await page.getByText(/REF · NPC-FEATURE \/ NPCF_STRAFE_ACE/).waitFor({ timeout: 15000 });

    // ---- 2.2: the action block. v3 moved rules text out of `effect` into `actions[]`, which
    // `buildDetail` never read — this record's body was completely empty.
    await page.getByText("STRAFE", { exact: true }).waitFor({ timeout: 15000 });
    await page.getByText("QUICK", { exact: true }).waitFor({ timeout: 15000 });
    await page.getByText("1/ROUND", { exact: true }).waitFor({ timeout: 15000 });

    // ---- 2.3: the embedded tokens are RESOLVED. `{speed}` reads the Ace's own speed stat and
    // `{3/4/6}` picks the tier — printed raw, a reader sees braces instead of the numbers.
    await page.getByText(/Fly 5 in any direction/).waitFor({ timeout: 15000 });
    await page.getByText(/3 Kinetic damage/).waitFor({ timeout: 15000 });

    // The strongest form of the token assertion: no brace token survives ANYWHERE on the sheet.
    // A partial interpolation would pass the two waits above and still leave braces elsewhere.
    const sheetText = await railPage(page, "COMPENDIUM —").innerText();
    expect(sheetText).not.toMatch(/\{[^{}]*\}/);

    // ---- 3.2: the tier re-reads BOTH token shapes together.
    await page.getByRole("button", { name: "Tier 3" }).click();
    await page.getByText(/Fly 7 in any direction/).waitFor({ timeout: 15000 });
    await page.getByText(/6 Kinetic damage/).waitFor({ timeout: 15000 });

  }, 90_000);

  /**
   * Phase 4.1's three renders. Written without the e2e window (another lane held it) and marked
   * built-to-not-run until it could be verified; confirmed green 2026-09-06 on the first run of a
   * fresh build, MODIFIES navigation included.
   */
  test("4.1 — the class summary, a template caveat, and the MODIFIES cross-link", async () => {
    // `info.terse`: the one-line summary, distinct from flavor/tactics on 32 of 33 classes.
    await browseToNpc("Classes", /^Ace\b/);
    await page.getByText(/REF · NPC-CLASS \/ NPCC_ACE/).waitFor({ timeout: 15000 });
    await page.getByText("Fast and evasive striker that can deal consistent damage.", { exact: true })
      .waitFor({ timeout: 15000 });

    // A template's `caveat` — real rules text that had no home on the sheet before 4.1.
    await browseToNpc("Templates", /^Commander\b/);
    await page.getByText(/REF · NPC-TEMPLATE \/ NPCT_COMMANDER/).waitFor({ timeout: 15000 });
    await page.getByText("CAVEAT", { exact: true }).waitFor({ timeout: 15000 });
    await page.getByText(/do not function/).first().waitFor({ timeout: 15000 });

    // `mod` as a NAVIGABLE cross-link: Chaff Launchers modifies Barrel Roll, and clicking the
    // chip must land on that record. Six of the 38 `mod` records never name their target in
    // prose, so without this chip the relationship is invisible.
    await openRecord("chaff launchers", /^Chaff Launchers/);
    await page.getByText(/REF · NPC-FEATURE \/ NPCF_CHAFF_LAUNCHERS_ACE/).waitFor({ timeout: 15000 });
    await page.getByText("MODIFIES", { exact: true }).waitFor({ timeout: 15000 });
    await page.locator('.compendium-hover-link:has-text("Barrel Roll")').first().click();
    await page.getByText(/REF · NPC-FEATURE \/ NPCF_BARREL_ROLL_ACE/).waitFor({ timeout: 15000 });
  }, 90_000);

  test("a deployable-only feature renders, and a deprecated one is browsable and badged", async () => {
    // ---- 3.4: 13 v3 features have their whole content in `deployables[]` — no effect, no
    // description, no actions, no weapon block — and rendered as completely empty sheets.
    await openRecord("hardlight cover", /^Hardlight Cover System/);
    await page.getByText(/REF · NPC-FEATURE \/ NPCF_HARDLIGHT_COVER_SYSTEM_AEGIS/).waitFor({ timeout: 15000 });
    await page.getByText("HARDLIGHT WALL", { exact: true }).waitFor({ timeout: 15000 });
    // `size_special` is prose ("Line 3") and is the honest size for a wall, which has an extent
    // rather than a footprint — a numeric-only stat reader would drop it.
    await page.getByText("Line 3", { exact: true }).waitFor({ timeout: 15000 });

    // ---- Finding 3 (developer's ruling: show with a marker): a tombstone stays reachable and
    // says plainly that the rule is retired. This record is the canary — it declares no `origin`,
    // so it belongs to no class group and BROWSE IS ITS ONLY ROUTE.
    await openRecord("got your back", /^Got Your Back/);
    await page.getByText(/REF · NPC-FEATURE \/ NPCF_GOT_YOUR_BACK_ARCHER/).waitFor({ timeout: 15000 });
    await page.getByText("DEPRECATED", { exact: true }).waitFor({ timeout: 15000 });
    // Badged AND still explaining where the rule went — suppressing it would have handed a GM
    // meeting this name in an older stat block a blank result with no explanation.
    // The full sentence, not just "Covering Fire" — the search-results row for the Covering Fire
    // trait is still on screen, so the bare name matches two elements.
    await page.getByText(/This ability is now collected in the Covering Fire trait/).waitFor({ timeout: 15000 });

  }, 90_000);
});
