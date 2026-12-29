/**
 * Flow — the REST login handshake's browser-UX proofs:
 *
 *  3.3a  A login with bad credentials surfaces the REST `401` reject copy cleanly in
 *        `GameLogin`. The credential verify lives at `POST /api/game/login`, not a
 *        `game_reject` ws frame, so this proves the REST error maps onto the same
 *        `GameRejectReason` reject UI — a wrong GM host key renders "Incorrect GM host key."
 *
 *  3.3b  The reclaim-by-eviction (last-connection-wins) path end to end: a slot connects,
 *        a second client presenting the same slot's remembered token (the "new tab /
 *        dropped link" reconnect — taken slots are disabled in the dropdown, so the only
 *        way a second connection reaches a held slot is the token reclaim) **evicts** the
 *        incumbent, and the original holder's normal reconnect then lands cleanly,
 *        evicting the second. The two pages share one browser context (one localStorage,
 *        one remembered token) — the same-device new-tab reconnect, which is the common case.
 *
 * Both are driven through the real rendered surface (the `/login` card, the auto-reclaim
 * on mount, the `RequireAuth` redirect on a kick) — never reaching past the UI.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const SHOTS = shotDir();

describe.skipIf(chrome === null)("rest-login-handshake — reject copy + reclaim-by-eviction", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("3.3a — a bad GM host key surfaces the REST 401 reject copy in GameLogin", async () => {
    const page = await stack.browser.newPage();
    await page.goto(`${stack.frontendUrl}/login`, { waitUntil: "domcontentloaded" });

    // Switch to the GM tab and submit a wrong host key (the seeded world's is "gm").
    await page.getByRole("tab", { name: "Game Master" }).click();
    const field = page.getByPlaceholder("GM host key");
    await field.waitFor({ state: "visible", timeout: 15000 });
    await field.fill("not-the-key");
    await page.getByRole("button", { name: "Sign in as GM" }).click();

    // The POST /api/game/login returns 401 { reason: "bad_host_key" }; the client maps it
    // to rejectReason and GameLogin renders the typed copy. No game_reject ws frame involved.
    const error = page.locator(".gms-login-error");
    await error.waitFor({ state: "visible", timeout: 15000 });
    expect((await error.innerText()).trim()).toBe("Incorrect GM host key.");

    await page.screenshot({ path: `${SHOTS}/3.3a-reject-bad-host-key.png` });
    await page.close();
  }, 30000);

  test("3.3b — reclaim-by-eviction: 2nd connection evicts the incumbent; original reconnects clean", async () => {
    // One browser context = one localStorage = one remembered per-slot token, shared by
    // both tabs. This models the same-device new-tab / dropped-link reconnect.
    const context = await stack.browser.newContext();

    // ── Client A connects and holds the player slot ──────────────────────────
    const a = await context.newPage();
    await loginAsPlayer(a, stack.frontendUrl);
    await a.getByRole("heading", { name: "SELECT PILOT" }).waitFor({ timeout: 15000 });
    await a.screenshot({ path: `${SHOTS}/3.3b-1-A-authenticated.png` });

    // ── Client B (a new tab in the same context) auto-reclaims via the remembered token ──
    // On mount, useGameSession reads the token from the shared localStorage and reclaims —
    // the server binds B's socket to the slot and EVICTS A (last-connection-wins).
    const b = await context.newPage();
    await b.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });
    await b.getByRole("heading", { name: "SELECT PILOT" }).waitFor({ timeout: 15000 });
    await b.screenshot({ path: `${SHOTS}/3.3b-2-B-evicted-into-slot.png` });

    // A was kicked: status → "kicked", so RequireAuth redirects A to /login (the OMNIHOOK
    // terminal). This is the visible last-connection-wins eviction of the incumbent.
    await a.waitForURL("**/login", { timeout: 15000 });
    await a.getByText("OMNIHOOK TERMINAL").waitFor({ state: "visible", timeout: 15000 });
    await a.screenshot({ path: `${SHOTS}/3.3b-3-A-kicked-to-login.png` });

    // ── A's normal reconnect (reload / dropped link) lands cleanly ───────────
    // A reloads; the remembered token auto-reclaims, evicting B in turn — proving the
    // reconnect is seamless and symmetric (no slot_taken wall, no manual re-pick).
    await a.reload({ waitUntil: "domcontentloaded" });
    await a.getByRole("heading", { name: "SELECT PILOT" }).waitFor({ timeout: 15000 });
    await a.screenshot({ path: `${SHOTS}/3.3b-4-A-reconnected-clean.png` });

    // And B is now the evicted one (symmetry): it lands back on the login terminal.
    await b.waitForURL("**/login", { timeout: 15000 });
    await b.getByText("OMNIHOOK TERMINAL").waitFor({ state: "visible", timeout: 15000 });

    await context.close();
  }, 40000);
});
