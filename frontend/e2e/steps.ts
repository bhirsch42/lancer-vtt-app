/**
 * Reusable browser steps shared across the flow files — driving the REAL UI the way
 * a user would (clicking the Radix slot dropdown, typing, selecting native options),
 * never reaching past the rendered surface.
 */
import type { Locator, Page } from "playwright-core";
import { closedBecause, E2E_GAME_NAME, GM_TOKEN, PLAYER_TOKEN, waitFor, waitForAppBoot, type Stack } from "./harness";
import { hostKeyKey, tokenKey } from "../src/lib/game/sessionKeys";

/** The slice of a booted stack the table-scene steps need: the Game room and the SPA's URL. */
export type SceneStack = Pick<Stack, "frontendUrl"> & { world: { game: Pick<Stack["world"]["game"], "applyGameCommand" | "state"> } };

/**
 * Put an encounter on the table: the GM's *Put on table* (`set_table_scene`), applied server-side
 * the way `lvtt game set-table-scene <id>` does. Every client's stage then mounts COMBAT.app on it
 * (`decisions/0203`: there is no `/combat` route; a fight is on screen because the GM shows it).
 * A no-op when the encounter is already on the table.
 */
export async function showEncounter(stack: Pick<SceneStack, "world">, encounterId: string): Promise<void> {
  const table = stack.world.game.state.tableScene;
  if (table.kind === "encounter" && table.encounterId === encounterId) return;
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId } }, "gm");
}

/**
 * {@link showEncounter}, then load the shell at `/` and wait for its stage, first picking the
 * player's first owned pilot if the shell is behind the pilot picker (a player who owns pilots
 * picks one before seeing the shell; one who owns none sees a fight on the table pilotless; the GM
 * never sees the picker). It does not wait for the board: the flow waits for what it needs.
 */
export async function gotoStage(page: Page, stack: SceneStack, encounterId: string): Promise<void> {
  await showEncounter(stack, encounterId);
  await page.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });
  const stage = page.locator(".shell-stage");
  const picker = page.getByRole("heading", { name: "SELECT PILOT" });
  await waitForAppBoot(stage.or(picker), `the stage for ${encounterId} (or the pilot picker)`);
  if (await stage.isVisible()) return;
  await page.getByRole("button", { name: /^Select pilot / }).first().click();
  await stage.waitFor({ timeout: 15000 });
}

/** Put the table back on the narrative scene (server-side), the reverse of {@link showEncounter}. */
export async function showNarrative(stack: Pick<SceneStack, "world">): Promise<void> {
  if (stack.world.game.state.tableScene.kind === "narrative") return;
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "narrative" } }, "gm");
}

/**
 * Open an encounter's board on an already-logged-in page: {@link showEncounter}, load the shell at
 * `/`, and wait for the board on the stage — the `.combat-stage-wrap` under {@link waitForAppBoot}'s
 * shared bound, then (with `boardDebug`, passing the object form of `encounter`) the
 * `window.__combatBoardDebug` hook a flow reads cell pixels from, then `settleMs` for the one-time
 * board centring (`CombatStage.tsx`'s `centered.current` freeze) to land before any pixel math.
 * Pass `settleMs: 0` when the flow waits for a stable camera itself.
 *
 * The table scene is shared: every client on the stack sees the encounter, players included.
 * Flows with a different notion of "open" (log in first, wait on a room title or the PLAY turn
 * HUD) keep their own differently-named helper; `sharedFlowHelpers.pin.test.ts` pins that no flow
 * redefines this one.
 */
export async function openCombat(
  page: Page,
  stack: SceneStack,
  encounter: string | { encounterId: string; boardDebug?: boolean; settleMs?: number },
): Promise<void> {
  const { encounterId, boardDebug = false, settleMs = 150 } = typeof encounter === "string" ? { encounterId: encounter } : encounter;
  await gotoStage(page, stack, encounterId);
  await waitForAppBoot(page.locator(".combat-stage-wrap"), `combat board for ${encounterId}`);
  if (boardDebug) await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
  if (settleMs > 0) await page.waitForTimeout(settleMs);
}

/**
 * Log in as the seeded player slot through the real `/login` card: open the Radix
 * slot dropdown, pick the player slot, submit. Returns once authentication lands
 * (the login card is gone and the post-login surface has rendered).
 */
export async function loginAsPlayer(page: Page, frontendUrl: string, slotName = "Pilot One"): Promise<void> {
  await page.goto(`${frontendUrl}/login`, { waitUntil: "domcontentloaded" });
  // The slot list loads from GET /api/game/slots, then the dropdown enables.
  const trigger = page.locator('[aria-label="Pilot slot"]');
  await trigger.waitFor({ state: "visible", timeout: 15000 });
  // Wait for the slot list to populate (the trigger shows "Select a slot" once loaded).
  await page.locator('[aria-label="Pilot slot"]:not([disabled])').waitFor({ timeout: 15000 });
  await trigger.click();
  // Radix Select renders options in a portal as [role=option].
  await page.locator('[role="option"]', { hasText: slotName }).click();
  await page.getByRole("button", { name: "Join" }).click();
  // Auth lands → the pilot picker ("SELECT PILOT"), or the desktop if a pilot is auto-selected.
  // Wait for the login card to vanish.
  await page.getByText("Linking to omninet…").waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
}

/**
 * Log in as the **GM** through the real `/login` card's "Game Master" tab: enter the host key
 * (the seeded world's is `"gm"`) and submit. The GM lands on the shell; a fight is on its stage
 * once the table shows the encounter ({@link showEncounter} / {@link openCombat}).
 */
export async function loginAsGm(page: Page, frontendUrl: string, hostKey = "gm"): Promise<void> {
  await page.goto(`${frontendUrl}/login`, { waitUntil: "domcontentloaded" });
  // The login card loads its slot list, then the tabs render. Switch to the GM tab.
  await page.getByRole("tab", { name: "Game Master" }).click();
  const field = page.getByPlaceholder("GM host key");
  await field.waitFor({ state: "visible", timeout: 15000 });
  await field.fill(hostKey);
  await page.getByRole("button", { name: "Sign in as GM" }).click();
  await page.getByText("Connecting…").waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
}

