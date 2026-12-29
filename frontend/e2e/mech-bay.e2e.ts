/**
 * Flow — the MECH page path:
 *   log in as a player → pick the owned pilot → the **mech bay** shows the seeded mech +
 *   a CREATE tile → create a fresh mech (persists on the server) → it opens in MECH.app →
 *   select a frame on the sheet's EDIT mode (persists + materializes the loadout) →
 *   rename the mech (persists) → MAKE ACTIVE → delete it from the hangar (persists).
 *
 * Real assertions read back off the **backend's authoritative roster state** (not just the
 * DOM), exercising the genuine `/ws/roster` round-trip through the browser for the new
 * `create_mech` / `select_frame` / `rename_mech` / `delete_mech` desktop surface.
 *
 * Also covers **chassis-art resolution** at three display sites — the MECH sheet's
 * header art, the player's hangar tile, and the GM's ROSTER.app mech chip. Each site
 * is asserted as a **pair**, in one DOM snapshot:
 *
 *   - **Everest** (the frame this flow picks through the UI). Massif ships only a "NO IMAGE DATA"
 *     placeholder for it, so its vendored PNG is a substitute (Retrograde Minis pixel art, see
 *     `mechArt.ts`'s `MIRRORED_FRAME_IDS` doc); its `<img>` must be present and decoded.
 *   - **Atlas** (a hand-authored control mech, `seedRosterWithArtControl`) has real vendored art,
 *     so its `<img>` must be present AND actually *decoded* (`complete && naturalWidth > 0`).
 *
 * Until 2026-09-25 Everest's art was denylisted and this flow asserted its ABSENCE, with Atlas as
 * the positive control that made the absence mean something. Both are now positive decodes; the
 * Atlas mech stays as a second, licensed-frame case at each site.
 *
 * Screenshots for the human eyeball pass land in `$E2E_SHOT_DIR`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { RosterState } from "@lancer-vtt/domain";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, serverRoster, PLAYER_SLOT } from "./harness";
import { seedRoster } from "./seed";
import { loginAsGm, loginAsPlayer, openApp, waitForImgDecoded, openMechEditor, openHangar, hangarTile, mountRows } from "./steps";

/** The MECH sheet's header art. */
const SHEET_ART = ".unit-sheet-build.is-mech .unit-sheet-art img";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const PILOT = "seed-pilot-1";
const SEED_MECH = "seed-mech-1";
/** The licensed-frame control mech (Atlas — real vendored art). See `seedRosterWithArtControl`. */
const ATLAS_MECH = "seed-mech-atlas-control";
const ATLAS_MECH_NAME = "Bulwark";
const SHOT_DIR = shotDir();
/** The judgeable one: Atlas's real chassis art in the editor FRAME row. */
const EDITOR_ART_SHOT = `${SHOT_DIR}/mech-portrait-editor-frame.png`;
/** Everest in the same row — its vendored substitute art. */
const EDITOR_EVEREST_SHOT = `${SHOT_DIR}/mech-portrait-editor-frame-everest.png`;
const BAY_ART_SHOT = `${SHOT_DIR}/mech-portrait-mech-bay.png`;
const ROSTER_ART_SHOT = `${SHOT_DIR}/mech-portrait-gm-roster.png`;

/**
 * `seedRoster()`'s pilot plus a SECOND, hand-authored mech carrying a **licensed** frame
 * (Atlas) whose vendored chassis art is real.
 *
 * It is the licensed-frame art case at each display site, beside Everest (the only license-free
 * frame, picked through the UI), whose vendored PNG is a substitute for Massif's placeholder.
 *
 * Hand-authored rather than driven through `select_frame` for the reason documented at length
 * in `mech-portrait.e2e.ts`'s `seedRosterWithFramedMech`: the reducer's license gate
 * hard-rejects Atlas for a level-0 pilot, and a rejected seed command fails silently.
 *
 * **What that gives up:** this control mech never touches the reducer, so it contributes no
 * coverage of the license gate or of `select_frame`'s mount materialization, and its shape is
 * only as correct as `MechData`'s type (which `frontend/e2e` does not typecheck). It exists
 * purely as an art-resolution case. Note the flow's MAIN subject — "Mech 1" → Everest — still
 * goes through the real UI and the real reducer, so this file's create/frame/rename/delete
 * coverage is untouched by the workaround; only the added control mech is synthetic.
 */
