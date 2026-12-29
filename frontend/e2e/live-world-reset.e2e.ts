/**
 * Flow — a **connected browser** live-updates through a `reset_world` wipe and the
 * subsequent rebuild, over the real ws rooms, with NO manual refresh and NO server
 * restart.
 *
 * The harness (`bootStack`) boots one real backend (the same `WorldRooms`/room code
 * production runs, over a real Bun.serve — the browser-tier stand-in for `bun run dev`)
 * and never restarts it across this test. The wipe + rebuild are driven the same way
 * `cli/seeds/rich-live.sh` drives a real dev server: as a ws client of the SAME
 * authoritative server the browser is looking at, via the real `lvtt game reset-world` /
 * `lvtt roster create-pilot` code paths (`runGame`/`runRoster`, imported directly rather
 * than shelled out to, so the flow stays in one `bun test` process — the CLI source
 * itself is untouched, only the invocation is in-process).
 *
 * The observer is a **player's** browser session, not the GM's — deliberately.
 * `reset_world` is GM-gated, so the CLI must authenticate as GM too; but the Game room
 * enforces one live connection per slot with reclaim-by-eviction — a fresh CLI GM login
 * **evicts** a simultaneously-open GM browser tab bound to the SAME "gm" slot (measured:
 * the browser's `/ws/game` socket gets `game_kicked` the instant the CLI's
 * `WsGameDriver.connect` reclaims the slot, before the reset command even runs). That is
 * correct behavior for the single-GM-connection model, but it means a GM watching their
 * OWN reset from a browser tab while ALSO driving it from a terminal will always
 * self-evict; the realistic shape (and the one that matters for "do connected players
 * see it") is the GM driving from the CLI while a PLAYER'S browser stays connected.
 * A player's own slot is itself one of the non-GM slots `reset_world` wipes, and — per
 * `backend/src/resetWorld.integration.test.ts`'s "watcher" proof — the room does NOT
 * force-disconnect a client whose slot was just wiped (no dedicated "you're gone" push,
 * matching the `delete_room` precedent); the socket just keeps receiving broadcasts.
 * This flow is the browser-tier version of that same proof.
 *
 * Surface under test: the player's pilot picker (`PilotPicker`, "SELECT PILOT"), which
 * lists only pilots this player's slot owns, live over `/ws/roster`. It goes from
 * "has a seeded pilot tile" → zero tiles (the reset) → "has the rebuilt pilot's tile"
 * (the reseed re-creates a pilot owned by the SAME slot id) — all without the page
 * ever navigating, reloading, or losing its ws connections.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer } from "./steps";
import { shotDir } from "./artifacts";
import { parseArgs } from "../../cli/src/args";
import { runGame } from "../../cli/src/game-cli";
import { runRoster } from "../../cli/src/roster-cli";

const chrome = resolveChrome();
const SHOTS = shotDir();

describe.skipIf(chrome === null)("live-world-reset Phase 3.2 — browser live-updates through reset+reseed", () => {
  let stack: Stack;
  let cliEnv: Record<string, string | undefined>;

  beforeAll(async () => {
    // Seed a dirty starting world (one pilot, "Recon", owned by the player slot) —
    // the thing the reset wipes.
    stack = await bootStack(chrome!, seedRoster());
    // Same Bun.serve instance backs both the http(s) frontend/API and the ws rooms
    // (single-origin, matches production) — swap the scheme to get the ws base the
    // CLI driver expects (mirrors how every *.integration.test.ts derives `serverUrl`
    // from a `Bun.serve` port: `ws://localhost:${port}`).
    const wsBase = stack.backendUrl.replace(/^http/, "ws");
    cliEnv = { LVTT_SERVER: wsBase, LVTT_HOST_KEY: "gm" };
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("reset_world wipes a player's picker live, then a rebuild appears live — no refresh, no restart, no eviction", async () => {
    const page = await stack.newPage();
    await loginAsPlayer(page, stack.frontendUrl);

    // The seeded pilot ("Recon", owned by this player's slot) shows as a tile before
    // anything happens.
    const recon = page.getByRole("button", { name: "Select pilot Recon" });
    await recon.waitFor({ timeout: 15000 });
    await page.screenshot({ path: `${SHOTS}/live-world-reset-1-seeded.png` });

    // ── The wipe: drive `lvtt game reset-world` (GM-authenticated over its OWN,
    // separate ws connection) against the SAME live server this player's browser is
    // connected to. The server is never restarted; this browser page's sockets are
    // never closed or reloaded — and, per the design note above, are never force-kicked
    // either, even though this player's own slot is one of the ones being wiped. ────
    const resetCode = await runGame(parseArgs(["game", "reset-world"]), true, cliEnv);
    expect(resetCode).toBe(0);

    // The browser reflects the wipe live over /ws/roster's `roster_change` broadcast —
    // no reload, no re-navigation. This is the load-bearing assertion.
    await waitFor(async () => (await recon.count()) === 0, 20000);
    // Only the "＋ New pilot" tile remains — a real empty state, not a stale render.
    await page.getByRole("button", { name: "Create a new pilot" }).waitFor({ timeout: 5000 });
    await page.screenshot({ path: `${SHOTS}/live-world-reset-2-wiped.png` });

    // ── The rebuild: reseed a fresh pilot owned by the SAME player slot id, over the
    // same live server (the shape `rich-live.sh` drives after its own reset_world
    // call — GM re-`define-slot`s the players, then creates pilots owned by them).
    // The underlying Game "slot" record for PLAYER_SLOT was wiped by the reset, but the
    // roster domain's `owner` is just a string id — independent of whether a live Game
    // slot with that id currently exists — so re-using it here re-attaches the rebuilt
    // pilot to this already-connected browser session without any re-login. ──────────
    const createCode = await runRoster(
      parseArgs([
        "roster",
        "create-pilot",
        "--callsign",
        "Ghost",
        "--name",
        "New Blood",
        "--owner",
        PLAYER_SLOT,
        "--pilot-id",
        "live-rebuild-1",
      ]),
      true,
      cliEnv,
    );
    expect(createCode).toBe(0);

    // The rebuilt pilot's tile appears live too — same sockets, same screen, still no reload.
    await page.getByRole("button", { name: "Select pilot Ghost" }).waitFor({ timeout: 20000 });
    await page.screenshot({ path: `${SHOTS}/live-world-reset-3-rebuilt.png` });

    await page.close();
  }, 30000);
});

/** Poll a (possibly async) predicate instead of a fixed sleep. */
async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await pred()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}
