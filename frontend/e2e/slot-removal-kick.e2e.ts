/**
 * Flow — the removal kick, end to end.
 *
 * Two real clients on one seeded world. A **player** logs in, picks its pilot, and lands on
 * the real shell (not parked on `/login`) — a genuinely live, bound `/ws/game` connection.
 * The **GM** then opens the SETTINGS page and removes that player's **linked** seat through the real
 * expand-and-confirm controls (`gm-slots-gate.e2e.ts` drives the same surface for the define
 * half). Server-side, `evictOrphanedConnections()` (`backend/src/gameRoom.ts`, called at the
 * top of `broadcastChange()`) sends `game_kicked { reason: "removed" }`, closes the socket,
 * and revokes the slot's reclaim token — all three are asserted here, not just "the desktop
 * went away."
 *
 * **Why the positive kick-copy witness, not a hollow "desktop disappeared" check (CLAUDE.md
 * "Assertion races" shape (c)):** a torn-down desktop is consistent with several failure
 * modes that would NOT mean the kick worked (a crash, a stray redirect, a dropped transport
 * the client would normally retry through). The reason line rendering (`.gms-login-kick`,
 * exact copy from `GameLogin.tsx`'s `KICK_COPY`) is what proves the *specific* frame
 * (`game_kicked{reason:"removed"}`) arrived AND was understood by the client's own reducer.
 *
 * **Red-first structure:** every observable fact is gathered into a variable via the
 * non-throwing `observe()` poll before any `expect()` runs, so a run where the eviction never
 * happens still records everything it can before the first failing assertion aborts the test.
 * A throwing wait would make the whole flow one assertion deep.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { seedRoster } from "./seed";
import { loginAsGm, loginAsPlayer, openApp, stripApp } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const SHOT_DIR = shotDir();

const REMOVED_KICK_COPY = "The GM removed your seat. Select a slot to relink to the omninet.";

/**
 * Poll `pred` for up to `timeoutMs`, returning whether it ever became true — NEVER throwing on
 * timeout. A throwing wait aborts the test at the first failing predicate, so every fact gathered
 * *after* it never gets recorded, leaving a failing run one assertion deep.
 */
async function observe(pred: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    if (await pred()) return true;
    if (Date.now() - start > timeoutMs) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * Every `lvtt.game.token:<gameName>` entry currently in the player's localStorage, keyed by
 * its full key. Scanning by prefix (rather than hardcoding the seeded world's game name)
 * keeps this flow honest against `useGameSession.ts`'s actual `tokenKey()` shape without
 * duplicating the harness's fixture literal.
 */
async function gameTokenEntries(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const out: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k !== null && k.startsWith("lvtt.game.token:")) {
        const v = localStorage.getItem(k);
        if (v !== null) out[k] = v;
      }
    }
    return out;
  });
}

