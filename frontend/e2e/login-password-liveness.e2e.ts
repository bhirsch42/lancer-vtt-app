/**
 * Flow — the login page learns about a room password without a reload.
 *
 * Two real clients on one seeded world. A **player** parks on `/login` before the GM has set a room
 * password — the mount-effect fetch of `GET /api/game/slots` is a one-shot snapshot, so nothing on
 * that page learns the password got set unless something re-fetches. The **GM** then sets a room
 * password through the SETTINGS page's real control. The player, still holding the stale snapshot, clicks
 * Join with no password — the server rejects it (`bad_password`) — and the reject branch of
 * `loginThenConnect` re-fetches the slot list, which now reports `passwordRequired: true`, so the
 * password `<input>` appears with **no `page.reload()` anywhere in this file**. The player then
 * fills the password and re-submits, landing authenticated.
 *
 * **Hollow-negative guard** (`CLAUDE.md` "Assertion races" shape (c)): the initial absence of the
 * password field is asserted only after the slot dropdown has genuinely loaded (enabled, off
 * `GET /api/game/slots`) — an established window, not a read against an empty pre-render DOM.
 *
 * **Red-first structure** (`CLAUDE.md` "a red-first e2e is one assertion deep"): the facts this flow
 * needs are gathered into variables via non-throwing polls (`observe`, below) rather than a
 * `waitFor` chain that aborts at its first failure, so a broken build still yields every fact it can
 * before any `expect()` runs.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { loginAsGm, openApp } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const SHOT_DIR = shotDir();
const PLAYER_PASSWORD_FIELD_SHOT = `${SHOT_DIR}/login-password-liveness-field-appeared.png`;

const ROOM_PASSWORD = "hunter2";

/**
 * Poll `pred` for up to `timeoutMs`, returning whether it ever became true — NEVER throwing on
 * timeout. This is deliberately not the shared `waitFor` (which throws): a throwing wait aborts
 * the test at the first failing predicate, so every fact gathered *after* it never gets recorded
 * — exactly the one-assertion-deep trap this flow exists to avoid. Every fact this flow needs is
 * gathered this way, into a variable, before any `expect()` runs.
 */
async function observe(pred: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    if (await pred()) return true;
    if (Date.now() - start > timeoutMs) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe.skipIf(chrome === null)("the login page learns about a room password without a reload", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!);
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("1.4 a player parked on /login sees the password field appear on reject, no reload", async () => {
    // ── Player parks on /login, before any password is set ──────────────────────────
    const player: Page = await stack.newPage();
    await player.setViewportSize({ width: 1280, height: 860 });
    await player.goto(`${stack.frontendUrl}/login`, { waitUntil: "domcontentloaded" });

    // Established window: wait for the slot dropdown to actually load (enabled) off
    // GET /api/game/slots, so the absence check just below measures something real — a
    // read against the pre-render empty DOM would be a hollow negative (shape (c)).
    const trigger = player.locator('[aria-label="Pilot slot"]');
    await trigger.waitFor({ state: "visible", timeout: 15000 });
    await player.locator('[aria-label="Pilot slot"]:not([disabled])').waitFor({ timeout: 15000 });

    const passwordField = player.getByPlaceholder("Room password");
    expect(await passwordField.count()).toBe(0);

    // Pick the player slot (the real Radix dropdown), but don't submit yet — this models
    // a player who opened the login page before the GM locked the room.
    await trigger.click();
    await player.locator('[role="option"]', { hasText: "Pilot One" }).click();

    // ── The GM sets a room password through the SETTINGS page's real control ────────────────
    const gm: Page = await stack.newPage();
    await gm.setViewportSize({ width: 1280, height: 860 });
    await loginAsGm(gm, stack.frontendUrl);
    await gm.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });

    await openApp(gm, "SETTINGS");

    const pwInput = gm.getByLabel("SET A PASSWORD");
    await pwInput.waitFor({ timeout: 10000 });
    await pwInput.fill(ROOM_PASSWORD);
    await gm.getByRole("button", { name: "Set room password" }).click();

    // Established window on the GM side too: wait for the GM's own panel to reflect the
    // broadcast-derived `session.passwordSet`, so the room password is genuinely set
    // server-side (not just typed) before the player's stale-snapshot Join below.
    await gm.getByText("Locked. Anyone joining needs the room password", { exact: false }).waitFor({ timeout: 10000 });

    // ── The player, still on the stale (pre-password) snapshot, clicks Join ─────────
    await player.getByRole("button", { name: "Join" }).click();

    // Gather the observable facts concurrently, via non-throwing polls — not a waitFor
    // chain — so a broken build records everything it can before any expect() runs.
    const [rejectAppeared, passwordFieldAppeared] = await Promise.all([
      observe(async () => (await player.locator(".gms-login-error").count()) > 0, 8000),
      observe(async () => (await passwordField.count()) > 0, 8000),
    ]);
    const rejectText = rejectAppeared ? (await player.locator(".gms-login-error").first().innerText()).trim() : null;

    // eslint-disable-next-line no-console
    console.log(
      `[login-password-liveness] reject copy appeared=${rejectAppeared} text=${JSON.stringify(rejectText)} ` +
        `password field appeared=${passwordFieldAppeared}`,
    );

    // The reject copy renders off `session.rejectReason`, set synchronously from the REST 401 —
    // the server rejects an empty password against a set hash regardless of the refetch, so this
    // is measured for context but is NOT the discriminating assertion.
    expect(rejectAppeared).toBe(true);
    expect(rejectText).toBe("Incorrect room password.");

    // THE DISCRIMINATING ASSERTION: the password field appears with no reload — only the
    // reject-branch refetch can produce this.
    expect(passwordFieldAppeared).toBe(true);

    if (passwordFieldAppeared) {
      await player.screenshot({ path: PLAYER_PASSWORD_FIELD_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[login-password-liveness] password field screenshot → ${PLAYER_PASSWORD_FIELD_SHOT}`);
    }

    // ── Only attempt the authenticate-with-password step if there is a field to type into;
    // downstream of a field that never appeared it proves nothing either way.
    let authenticated = false;
    let leftLoginUrl = false;
    if (passwordFieldAppeared) {
      await passwordField.fill(ROOM_PASSWORD);
      await player.getByRole("button", { name: "Join" }).click();
      [authenticated, leftLoginUrl] = await Promise.all([
        observe(async () => (await player.getByRole("heading", { name: "SELECT PILOT" }).count()) > 0, 10000),
        observe(async () => !player.url().includes("/login"), 10000),
      ]);
    }
    // eslint-disable-next-line no-console
    console.log(
      `[login-password-liveness] attempted-auth=${passwordFieldAppeared} authenticated=${authenticated} leftLoginUrl=${leftLoginUrl}`,
    );

    expect(authenticated).toBe(true);
    expect(leftLoginUrl).toBe(true);

    await gm.close();
    await player.close();
  }, 30000);
});