/**
 * Sign `page` in as the seeded GM or player without the `/login` card: an init script seeds the
 * slot's reclaim token (and the GM's host key) into localStorage before the app's first script
 * runs, so the page's next navigation reclaims the session the way a reload after {@link loginAsGm}
 * does. It skips one SPA boot and the login round trip (~0.3 s a page). Call it before the page's
 * first `goto`. A flow that proves the login card itself keeps {@link loginAsGm} / {@link loginAsPlayer}.
 *
 * The keys are the app's own (`src/lib/game/sessionKeys.ts`). If the reclaim fails anyway, the app
 * sends the page to `/login`; that closes the page, so the flow's next step fails at once instead of
 * waiting out a board-boot bound, and {@link waitForAppBoot} reports why. So a page signed in this way must not visit
 * `/login` on purpose.
 */
export async function signInWithToken(page: Page, role: "gm" | "player"): Promise<void> {
  const seed = {
    tokenKey: tokenKey(E2E_GAME_NAME),
    token: role === "gm" ? GM_TOKEN : PLAYER_TOKEN,
    hostKeyKey: hostKeyKey(E2E_GAME_NAME),
    hostKey: role === "gm" ? "gm" : null,
  };
  // Seed only an empty store: a reload keeps whatever token the app itself stored since.
  await page.addInitScript((s) => {
    if (localStorage.getItem(s.tokenKey) !== null) return;
    localStorage.setItem(s.tokenKey, s.token);
    if (s.hostKey !== null) localStorage.setItem(s.hostKeyKey, s.hostKey);
  }, seed);
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame() || new URL(frame.url()).pathname !== "/login") return;
    closedBecause.set(page, `signInWithToken(${role}): the seeded token did not reclaim a session, and the app sent the page to /login`);
    void page.close();
  });
}

/**
 * Wait for the live fight on this client's stage: COMBAT.app mounts there once the GM's table scene
 * (an encounter, {@link showEncounter}) reaches the client on the `game_change` broadcast. Players
 * never navigate into a fight (`decisions/0203` point 2), so this only waits.
 */
export async function joinLiveCombat(page: Page, timeoutMs = 15000): Promise<void> {
  await page.locator(".shell-stage .combat-stage-wrap").waitFor({ state: "visible", timeout: timeoutMs });
}

/** The strip label of each shell app (`frontend/src/routes/home/shell/RailPanel.tsx`'s `STRIP_APPS`). */
export type ShellApp =
  | "ENCOUNTERS"
  | "ROSTER"
  | "SETTINGS"
  | "DIRECTOR"
  | "PILOT"
  | "MECH"
  | "SQUAD"
  | "DICE"
  | "COMPENDIUM"
  | "CODEX"
  | "CHEATSHEET";

/**
 * The shell's rail panel — the one page on screen (`decisions/0203`). With `title`, only a panel
 * whose header names it (`"COMPENDIUM.app"`, `"PILOT.app — REAPER"`, a substring match).
 */
export function railPage(page: Page, title?: string): Locator {
  // The page's own frame, not the persistent `.shell-panel`: during a swap the outgoing page sits in
  // the same panel for its exit, and a locator scoped to the panel would match in both pages.
  const frame = page.locator(".shell-panel-frame");
  return title === undefined ? frame : frame.filter({ has: page.locator(".shell-panel-file", { hasText: title }) });
}

/**
 * A strip button, by its app. The button's accessible name is "<Name> — <subtitle>"
 * (`shell/stripApps.ts`), so this keys on its `data-app` id instead of the copy.
 */
export function stripApp(page: Page, app: ShellApp): Locator {
  return page.locator(`.shell-strip .shell-app[data-app="${app.toLowerCase()}"]`);
}

/**
 * Open an app's rail page from the icon strip the way a user does, and wait for its panel. A strip
 * button toggles: pressing the app whose page is already open closes it, so this presses only
 * when that page isn't the one showing. Returns the panel.
 */
export async function openApp(page: Page, app: ShellApp, timeoutMs = 15000): Promise<Locator> {
  const button = stripApp(page, app);
  await button.waitFor({ state: "visible", timeout: timeoutMs });
  if ((await button.getAttribute("aria-current")) !== "page") await button.click();
  const panel = railPage(page);
  await panel.waitFor({ state: "visible", timeout: timeoutMs });
  return panel;
}

/** Close the open rail page with its ✕ and wait for the panel to go. */
export async function closeRailPage(page: Page): Promise<void> {
  await railPage(page).getByRole("button", { name: "Close page" }).click();
  await railPage(page).waitFor({ state: "detached", timeout: 8000 });
}

/** The MECH or PILOT page's sheet (the unit sheet's BUILD posture, `decisions/0206`). */
export function buildSheet(page: Page, kind: "mech" | "pilot"): Locator {
  return page.locator(`.unit-sheet-build.is-${kind}`);
}

/**
 * One composed mount's rows on the MECH sheet: its slots (`data-row="<mount>:<slot>"`) and their mod
 * sub-rows. In EDIT mode each row carries its controls (＋ EQUIP, SWAP, ✕, LOCKED, RESERVED).
 */
export function mountRows(page: Page, mountIdx: number): Locator {
  return buildSheet(page, "mech").locator(`.unit-sheet-lrow[data-row^="${mountIdx}:"]`);
}

/** The MECH page's hangar (`MechHangar.tsx`): the pilot's mechs as tiles and ＋ NEW MECH. */
export function hangar(page: Page): Locator {
  return page.locator(".hangar");
}

/** A hangar tile's open button, by the mech's name. */
export function hangarTile(page: Page, mechName: string): Locator {
  return hangar(page).locator(`button.hangar-open[title="Open ${mechName}"]`);
}

/** From an open MECH page, reach the hangar: the sheet's `HANGAR · N MECH` button, unless the page already is the hangar. */
export async function openHangar(page: Page): Promise<Locator> {
  const sheetOrHangar = page.locator(".unit-sheet-build.is-mech, .hangar").first();
  await sheetOrHangar.waitFor({ timeout: 15000 });
  if ((await hangar(page).count()) === 0) {
    await buildSheet(page, "mech").getByRole("button", { name: /^HANGAR · / }).click();
  }
  await hangar(page).waitFor({ timeout: 15000 });
  return hangar(page);
}

/**
 * Open a mech's editor from an open MECH page: the hangar, the mech's tile, then the sheet's EDIT.
 * Waits for the sheet to name `mechName` first, so EDIT is never pressed on the previously shown mech.
 */