function seedRosterWithArtControl(): RosterState {
  const roster = seedRoster();
  roster.pilots[PILOT]!.mechs.push({
    id: ATLAS_MECH,
    name: ATLAS_MECH_NAME,
    frameId: "mf_atlas",
    activeLoadoutIndex: 0,
    loadouts: [{ id: "seed-loadout-atlas-control", name: "Primary", mounts: [] }],
  });
  return roster;
}

/**
 * True once the `<img>` at `selector` has actually decoded a real image (not a 404/broken load).
 *
 * Bounded-polls via {@link waitForImgDecoded} rather than reading `complete` the instant the
 * element attaches: the element lands on React's render pass while its bytes are still in flight,
 * and the e2e harness serves `/frames/*` with no `Cache-Control`, so every mount is a fresh fetch.
 * A `false` here still means a genuine decode failure — the poll exhausted its bound.
 */
async function imgDecoded(page: import("playwright-core").Page, selector: string): Promise<boolean> {
  const state = await waitForImgDecoded(page, selector);
  if (!state.complete || state.naturalWidth === 0) {
    // eslint-disable-next-line no-console
    console.log(`[mech-bay] ${selector} never decoded: ${JSON.stringify(state)}`);
  }
  return state.complete && state.naturalWidth > 0;
}

/** The selected pilot's mechs on the authoritative server roster. */
function mechs(stack: Stack) {
  return serverRoster(stack.world).pilots[PILOT]!.mechs;
}