describe.skipIf(chrome === null)("the removal kick — GM removes a taken slot, the player is kicked with a reason", () => {
  let stack: Stack;

  beforeAll(async () => {
    // seedRoster() gives the player slot an owned pilot ("Recon") so it can reach the real
    // shell (not just the picker) — the "seated on the shell" half of the scope.
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("3.1 GM removes the player's TAKEN slot via the two-click confirm; the player is kicked, shown why, and cleanly logged out", async () => {
    // ── Player logs in and lands on the real shell, not parked on /login ────────────────
    const player: Page = await stack.newPage();
    await player.setViewportSize({ width: 1280, height: 860 });
    await loginAsPlayer(player, stack.frontendUrl);
    await player.getByRole("button", { name: "Select pilot Recon" }).click();
    await stripApp(player, "PILOT").waitFor({ timeout: 15000 });

    // Established window (before any removal): the player's slot is genuinely bound
    // server-side, and its reclaim token is genuinely present client-side — so the
    // post-removal absence checks below measure something real, not a pre-render gap.
    expect(stack.world.game.connectedSlotIds()).toContain(PLAYER_SLOT);
    const tokensBefore = await gameTokenEntries(player);
    expect(Object.keys(tokensBefore).length).toBe(1);

    // ── The GM opens SETTINGS and removes the player's linked seat ──────────
    const gm: Page = await stack.newPage();
    await gm.setViewportSize({ width: 1280, height: 860 });
    await loginAsGm(gm, stack.frontendUrl);
    await gm.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });

    await openApp(gm, "SETTINGS");

    // Established window on the GM side: wait for the seat row to read LINKED (the
    // broadcast-derived `session.slots[…].connected`), so the removal below is of a seat a
    // live player holds — the case whose confirm warns that they will be dropped.
    const pilotRow = gm.locator(".gms-seat", { hasText: "Pilot One" });
    await pilotRow.waitFor({ timeout: 8000 });
    await pilotRow.locator(".gms-seat-status.linked").waitFor({ timeout: 8000 });

    // Tap the seat to expand its controls; REMOVE… arms the confirm (no wire send yet); REMOVE
    // SEAT sends the real `remove_slot` command. All real controls, not simulated events.
    await pilotRow.locator(".gms-seat-toggle").click();
    await gm.getByRole("button", { name: "Remove Pilot One" }).click();
    await pilotRow.getByText("They are linked right now and will be dropped.", { exact: false }).waitFor({ timeout: 5000 });
    await gm.getByRole("button", { name: "Confirm remove Pilot One" }).click();

    // ── Gather every observable fact concurrently, via non-throwing polls — not a waitFor
    // chain — so a failing run still records everything it can before any expect() runs. ──
    const [landedOnLogin, kickLineAppeared, slotLeftConnected] = await Promise.all([
      observe(async () => player.url().includes("/login"), 10000),
      observe(async () => (await player.locator(".gms-login-kick").count()) > 0, 10000),
      observe(async () => !stack.world.game.connectedSlotIds().includes(PLAYER_SLOT), 10000),
    ]);
    const kickText = kickLineAppeared ? (await player.locator(".gms-login-kick").first().innerText()).trim() : null;
    const tokensAfterKick = await gameTokenEntries(player);

    // eslint-disable-next-line no-console
    console.log(
      `[slot-removal-kick] landedOnLogin=${landedOnLogin} kickLineAppeared=${kickLineAppeared} ` +
        `kickText=${JSON.stringify(kickText)} slotLeftConnected=${slotLeftConnected} ` +
        `tokensAfterKick=${JSON.stringify(tokensAfterKick)}`,
    );

    // The discriminating assertions: the positive witness that the kick frame arrived AND was
    // understood (not a hollow "the desktop went away"), plus the two server-side effects
    // (`evictOrphanedConnections()`'s socket-close + token-revoke).
    expect(kickLineAppeared).toBe(true);
    expect(kickText).toBe(REMOVED_KICK_COPY);
    expect(landedOnLogin).toBe(true);
    expect(slotLeftConnected).toBe(true);
    expect(Object.keys(tokensAfterKick).length).toBe(0);

    if (kickLineAppeared) {
      await player.screenshot({ path: `${SHOT_DIR}/slot-removal-kick-reason.png`, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[slot-removal-kick] kick screenshot → ${SHOT_DIR}/slot-removal-kick-reason.png`);
    }

    // ── A player reload after the kick stays cleanly logged out ─────────────────────────
    // The token was already cleared client-side the moment the kick landed (asserted above),
    // so a fresh mount has nothing to reclaim with and never attempts to.
    await player.reload({ waitUntil: "domcontentloaded" });

    // Established window: wait for the fresh login form to actually finish loading off a
    // real GET /api/game/slots — not a read against the pre-render empty DOM (the
    // hollow-negative guard, CLAUDE.md shape (c)). The slot was REMOVED, not just vacated, so
    // the fresh fetch reports zero player slots and `GameLogin` renders the "no player slots"
    // note instead of an enabled dropdown — waiting only on an enabled dropdown would hang
    // forever. Either branch proves the fetch landed, so watch for both.
    const noSlotsNote = player.getByText("No player slots yet.", { exact: false });
    const enabledTrigger = player.locator('[aria-label="Pilot slot"]:not([disabled])');
    const loginFormLoaded = await observe(
      async () => (await noSlotsNote.count()) > 0 || (await enabledTrigger.count()) > 0,
      15000,
    );

    const [stillOnLogin, pickerReclaimedAfterReload, kickLineAfterReload, noSlotsNoteShown] = await Promise.all([
      observe(async () => player.url().includes("/login"), 5000),
      observe(async () => (await player.getByRole("heading", { name: "SELECT PILOT" }).count()) > 0, 3000),
      observe(async () => (await player.locator(".gms-login-kick").count()) > 0, 1000),
      observe(async () => (await noSlotsNote.count()) > 0, 1000),
    ]);
    const tokensAfterReload = await gameTokenEntries(player);

    // eslint-disable-next-line no-console
    console.log(
      `[slot-removal-kick] after reload: loginFormLoaded=${loginFormLoaded} stillOnLogin=${stillOnLogin} ` +
        `pickerReclaimedAfterReload=${pickerReclaimedAfterReload} kickLineAfterReload=${kickLineAfterReload} ` +
        `noSlotsNoteShown=${noSlotsNoteShown} tokensAfterReload=${JSON.stringify(tokensAfterReload)}`,
    );

    expect(loginFormLoaded).toBe(true);
    // No reclaim attempt succeeded (there was no token to attempt one with) — the player
    // stays on the real, fresh login form, never reaching the authenticated picker.
    expect(stillOnLogin).toBe(true);
    expect(pickerReclaimedAfterReload).toBe(false);
    // A fresh mount starts with `kickReason === null` (in-memory React state, not persisted).
    expect(kickLineAfterReload).toBe(false);
    // The slot was REMOVED, not just vacated — a genuinely fresh fetch reports zero player
    // slots, which is itself confirmation the reload hit a real, un-reclaimed login state
    // rather than some cached/optimistic leftover.
    expect(noSlotsNoteShown).toBe(true);
    expect(Object.keys(tokensAfterReload).length).toBe(0);

    await gm.close();
    await player.close();
  }, 40000);
});