export async function openMechEditor(page: Page, mechName: string): Promise<void> {
  await openHangar(page);
  await hangarTile(page, mechName).click({ timeout: 15000 });
  const sheet = buildSheet(page, "mech");
  await sheet.locator(".unit-sheet-name", { hasText: new RegExp(`^${mechName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }).waitFor({ timeout: 15000 });
  await sheet.getByRole("button", { name: "EDIT", exact: true }).click();
  await sheet.locator(".unit-sheet-editbar").waitFor({ timeout: 15000 });
}

/** Open the PILOT page from the strip and turn its sheet's EDIT on. */
export async function openPilotEditor(page: Page): Promise<void> {
  await openApp(page, "PILOT");
  const sheet = buildSheet(page, "pilot");
  await sheet.getByRole("button", { name: "EDIT", exact: true }).click({ timeout: 15000 });
  await sheet.locator(".unit-sheet-editbar").waitFor({ timeout: 15000 });
}

/** The build line under a sheet's EDITING bar: `n UNSPENT`, `n INVALID` or `BUILD COMPLETE`. */
export function buildLine(page: Page, kind: "mech" | "pilot"): Locator {
  return buildSheet(page, kind).locator(".unit-sheet-buildbar");
}

/**
 * In an open `CompendiumExplorer` titled `title` (`ADD LICENSE`, `SWAP · MAIN`), search `query`,
 * select the first row containing `rowText`, and press its ADD button. Waits for the explorer to close.
 */
export async function explorerAdd(page: Page, title: string, match: { query: string; rowText: string }): Promise<void> {
  await page.getByLabel(`Search ${title}`).fill(match.query);
  await page.locator(".be-exp-item", { hasText: match.rowText }).first().click();
  await page.locator(".be-exp-footer button").click();
  await page.locator(".be-exp").waitFor({ state: "detached", timeout: 10000 });
}

/** The always-on COMMS column. */
export function commsColumn(page: Page): Locator {
  return page.locator(".shell-comms");
}

/** COMMS's feed filter labels, in menu order (`commsFilter.ts` `FEED_FILTER_OPTIONS`). */
export type FeedOption = "Messages" | "Dice rolls" | "Combat results" | "Activity log";

/** The feed filter icon in the COMMS header. */
export function feedFilterIcon(page: Page): Locator {
  return commsColumn(page).locator(".comms-filter-toggle");
}

/** Open the feed filter menu (a no-op when it is already open) and return it. */
export async function openFeedFilter(page: Page): Promise<Locator> {
  const menu = commsColumn(page).getByRole("menu");
  if (!(await menu.isVisible())) await feedFilterIcon(page).click();
  await menu.waitFor({ timeout: 5000 });
  return menu;
}

/** One checkbox row of the feed filter menu; opens the menu first. */
export async function feedOption(page: Page, label: FeedOption): Promise<Locator> {
  const menu = await openFeedFilter(page);
  return menu.getByRole("menuitemcheckbox", { name: label, exact: true });
}

/** Wait for the pilot picker surface ("SELECT PILOT") to be visible. */
export async function awaitPicker(page: Page): Promise<void> {
  await page.getByRole("heading", { name: "SELECT PILOT" }).waitFor({ timeout: 15000 });
}

/** Click the increment button inside the editor row whose label text matches. */
export async function incrementRow(page: Page, rowLabel: string): Promise<void> {
  // The HASE rows are <div> with the skill name + a Stepper whose "+" is aria-label="increment".
  const row = page.locator("div", { hasText: rowLabel }).filter({
    has: page.locator('button[aria-label="increment"]'),
  }).last();
  await row.locator('button[aria-label="increment"]').click();
}

/** What an `<img>` looks like at the moment {@link waitForImgDecoded} stopped polling. */
export type ImgDecodeState = {
  /** Chrome's own "load attempt finished" flag. */
  complete: boolean;
  /** Non-zero ONLY when real pixels decoded — a 404 or a broken file leaves this at 0. */
  naturalWidth: number;
  /** The URL Chrome actually fetched (`""` until the request resolves) — names the 404 for you. */
  currentSrc: string;
  /** Set when the `<img>` left the DOM mid-poll, which for an `AvatarImage` means `onError` fired
   *  and swapped in the text fallback. A decode failure wearing a "selector not found" costume. */
  detached: boolean;
};

/**
 * Poll an `<img>` until it has genuinely decoded (`complete && naturalWidth > 0`), then hand the
 * caller the final reading to assert on. **Never asserts itself** — a helper that swallowed the
 * verdict would turn every art proof into a hollow negative, so the flow keeps its own visible
 * `expect`, and the returned state is what makes a failure legible instead of opaque.
 *
 * **Why polling and not a bare read.** The `<img>` attaches on React's render pass, which is what
 * `locator.waitFor()` resolves on — the bytes are still in flight at that instant. It is tempting
 * to think the boot precache (`src/lib/assetPrecache.ts`, which pulls all 35 `/frames/*.png` right
 * after boot) already warmed the HTTP cache, but the e2e harness serves `/frames/*` with **no**
 * `Cache-Control` (only the deployed reverse proxy sets `max-age=86400`), so the picker's mount
 * always issues a *fresh* network fetch. A zero-tolerance read of `complete` therefore races that
 * fetch and wins only by luck. `combat-windows.e2e.ts` held that latent race from the day it was
 * written and started losing it every run under Chrome 153 (2026-09-19).
 */
export async function waitForImgDecoded(
  page: Page,
  selector: string,
  opts: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<ImgDecodeState> {
  const { timeoutMs = 10000, intervalMs = 50 } = opts;
  const start = Date.now();
  let last: ImgDecodeState = { complete: false, naturalWidth: 0, currentSrc: "", detached: true };
  for (;;) {
    try {
      last = {
        ...(await page.locator(selector).first().evaluate((img: HTMLImageElement) => ({
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          currentSrc: img.currentSrc,
        }))),
        detached: false,
      };
      if (last.complete && last.naturalWidth > 0) return last;
    } catch {
      // Element not in the DOM right now — either not mounted yet, or `AvatarImage` already
      // swapped in its fallback. Keep polling; the bound decides which it was.
      last = { complete: false, naturalWidth: 0, currentSrc: "", detached: true };
    }
    if (Date.now() - start > timeoutMs) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

// ── The token command menu (`projects/token-command-menu.md` Phase 4) ─────────────────────────
//
// A mech's, an NPC's and an on-foot pilot's actions live in the docked command menu
// (`TokenCommandMenu.tsx`, in the unit column at the canvas's bottom-left, above the unit panel),
// not on its sheet. The unit sheet (`UnitSheet.tsx`,
// `.unit-sheet-control`, or `.unit-sheet-dossier` for a player's masked hostile) is read, not acted
// on: the header and state line (END TURN, the GM's START TURN), the prepared hold, vitals with
// −/+ steppers, stats, statuses, the loadout with rule text, a mech's or NPC's clickable REACTION
// column, and the GM strip's trays (`gmTray`). A pilot's sheet has no action rows at all. These
// steps drive the menu the way a player does. Four traps:
//   - **The unit column covers the canvas's bottom-left** (`UnitColumn.tsx`: 280px wide, 16px in; the
//     selected unit's card at the bottom-left, the menu at the top-left). A token or cell under the menu or the
//     selection's card is not clickable while it shows. A sheet window opened while the column holds
//     something opens right of it (`windowLane.ts`); one opened before can still cover it. Close or
//     move that sheet before driving the menu.
//   - **It opens on a selection.** A stationary click on a controlled mech, NPC or pilot (after a 300ms
//     double-click window) selects it; the active unit's menu shows unasked.
//     A double-click opens the sheet instead and cancels the menu's open.
//   - **One aim board-wide.** Arming a row replaces any aim; the menu stays docked while one is armed.
//   - **A menu Skirmish arms at once.** A Skirmish mount arms its first fireable weapon and a Barrage
//     confirm arms the first fireable weapon of its mounts: targeting mode shows the banner
//     (`.tcm-tgt-banner`) and the fire sequence panel ({@link firePanel}: the committed weapons, the
//     shot's ACC / DIFF and ammo controls, and CANCEL / STOP FIRING / END BARRAGE EARLY). A map click
//     on a legal target fires the selected weapon; a panel row click selects another.

/**
 * The unit panel's card (`UnitColumn.tsx`): the hovered unit's, else the selection's. Never the copy
 * fading out after a deselect, nor the selection's hidden card holding the slot under a preview.
 */
export function unitPanel(page: Page): Locator {
  return page.locator(".unit-column-panel:not(.is-leaving) > [data-testid='unit-intel-card']");
}

/** The shown command menu for `unitId` (never the copy leaving on a unit switch). */
export function commandMenu(page: Page, unitId: string): Locator {
  return page.locator(`.tcm-presence[data-unit-id="${unitId}"]:not(.is-leaving) .tcm[role='dialog']`);
}

/** The menu's active card (`screen` narrows it to one screen id, e.g. `"attack"`, `"fire"`). */
export function menuCard(menu: Locator, screen?: string): Locator {
  return menu.locator(screen === undefined ? ".tcm-card.is-active" : `.tcm-card.is-active[data-screen='${screen}']`);
}

/** One row on a menu card, by its row id (`boost`, `skirmish`, `mount:0`, a granted row's action id). */
export function menuRow(menu: Locator, screen: string, rowId: string): Locator {
  return menuCard(menu, screen).locator(`.tcm-row[data-row-id='${rowId}']`);
}

/** Targeting mode's banner (`TargetingMode.tsx`): shown while an aim that picks a unit or a cell is armed. */
export function targetingBanner(page: Page): Locator {
  return page.locator(".tcm-tgt-banner");
}

/**
 * The command menu's fire card while it is the active screen (`TokenCommandMenu.tsx`): the committed
 * weapons (`.tcm-fire-group` per mount, `.tcm-row.is-weapon` per weapon, `.is-selected` /
 * `.is-used`), the armed shot's controls in the sheet chooser's own markup (`.skirmish-hud-acc`, the
 * `increase accuracy` / `decrease accuracy` buttons, `.skirmish-hud-ammo`, `.skirmish-hud-optin`,
 * `.skirmish-hud-prof`), and the exit button (`.tcm-stop-btn`).
 */
export function firePanel(page: Page): Locator {
  return page.locator(".tcm .tcm-card.is-active[data-screen='fire']");
}

/**
 * A unit's token centre in viewport CSS px, once two consecutive reads agree (the board has
 * mounted the token and the camera is still). Read off `__combatBoardDebug.getTokenScreenPos`,
 * which is canvas-relative with the pan/zoom already applied.
 */
export async function tokenPoint(page: Page, unitId: string): Promise<{ x: number; y: number }> {
  let last: { x: number; y: number } | null = null;
  let stable: { x: number; y: number } | null = null;
  await waitFor(
    async () => {
      const p = await page.evaluate((i) => window.__combatBoardDebug?.getTokenScreenPos(i) ?? null, unitId);
      const prev = last;
      last = p;
      if (!p || !prev || Math.abs(prev.x - p.x) > 0.5 || Math.abs(prev.y - p.y) > 0.5) return false;
      stable = p;
      return true;
    },
    `${unitId}'s token has a settled screen position`,
  );
  const canvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
  if (!canvas || !stable) throw new Error("tokenPoint: no board canvas");
  const at: { x: number; y: number } = stable;
  return { x: canvas.x + at.x, y: canvas.y + at.y };
}

/**
 * Whether the page emulates `prefers-reduced-motion: reduce`: the harness default, off under
 * `E2E_MOTION=1` or `{ motion: true }`. An assertion on a motion-gated detail (a beacon pulse, a
 * ring's spin-in) reads this so it holds in both sweep modes.
 */
export async function reducesMotion(page: Page): Promise<boolean> {
  return page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
}

/**
 * A locator's bounding box once its window frame (if it sits in one) is at rest and two consecutive
 * reads 50 ms apart agree (sub-pixel on every edge), rather than a fixed sleep. Under full motion
 * (`E2E_MOTION=1`) a window scales in from 0.94 over 160 ms as it opens, so a box read straight
 * after the window attaches is the shrunken, off-centre one and a press aimed from it lands beside
 * its target. Two equal reads alone are not enough: on a loaded box the animation's first frame can
 * come more than 50 ms after the window mounts, and both reads then return the 0.94 box. Under the
 * default reduced motion a window paints at rest from its first frame.
 */
export async function stableBox(locator: Locator, label = "box"): Promise<{ x: number; y: number; width: number; height: number }> {
  const atRest = () =>
    locator.evaluate((el) => {
      const win = el.closest(".gms-window");
      if (!win) return true;
      const style = getComputedStyle(win);
      return (style.transform === "none" || style.transform === "matrix(1, 0, 0, 1, 0, 0)") && style.opacity === "1";
    });
  let prev = await locator.boundingBox();
  let settled = prev;
  await waitFor(
    async () => {
      const cur = await locator.boundingBox();
      const still =
        prev !== null &&
        cur !== null &&
        Math.abs(cur.x - prev.x) < 0.5 &&
        Math.abs(cur.y - prev.y) < 0.5 &&
        Math.abs(cur.width - prev.width) < 0.5 &&
        Math.abs(cur.height - prev.height) < 0.5;
      prev = cur;
      settled = cur;
      return still && (await atRest());
    },
    `${label} holds still`,
    { intervalMs: 50 },
  );
  if (settled === null) throw new Error(`${label}: bounding box never resolved`);
  return settled;
}

/**
 * The activation state `unitId`'s token is drawn with (`ready` / `active` / `on_deck` /
 * `activated`), or `null` for a non-actor or an absent token. The board's own record of the chrome
 * it built the token from (`__combatBoardDebug.getTokenChrome`), the probe that replaced the TURN
 * rail's chip `data-state`.
 */
export async function tokenState(page: Page, unitId: string): Promise<string | null> {
  return page.evaluate((i) => window.__combatBoardDebug?.getTokenChrome(i)?.state ?? null, unitId);
}

/**
 * The round header's round readout — rendered in PLAY for the GM and players alike, absent in EDIT.
 * The "PLAY has booted" witness that replaced waiting on the TURN rail's END ROUND button.
 */
export function roundReadout(page: Page): Locator {
  return page.getByTestId("round-header-round");
}

/** The GM's NEXT ROUND tab under the round header (it reads `{n} TO ACT` while units still owe turns). */
export function nextRoundTab(page: Page): Locator {
  return page.getByTestId("round-header-next");
}

/** END TURN's two labels (`useConfirmEndTurn`): at rest, and armed by a first press with actions left. */
export const END_TURN_BUTTON = /^(END TURN|ARE YOU SURE\? YOU HAVE ACTIONS LEFT)$/;

/**
 * Press END TURN inside `scope` (a command menu, an inspector window, the granted-turn strip) and
 * answer its confirm (`turn-presence` Phase 3): with actions left the first press only relabels the
 * button, so this presses again when it reads "ARE YOU SURE". Every flow that ends a turn goes
 * through here, so a change to the confirm lands in one place. It then waits for END TURN to leave
 * `scope`; pass `{ gone: false }` where the unit is READY again at once (an Elite whose side still
 * picks), which puts END TURN straight back, and wait on the server instead.
 */
export async function endTurn(scope: Locator, opts: { gone?: boolean } = {}): Promise<void> {
  const button = scope.getByRole("button", { name: END_TURN_BUTTON });
  await button.click();
  // `count`, not a text read: a one-click end can take the button away before a read would resolve.
  if ((await scope.getByRole("button", { name: /^ARE YOU SURE/ }).count()) > 0) await button.click();
  if (opts.gone ?? true) await button.waitFor({ state: "detached", timeout: 10000 });
}

/**
 * The expanded unit panel's sheet (`projects/unit-panel.md` Phase 2): PLAY's one unit sheet, in the
 * unit column. Its `data-unit-id` names the unit.
 */
export function unitSheet(page: Page): Locator {
  return page.locator("[data-testid='unit-panel'][data-expanded='true'] > .uic.is-sheet");
}

/**
 * Open `unitId`'s sheet the way a player does in PLAY: double-click its token, which selects it and
 * expands its unit panel. Waits for the sheet to show that unit and to finish growing, and returns it.
 * `at` is the token's screen point for a flow that places its board by hand (no `boardDebug`); with
 * `at`, a `null` `unitId` takes whatever unit's sheet opens there.
 */
export async function openUnitSheet(page: Page, unitId: string | null, opts: { at?: { x: number; y: number } } = {}): Promise<Locator> {
  if (unitId === null && !opts.at) throw new Error("openUnitSheet: a null unitId needs the token's point");
  const at = opts.at ?? (await tokenPoint(page, unitId!));
  await page.mouse.dblclick(at.x, at.y);
  const sheet = unitSheet(page);
  const who = unitId ?? "the unit";
  await waitFor(async () => {
    const shown = await sheet.getAttribute("data-unit-id", { timeout: 200 }).catch(() => null);
    return unitId === null ? shown !== null : shown === unitId;
  }, `${who}'s sheet opens in the unit panel`, { timeoutMs: 15000 });
  await waitFor(() => sheet.evaluate((el) => el.getAnimations().length === 0).catch(() => false), `${who}'s sheet finishes growing`, { timeoutMs: 5000 });
  return sheet;
}

/** Collapse the expanded unit panel with its collapse control, and wait for the sheet to go. */
export async function closeUnitSheet(page: Page): Promise<void> {
  const sheet = unitSheet(page);
  await sheet.locator(".uic-sheet-collapse").click();
  await sheet.waitFor({ state: "detached", timeout: 8000 });
}

/**
 * Pass a READY unit from its sheet (`turn-state-on-the-map` 3.3; END TURN on the sheet's state
 * line): open it with {@link openUnitSheet}, press END TURN through {@link endTurn}, then collapse
 * the sheet so it cannot cover a later click.
 */
export async function passFromSheet(page: Page, unitId: string): Promise<void> {
  const sheet = await openUnitSheet(page, unitId);
  await sheet.getByRole("button", { name: END_TURN_BUTTON }).waitFor({ timeout: 15000 });
  await endTurn(sheet);
  await closeUnitSheet(page);
}

/**
 * Show `unitId`'s command menu and return it, out and settled. Uses the menu already shown when
 * there is one; otherwise selects the unit by clicking its token (the menu follows the selection).
 * Do not call it for a unit other than the armed attacker while an aim is armed: that click would
 * fire at the unit.
 */
export async function openCommandMenu(page: Page, unitId: string): Promise<Locator> {
  const menu = commandMenu(page, unitId);
  if ((await menu.count()) === 0) {
    const at = await tokenPoint(page, unitId);
    await page.mouse.click(at.x, at.y);
    await menu.waitFor({ timeout: 15000 });
  }
  await page.locator(`.tcm-presence.is-shown[data-unit-id="${unitId}"] .tcm[role='dialog']`).waitFor({ timeout: 8000 });
  // With the unit panel expanded the menu is its one-line strip (F1: A): a click on it collapses the
  // sheet and brings the menu back.
  const strip = menu.locator(".tcm-strip");
  if ((await strip.count()) > 0) {
    await strip.click();
    await strip.waitFor({ state: "detached", timeout: 8000 });
  }
  // The enter motion has settled: the card sits at its docked
  // spot (16px into the canvas, as `token-command-menu.e2e.ts` measures it) and three reads ~50ms
  // apart agree.
  const canvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
  const docked = canvas ? canvas.x + 16 : Number.NaN;
  const seen: number[] = [];
  await waitFor(
    async () => {
      seen.push((await menu.boundingBox())?.x ?? Number.NaN);
      const last = seen.slice(-3);
      return last.length === 3 && last.every((x) => Math.abs(x - last[0]!) < 0.5) && (Number.isNaN(docked) || Math.abs(last[0]! - docked) <= 3);
    },
    `${unitId}'s command menu settles at its docked spot`,
    { timeoutMs: 8000, intervalMs: 50 },
  );
  return menu;
}

/** A row's label, for error messages: its row id, then its visible labels. */
async function describeRows(card: Locator): Promise<string> {
  return (
    await card.locator(".tcm-row").evaluateAll((rows) =>
      rows.map((r) => {
        const labels = [...r.querySelectorAll(".tcm-label, .tcm-mount-name")].map((l) => (l.textContent ?? "").trim());
        return `${(r as HTMLElement).dataset.rowId}(${labels.join(" / ")})`;
      }),
    )
  ).join(", ");
}

/** Escape a string for a `RegExp`. */
const reEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The row on the active card a path segment names: its row id exactly (`"boost"`, `"mount:0"`),
 * else a row whose label, weapon name or mount name reads the segment (case-insensitive, whole
 * text: `"Skirmish"`, `"Assault Rifle"`, `"Main Mount"`), else, for `"confirm"`, the pick screen's
 * confirm row. Throws naming the card's rows when none matches.
 */
async function rowFor(menu: Locator, segment: string): Promise<Locator> {
  const card = menuCard(menu);
  const byId = card.locator(`.tcm-row[data-row-id="${segment.replace(/"/g, '\\"')}"]`);
  if ((await byId.count()) > 0) return byId.first();
  const text = new RegExp(`^\\s*${reEscape(segment)}\\s*$`, "i");
  const byLabel = card.locator(".tcm-row").filter({ has: menu.page().locator(".tcm-label, .tcm-mount-name", { hasText: text }) });
  if ((await byLabel.count()) > 0) return byLabel.first();
  if (segment.toLowerCase() === "confirm") {
    const confirm = card.locator(".tcm-confirm");
    if ((await confirm.count()) > 0) return confirm.first();
  }
  const screen = await card.getAttribute("data-screen");
  throw new Error(`command menu: no row "${segment}" on the "${screen}" card; its rows: ${await describeRows(card)}`);
}

/** Wait until `el`'s box holds still across three reads ~50ms apart (a card's slide has finished). */
async function settledBox(el: Locator, what: string): Promise<void> {
  const seen: string[] = [];
  await waitFor(
    async () => {
      const b = await el.boundingBox();
      seen.push(b ? `${Math.round(b.x)},${Math.round(b.y)}` : "none");
      const last = seen.slice(-3);
      return last.length === 3 && last[0] !== "none" && last.every((k) => k === last[0]);
    },
    `${what} settles in place`,
    { timeoutMs: 8000, intervalMs: 50 },
  );
}

/** Fail fast, with the culprit named, when something (a sheet window) covers the menu row about to be clicked. */
async function assertNotCovered(row: Locator, segment: string): Promise<void> {
  const cover = await row.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!top || el.contains(top)) return null;
    const win = top.closest(".gms-window");
    return win ? `the window "${(win.querySelector(".gms-titlebar-name")?.textContent ?? "").trim()}"` : `<${top.tagName.toLowerCase()} class="${top.className}">`;
  });
  if (cover) throw new Error(`command menu: the "${segment}" row is covered by ${cover}; close or move it before driving the menu`);
}

/**
 * Click a command menu row the way a player does: at its centre. (The row's (i) tip trigger sits at
 * its right end, before the cost column, so the centre always takes the row.)
 */
export async function clickMenuRow(row: Locator, opts: { force?: boolean } = {}): Promise<void> {
  await row.click(opts.force ? { force: true } : {});
}

/** A board tool rail button (`BoardToolRail.tsx`) by tool id: `select`, `measure`, `pen`, `erase`, or a BUILD tool. */
export function railTool(page: Page, id: string): Locator {
  return page.locator(`.combat-tool-rail [data-tool-id="${id}"] > button`);
}

/**
 * Arm a board tool rail tool the way a player does, by clicking it, and wait for it to read pressed.
 * A no-op when it is already armed. Disarm with `armRailTool(page, "select")`.
 */
export async function armRailTool(page: Page, id: string): Promise<void> {
  const btn = railTool(page, id);
  await btn.waitFor({ timeout: 15000 });
  if ((await btn.getAttribute("aria-pressed")) !== "true") await btn.click();
  await waitFor(async () => (await btn.getAttribute("aria-pressed")) === "true", `the rail's ${id} tool arms`, { timeoutMs: 5000 });
}

/**
 * Arm the rail's Pen in `mode` the way a player does: the Pen button, then the mode in its strip
 * (`Freehand` or `Polygon`). Waits for the mode to read pressed.
 */
export async function armPen(page: Page, mode: "freehand" | "polyline"): Promise<void> {
  await armRailTool(page, "pen");
  const btn = page.locator(`.combat-tool-rail [data-pen-mode="${mode}"]`);
  if ((await btn.getAttribute("aria-pressed")) !== "true") await btn.click();
  await waitFor(async () => (await btn.getAttribute("aria-pressed")) === "true", `the Pen arms ${mode}`, { timeoutMs: 5000 });
}

/** The options panel an armed BUILD tool opens beside the rail (`BuildTools.tsx`). */
export function buildPanel(page: Page): Locator {
  return page.locator(".combat-tool-panel");
}

/**
 * Arm a BUILD tool from the rail (EDIT, GM; `board-tool-rail` Phase 5): Wall, Room, Objects or Tile
 * (`"wall" | "room" | "object" | "tile"`), and wait for its options panel. A no-op when armed.
 */
export async function armBuildTool(page: Page, id: "wall" | "room" | "object" | "tile"): Promise<Locator> {
  await armRailTool(page, id);
  const panel = page.locator(`.combat-tool-panel[data-panel-for="${id}"]`);
  await panel.waitFor({ timeout: 5000 });
  return panel;
}

/** An open SCENE panel beside the board tool rail (`BoardToolRail.tsx`'s SCENE section). */
function scenePanel(page: Page, panel: "units" | "map-setup"): Locator {
  return page.locator(`.combat-scene-panel[data-scene-panel="${panel}"]`);
}

/** Open a SCENE panel from the tool rail (GM; either mode), unless it is already open. */
async function openScenePanel(page: Page, panel: "units" | "map-setup", root: string): Promise<Locator> {
  const button = page.locator(`.combat-tool-rail [data-scene-panel="${panel}"]`);
  await button.waitFor({ state: "visible", timeout: 15000 });
  if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
  const body = scenePanel(page, panel);
  await body.locator(root).waitFor({ timeout: 10000 });
  return body;
}

/** Close the open SCENE panel with its ✕ and wait for it to go. */
export async function closeScenePanel(page: Page): Promise<void> {
  const panel = page.locator(".combat-scene-panel");
  await panel.getByRole("button", { name: /^Close / }).click();
  await panel.waitFor({ state: "detached", timeout: 8000 });
}

/** The Map setup panel (`MapSetupBody.tsx`), docked beside the tool rail. */
export function mapSetupPage(page: Page): Locator {
  return scenePanel(page, "map-setup");
}

/** Open Map setup the way a GM does: the tool rail's SCENE section, the same in EDIT and PLAY. Returns the panel. */
export async function openMapSetup(page: Page): Promise<Locator> {
  return openScenePanel(page, "map-setup", ".cw-terrain");
}

/** The UNITS panel (`UnitsBody`), docked beside the tool rail. */
export function unitsPage(page: Page): Locator {
  return scenePanel(page, "units");
}

/** Open UNITS from the tool rail's SCENE section (GM; either mode). Returns the panel. */
export async function openUnitsPage(page: Page): Promise<Locator> {
  return openScenePanel(page, "units", ".cw-units");
}

/** A button in the board tool rail, by its accessible name (`"End combat"`, `"Edit map"`, `"Grid"`, …). */
export function toolRailButton(page: Page, name: string | RegExp): Locator {
  return page.locator(".combat-tool-rail").getByRole("button", { name, exact: typeof name === "string" });
}

/** The GM's Edit map toggle in the rail (`BoardToolRail.tsx`'s `GmSection`), pressed while in EDIT. */
export function editMapToggle(page: Page): Locator {
  return toolRailButton(page, "Edit map");
}

/**
 * Put the GM's board in `mode`: press the Edit map toggle only when it is not already there, then
 * wait for its `aria-pressed` to agree. Asking for the mode the board is already in is a no-op, as
 * clicking the old EDIT|PLAY pair's current segment was.
 */
export async function setBoardMode(page: Page, mode: "edit" | "play"): Promise<void> {
  const toggle = editMapToggle(page);
  const want = mode === "edit" ? "true" : "false";
  if ((await toggle.getAttribute("aria-pressed")) !== want) await toggle.click();
  await waitFor(async () => (await toggle.getAttribute("aria-pressed")) === want, `the board in ${mode.toUpperCase()} mode`);
}

/** The docked Map key panel (`MapKeyPanel.tsx`). */
export function mapKey(page: Page): Locator {
  return page.locator(".combat-map-key");
}

/** Open the Map key the way a viewer finds it: the tool rail's VIEW toggle K. */
export async function openMapKey(page: Page): Promise<Locator> {
  const panel = mapKey(page);
  if ((await panel.count()) > 0) return panel;
  await page.locator('.combat-tool-rail [data-view-row="map-key"]').click();
  await panel.waitFor({ timeout: 8000 });
  return panel;
}

/**
 * Drive `unitId`'s command menu down `path` from its root, the way a player does, and click the
 * last segment: `menuAction(page, "atk", ["Attack", "Skirmish", "Assault Rifle"])` arms the rifle's
 * Skirmish (targeting mode); `["Maneuver", "Boost"]` boosts; `["Attack", "Barrage", "mount:0",
 * "mount:1", "confirm"]` commits a Barrage's mounts and arms its first shot; `["Mech System",
 * "Stabilize"]` opens a mech's Stabilize card, and `["Features", "Charge"]` fires an NPC's feature
 * (an NPC's groups are Attack, Hack, Maneuver, Features and System, `npc-command-menu` Q1).
 * A pilot on foot's groups are Attack, Maneuver, Gear and Mech (`pilot-command-menu` Q1):
 * `["Attack", "Fight", "Light Signature"]` arms a sidearm Fight, `["Gear", "Use Frag Grenade"]`
 * arms a throw, and `["Mech", "Mount"]` opens the Mount card. Each segment is a row id or label
 * ({@link rowFor}); a row that drills waits for its card, a pick toggle does not. Returns the menu.
 *
 * It starts from the root: from any other card it presses BACK until it gets there, and throws on a
 * card whose back is locked (a live fire card or Full Tech: drive those with {@link firePanel} or
 * {@link menuCard}). A disabled row it would click throws with the row's reason: a flow proving a
 * row stays inert drives to its card and clicks it with {@link menuRow} (`{ force: true }`).
 */
export async function menuAction(page: Page, unitId: string, path: readonly string[]): Promise<Locator> {
  const menu = await openCommandMenu(page, unitId);
  for (let hops = 0; ; hops++) {
    const card = menuCard(menu);
    const screen = await card.getAttribute("data-screen");
    if (screen === "root") break;
    const back = card.locator(".tcm-back");
    if (hops > 6 || (await back.getAttribute("aria-disabled")) === "true") throw new Error(`command menu: ${unitId}'s menu is on the "${screen}" card and its BACK is locked`);
    await back.click();
    await waitFor(async () => (await menuCard(menu).getAttribute("data-screen").catch(() => null)) !== screen, `${unitId}'s menu backs out of "${screen}"`, { timeoutMs: 8000 });
  }
  for (const [i, segment] of path.entries()) {
    const row = await rowFor(menu, segment);
    // A row that drills into a sub-card carries a right chevron icon (`TokenCommandMenu`'s `.tcm-chev`).
    const drills = (await row.locator('.tcm-chev [data-icon="chevron-right"]').count()) > 0;
    if (!drills && (await row.getAttribute("aria-disabled")) === "true") {
      const reason = (await row.getAttribute("title")) ?? (await row.getAttribute("aria-label")) ?? ((await row.locator(".tcm-sub").textContent().catch(() => "")) ?? "");
      throw new Error(`command menu: "${segment}" is disabled on ${unitId}'s menu: ${reason}`);
    }
    // The card may still be sliding in (the stack's enter motion): settle before the cover check.
    await settledBox(row, `the "${segment}" row on ${unitId}'s menu`);
    await assertNotCovered(row, segment);
    const from = await menuCard(menu).getAttribute("data-screen");
    await clickMenuRow(row);
    if (drills && i < path.length - 1) {
      await waitFor(async () => (await menuCard(menu).getAttribute("data-screen").catch(() => null)) !== from, `${unitId}'s menu drills from "${from}" through "${segment}"`, { timeoutMs: 8000 });
    }
  }
  return menu;
}

/**
 * Close the GMS window whose title contains `title` (e.g. `MECH · Everest One`) with its
 * own close button, and wait for it to go: the step a flow takes before driving the command menu
 * after reading a sheet that was opened before the menu showed, and so may cover it.
 */
export async function closeWindow(page: Page, title: string): Promise<void> {
  const win = page.locator(".gms-window").filter({ has: page.locator(".gms-titlebar-name", { hasText: title }) });
  await win.first().locator("button.gms-close").click();
  await win.first().waitFor({ state: "detached", timeout: 8000 });
}

/**
 * Open a COMMS result card's breakdown the way a player does: click its glance (the `.ac-toggle`
 * button, `AttackCard.tsx` — an attack card's headline, or an event card's story line) and wait for
 * `aria-expanded="true"`. Returns the card's `.comms-line-resolution` line.
 *
 * `target` is either the feed (`.comms-feed`) with `nth` naming which resolution line to open
 * (`-1` for the last; a Barrage group's shot rows each count as one line), or the resolution line
 * itself when a flow already picked it (by `hasText`, say). Opening an already-open card is a
 * no-op, never a collapse.
 *
 * The breakdown is in the DOM while collapsed (`hidden`), so `textContent` reads it either way;
 * open it before `innerText`, a screenshot, or any claim about what the player sees in it.
 */
export async function openResultCard(target: Locator, nth?: number, timeoutMs = 15000): Promise<Locator> {
  const card = nth === undefined ? target : target.locator(".comms-line-resolution").nth(nth);
  const toggle = card.locator(".ac-toggle");
  await toggle.waitFor({ timeout: timeoutMs });
  // The feed can still be laying out when the card first shows (earlier entries land above it), so
  // a click can hit whichever card slid under the pointer. Re-click until this card reads open,
  // giving each click a moment to render before trying again so a slow render is never collapsed.
  const expanded = async () => (await toggle.getAttribute("aria-expanded")) === "true";
  await waitFor(
    async () => {
      if (await expanded()) return true;
      await toggle.click();
      return toggle.page().waitForFunction((el) => el?.getAttribute("aria-expanded") === "true", await toggle.elementHandle(), { timeout: 1000 }).then(() => true, () => false);
    },
    "the result card's breakdown opens",
    { timeoutMs },
  );
  await card.locator(".ac-breakdown:not([hidden])").waitFor({ timeout: timeoutMs });
  return card;
}

/**
 * A board cell's centre in PAGE px, read off the LIVE camera at the moment of the gesture.
 *
 * The board centres itself ONCE, on `CombatStage`'s first non-zero `ResizeObserver` size, and never
 * again. A flow that rebuilds that offset from `.combat-stage-wrap`'s box measured at some other
 * moment (the older `(wrap.width - board) / 2` formula) is only right if the wrap was the same size
 * at both instants; any layout change in between — the COMMS dock landing after
 * the first measure, which on a loaded box is a real ordering — puts every click off by half that
 * change, and a click that lands off the board places nothing (the suspected cause of
 * `e2e-flake-doors-toggle`, where the Door click placed nothing under load).
 *
 * `getCellScreenPos` is `world.toGlobal` (canvas-relative, pan/zoom applied), so this asks the board
 * where the cell is instead of reconstructing it. Two consecutive identical reads is the observable
 * form of "the camera has stopped"; the canvas origin is read afterwards, at the same instant.
 */
export async function boardCellPoint(page: Page, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const key = `${cell.x},${cell.y}`;
  let last: { x: number; y: number } | null = null;
  let stable: { x: number; y: number } | null = null;
  await waitFor(
    async () => {
      const p = await page.evaluate((k) => window.__combatBoardDebug?.getCellScreenPos(k) ?? null, key);
      const prev = last;
      last = p;
      if (!p || !prev || Math.abs(prev.x - p.x) > 0.5 || Math.abs(prev.y - p.y) > 0.5) return false;
      stable = p;
      return true;
    },
    `cell ${key} has a settled screen position (board mounted, camera still)`,
  );
  const canvas = await page.locator(".combat-stage-wrap canvas").first().boundingBox();
  if (!canvas || !stable) throw new Error("boardCellPoint: no board canvas");
  const at: { x: number; y: number } = stable;
  return { x: canvas.x + at.x, y: canvas.y + at.y };
}

/**
 * Every narrated `SAVE` row on an OPENED result card ({@link openResultCard}), in receipt order:
 * the row's explanation cell (`Carrier Agility save d20 4 + 1 bonus + 4 Accuracy die short of DC 10
 * — FAIL`, the narrator's `saveRow`) and the named sources of the accuracy/difficulty sub-row
 * directly under it (`["Bonded I +1 via Carrier"]`), or `[]` when nothing folded into the save.
 *
 * The narrated replacement for the retired ledger's `agility save: … = N vs DC N — PASS` line
 * (`narration-ledger-retirement` 5.3). Read in one pass off the grid so a sub-row is paired with the
 * SAVE row it sits under, never with a neighbour's.
 */
export async function narratedSaveRows(card: Locator): Promise<{ text: string; sources: string[] }[]> {
  return card.locator(".ac-grid").first().evaluate((grid) => {
    const out: { text: string; sources: string[] }[] = [];
    let previousWasSave = false;
    for (const row of Array.from(grid.children)) {
      const label = row.querySelector(".ac-cell-label")?.textContent ?? "";
      if (label === "SAVE") {
        out.push({ text: row.querySelector(".ac-cell-detail")?.textContent ?? "", sources: [] });
        previousWasSave = true;
        continue;
      }
      if (previousWasSave && row.classList.contains("ac-row-acc")) {
        out[out.length - 1]!.sources = Array.from(row.querySelectorAll(".ac-source")).map((s) => s.textContent ?? "");
      }
      previousWasSave = false;
    }
    return out;
  });
}

/**
 * Open one of the GM strip's trays on a unit sheet (`GmStrip.tsx`) and return it. Presses the
 * strip button only when that tray is not already open: the sheet remembers the open tray per
 * window for the page's life, so a second press would CLOSE a tray an earlier step left open.
 */
export async function gmTray(sheet: Locator, name: "RULE" | "DAMAGE" | "REVEAL" | "CONTROL" | "MORE"): Promise<Locator> {
  const button = sheet.getByRole("button", { name, exact: true }).and(sheet.locator(".unit-sheet-gm-btn"));
  await button.waitFor({ timeout: 15000 });
  if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
  const tray = sheet.locator(`.unit-sheet-tray[data-tray="${name.toLowerCase()}"]`);
  await tray.waitFor({ timeout: 5000 });
  return tray;
}