describe.skipIf(chrome === null)("flow — MECH.app (create → frame → rename → delete)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRosterWithArtControl());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("mech bay creates/configures a mech, persisting every step on the server", async () => {
    const page = await stack.browser.newPage();
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();

    // MECH opens on the active mech's sheet; its HANGAR button opens the hangar.
    await openApp(page, "MECH");
    const bay = await openHangar(page);

    // The hangar shows the seeded mechs + the ＋ NEW MECH tile.
    await hangarTile(page, "Mech 1").waitFor({ timeout: 15000 });
    await bay.locator(".hangar-new").waitFor();
    // Two seeded mechs: the frameless "Mech 1" this flow drives, and the Atlas art control.
    expect(mechs(stack).length).toBe(2);
    // The seed mech is active by fallback, so its tile carries the ACTIVE badge.
    await bay.locator(".hangar-tile.is-active", { has: page.locator('button.hangar-open[title="Open Mech 1"]') }).locator(".hangar-badge").waitFor();

    // CREATE: mint a fresh mech. It round-trips to the server and opens its sheet in EDIT.
    await bay.locator(".hangar-new").click();
    await waitFor(() => mechs(stack).length === 3);
    const newMechId = mechs(stack).find((m) => m.id !== SEED_MECH && m.id !== ATLAS_MECH)!.id;

    // The sheet is in EDIT; a frameless mech shows the SELECT FRAME affordance.
    await page.getByRole("button", { name: /SELECT FRAME/ }).waitFor({ timeout: 15000 });
    expect(mechs(stack).find((m) => m.id === newMechId)!.frameId).toBeNull();

    // SELECT FRAME: open the explorer, search Everest (GMS, license-free), pick + add.
    await page.getByRole("button", { name: /SELECT FRAME/ }).click();
    await page.getByLabel("Search SELECT FRAME").fill("everest");
    await page.locator(".be-exp-item", { hasText: "Everest" }).first().click();
    await page.locator(".be-exp-footer button").click();

    // It persists, and the frame materializes the mount layout (a real loadout).
    await waitFor(() => mechs(stack).find((m) => m.id === newMechId)?.frameId != null);
    expect(mechs(stack).find((m) => m.id === newMechId)!.frameId).toContain("everest");
    // The sheet re-renders with the frame's mounts.
    await mountRows(page, 0).first().waitFor({ timeout: 15000 });

    // Everest's header shows its vendored substitute art, decoded (Massif ships only a
    // placeholder for this frame; `mechArt.ts` documents the substitute).
    await page.locator(SHEET_ART).waitFor({ timeout: 15000 });
    expect(await imgDecoded(page, SHEET_ART)).toBe(true);
    await page.screenshot({ path: EDITOR_EVEREST_SHOT, fullPage: false });
    console.log(`[mech-bay] sheet header (Everest substitute art) → ${EDITOR_EVEREST_SHOT}`);

    // RENAME: type a new designation; each keystroke round-trips, the final value persists.
    const nameInput = page.getByLabel("Mech name");
    await nameInput.fill("Wrecker");
    await waitFor(() => mechs(stack).find((m) => m.id === newMechId)?.name === "Wrecker");
    expect(mechs(stack).find((m) => m.id === newMechId)!.name).toBe("Wrecker");
    // The owner is still the verified player slot (server-stamped, not forged).
    expect(serverRoster(stack.world).pilots[PILOT]!.owner).toBe(PLAYER_SLOT);

    // MAKE ACTIVE: the new mech isn't active yet (the seed mech leads); the band activates it → persists.
    expect(serverRoster(stack.world).pilots[PILOT]!.activeMechId ?? SEED_MECH).not.toBe(newMechId);
    await page.locator(".unit-sheet-notactive").getByRole("button", { name: "MAKE ACTIVE" }).click();
    await waitFor(() => serverRoster(stack.world).pilots[PILOT]!.activeMechId === newMechId);
    // The band gives way to the ACTIVE badge.
    await page.locator(".unit-sheet-build.is-mech .unit-sheet-badge", { hasText: "ACTIVE" }).waitFor({ timeout: 15000 });

    // The hangar carries "Wrecker"'s new name + ACTIVE badge by this point. Both tiles decode their
    // chassis art: Wrecker (Everest, the substitute art) and Bulwark (Atlas, a licensed frame).
    await openHangar(page);
    const wreckerTile = '.hangar button.hangar-open[title="Open Wrecker"]';
    const atlasTileArt = `.hangar button.hangar-open[title="Open ${ATLAS_MECH_NAME}"] .hangar-art img`;
    await page.locator(wreckerTile).waitFor({ timeout: 15000 });
    await page.locator(atlasTileArt).waitFor({ timeout: 15000 });
    expect(await imgDecoded(page, atlasTileArt)).toBe(true);
    expect(await imgDecoded(page, `${wreckerTile} .hangar-art img`)).toBe(true);
    await page.screenshot({ path: BAY_ART_SHOT, fullPage: false });
    console.log(`[mech-bay] mech-bay dock-tile art screenshot → ${BAY_ART_SHOT}`);

    // The GM's ROSTER.app mech chip shares the same resolver + `.gms-mechtile`
    // styling as the player's dock tile — a second page, same authoritative roster, same "Wrecker".
    const gmPage = await stack.browser.newPage();
    await loginAsGm(gmPage, stack.frontendUrl);
    await openApp(gmPage, "ROSTER");
    // Same shape as the dock tile above, on the GM's side of the same authoritative roster: both
    // chips decode their chassis art.
    const rosterWreckerChip = 'button[title="Configure Wrecker"]';
    const rosterAtlasChipArt = `button[title="Configure ${ATLAS_MECH_NAME}"] .gms-mechtile-art-img`;
    await gmPage.locator(rosterWreckerChip).waitFor({ timeout: 15000 });
    await gmPage.locator(rosterAtlasChipArt).waitFor({ timeout: 15000 });
    expect(await imgDecoded(gmPage, rosterAtlasChipArt)).toBe(true);
    expect(await imgDecoded(gmPage, `${rosterWreckerChip} .gms-mechtile-art-img`)).toBe(true);
    await gmPage.screenshot({ path: ROSTER_ART_SHOT, fullPage: false });
    console.log(`[mech-bay] gm roster chip art screenshot → ${ROSTER_ART_SHOT}`);
    await gmPage.close();

    // The licensed-frame case at the sheet: open the Atlas mech and confirm the header's chassis art
    // renders AND decodes (`complete && naturalWidth > 0`, so a 404'd <img> can't pass). This is the
    // screenshot a human judges for crop/aspect against Massif's own art.
    await openMechEditor(page, ATLAS_MECH_NAME);
    await page.locator(SHEET_ART).waitFor({ timeout: 15000 });
    expect(await imgDecoded(page, SHEET_ART)).toBe(true);
    await page.screenshot({ path: EDITOR_ART_SHOT, fullPage: false });
    console.log(`[mech-bay] sheet header (Atlas, real art) → ${EDITOR_ART_SHOT}`);

    // DELETE lives on the hangar tile (two-step confirm): the first click arms the prompt, CONFIRM DELETE commits it.
    await openHangar(page);
    await page.locator('.hangar button[aria-label="Delete Wrecker"]').click();
    await page.getByRole("button", { name: "CONFIRM DELETE" }).click();
    // Back to the two seeded mechs (Mech 1 + the Atlas control); only the created one is gone.
    await waitFor(() => mechs(stack).length === 2);
    expect(mechs(stack).some((m) => m.id === newMechId)).toBe(false);
    await page.locator(wreckerTile).waitFor({ state: "detached", timeout: 15000 });

    await page.close();
  }, 30000);
});

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}
