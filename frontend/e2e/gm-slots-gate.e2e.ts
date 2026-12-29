/**
 * Flow — the GM gate around the SETTINGS page, proven at the browser tier. Two clients on one seeded world:
 *
 *   - **The GM half (positive).** A GM client opens the SETTINGS page and defines a real slot through
 *     the actual UI (typing a name, clicking "ADD"). The result is authoritative: it
 *     lands in the server's durable `GameState.slots` AND reaches a second, already-connected
 *     client live via `game_change` — never something this test invents client-side.
 *
 *   - **The player half (this is the part that carries the weight).** A player client must
 *     (a) LACK the affordance — SETTINGS is never even on the player's shell strip
 *     (SETTINGS is outside the player's rail page set; `PilotPicker` never imports it, and
 *     `canAdminSlots` self-gates it regardless), checked by DOM inspection, not by trusting
 *     `canAdminSlots`'s own unit test — and (b) be REJECTED SERVER-SIDE when it sends the wire
 *     message anyway, bypassing the UI entirely, by reaching into the page's own live,
 *     already-authenticated `/ws/game` socket and sending a raw `game_command { define_slot }`
 *     frame by hand. The UI hiding the button proves nothing about the wall —
 *     `GameRoom.handle`'s `isGm` gate is the wall, and this is what actually tests it.
 *
 * **Why this needs a witness, not a bare absence assertion (hollow-negative risk, CLAUDE.md
 * "Assertion races" shape (c)):** `GameRoom.handle`'s `if (!this.isGm(slotId)) return;` for
 * `game_command` returns BEFORE `applyWireCommand` ever runs — so a non-GM's `game_command` gets
 * ZERO reply of any kind (not even the routine `game_undo_state` a GM's own *rejected* command
 * still gets — that one comes from inside `applyWireCommand`, which the gate never reaches for a
 * non-GM sender). With no reply to wait on, "nothing happened" could just as easily mean "the
 * test read too early." The fix (mirrors `setPasswordEmit.integration.test.ts`'s gate test,
 * which hits the identical isGm-returns-early shape for `game_set_password`): send a `ping` on
 * the SAME connection right after the illicit frame. A single WebSocket delivers `onMessage` in
 * arrival order, and the gate check ahead of `game_command`'s handling is itself synchronous (no
 * `await` before its `return`) — so the player's `pong` landing proves the server already
 * finished processing the illicit frame that preceded it on the wire. Only once that positive
 * event lands do the surrounding absence assertions (no new slot, no broadcast) mean anything.
 *
 * **The positive control.** The GM half above drives the *UI* (clicking ADD) — a
 * different mechanism from the player half's hand-sent raw
 * frame. So the player-side "nothing happened" alone can't distinguish "the gate rejected it"
 * from "a typo'd message type / malformed payload / an unauthenticated socket would look
 * identical." The player-half test therefore ALSO sends the byte-identical
 * `game_command { define_slot }` shape, over the identical raw-send mechanism, in the same
 * established window — but from the GM's own socket — and proves THAT one lands (server state
 * gains the slot, the same already-connected player client sees a fresh `game_change`). Only
 * the sending socket's identity differs; a different `slotId` keeps it from being confused
 * with the player's rejected "hacked" slot. That converts the negative from "we observed
 * nothing" into "the mechanism demonstrably fires here and demonstrably does not fire there."
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { seedRoster } from "./seed";
import { awaitPicker, loginAsGm, loginAsPlayer, openApp, stripApp } from "./steps";

const chrome = resolveChrome();


/** Poll a predicate (ws settling / DOM mutation) instead of a fixed sleep. */
async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await pred()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * Install a WebSocket recorder BEFORE the page navigates (Playwright `addInitScript` runs
 * before any page script, on every navigation). Wraps the global `WebSocket` constructor so
 * every socket opened to a `/ws/game` URL is (1) kept reachable from later `page.evaluate`
 * calls (so a test can reach in and `.send()` on the app's OWN authenticated connection —
 * exactly what a modified/malicious client would do, never a second connection this test
 * opens itself) and (2) has every inbound frame's `type` recorded, so a test can assert on
 * "did a pong arrive" / "did a game_change arrive" without racing the app's own `onmessage`
 * handler (both listeners run independently; recording via `addEventListener` doesn't
 * interfere with the hook's `onmessage =` assignment).
 */
async function armGameSocketRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const NativeWebSocket = window.WebSocket;
    const w = window as unknown as { __gameSockets: WebSocket[]; __gameFrameTypes: string[] };
    w.__gameSockets = [];
    w.__gameFrameTypes = [];
    class RecordedWebSocket extends NativeWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (typeof url === "string" && url.includes("/ws/game")) {
          w.__gameSockets.push(this);
          this.addEventListener("message", (ev) => {
            try {
              const msg = JSON.parse(String((ev as MessageEvent).data)) as { type?: unknown };
              if (typeof msg.type === "string") w.__gameFrameTypes.push(msg.type);
            } catch {
              /* not JSON — ignore */
            }
          });
        }
      }
    }
    window.WebSocket = RecordedWebSocket as unknown as typeof WebSocket;
  });
}

/** Send a raw frame (already `JSON.stringify`d) on the page's own recorded `/ws/game` socket. */
async function sendRawOnGameSocket(page: Page, frame: unknown): Promise<void> {
  await page.evaluate((frameJson) => {
    const w = window as unknown as { __gameSockets: WebSocket[] };
    const ws = w.__gameSockets[w.__gameSockets.length - 1];
    if (ws === undefined) throw new Error("no recorded /ws/game socket found on this page");
    ws.send(frameJson);
  }, JSON.stringify(frame));
}

/** The recorded server→client frame TYPES seen so far on the page's `/ws/game` socket. */
async function recordedFrameTypes(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __gameFrameTypes: string[] }).__gameFrameTypes.slice());
}

describe.skipIf(chrome === null)("the GM gate around the SETTINGS page (gm-slot-admin-ui)", () => {
  let stack: Stack;

  beforeAll(async () => {
    // seedRoster() gives the player slot an owned pilot ("Recon") so it can reach the real
    // player shell (not just the picker) for the affordance-absence DOM check below —
    // a stronger proof than checking the picker alone.
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("GM half: a GM defines a slot through the real UI and it lands authoritatively", async () => {
    const gm = await stack.browser.newPage();
    await gm.setViewportSize({ width: 1280, height: 860 });
    await loginAsGm(gm, stack.frontendUrl);
    await gm.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });

    const player = await stack.browser.newPage();
    await armGameSocketRecorder(player);
    await player.setViewportSize({ width: 1280, height: 860 });
    await loginAsPlayer(player, stack.frontendUrl);
    // Land the player on the real shell (not just the picker) so the "no SETTINGS affordance"
    // check below is against the genuine player strip. Wait for a real strip button (PILOT) to
    // prove the shell has actually rendered — a `.count()` read before that would be its own
    // hollow negative (absent because it hasn't rendered yet, not because SETTINGS isn't there).
    await player.getByRole("button", { name: "Select pilot Recon" }).click();
    await stripApp(player, "PILOT").waitFor({ timeout: 15000 });

    // Open SETTINGS from the GM's strip (explicit click — no auto-open). The same `stripApp`
    // locator the player-side absence check reads, so that check is proven live here.
    await openApp(gm, "SETTINGS");
    await gm.getByLabel("ADD A SEAT").waitFor({ timeout: 10000 });

    // The player's baseline game_change count, captured right before the GM's define — the
    // window a later increase has to fall inside to mean anything (settle race, shape (a)).
    const beforeChangeCount = (await recordedFrameTypes(player)).filter((t) => t === "game_change").length;

    await gm.getByLabel("ADD A SEAT").fill("Bravo");
    await gm.getByRole("button", { name: "Add seat" }).click();

    // Real outcome #1: the row appears on the GM's own screen ONLY off the broadcast (there is no
    // optimistic local list), so waiting for it is itself a settle-race-safe proof the define
    // round-tripped through the server at all.
    const bravoRow = gm.locator(".gms-seat", { hasText: "Bravo" });
    await bravoRow.waitFor({ timeout: 8000 });

    // Real outcome #2: the server's OWN durable state — not anything this test derived —
    // now holds the new slot (the authoritative half of "lands in server state and/or
    // reaches the other client").
    const serverSlot = (stack.world.game.state.slots as Record<string, { name: string; role: string }>)["bravo"];
    expect(serverSlot).toBeDefined();
    expect(serverSlot?.name).toBe("Bravo");
    expect(serverSlot?.role).toBe("player");

    // Real outcome #3: the SECOND, already-connected client (the player, who did nothing)
    // received the change live over its own socket — proven by its own recorded inbound
    // frames, not by anything the GM's page reports.
    await waitFor(async () => {
      const count = (await recordedFrameTypes(player)).filter((t) => t === "game_change").length;
      return count > beforeChangeCount;
    });

    // Also verify (cheap, closes a real gap): the GM affordance genuinely does not render
    // for the player, checked by DOM inspection on the real shell — not by trusting
    // `canAdminSlots`'s own unit test. If this ever finds a SETTINGS strip button or page text
    // reachable from the player's shell, that's a real security finding, not a test-writing nit.
    expect(await stripApp(player, "SETTINGS").count()).toBe(0);
    expect(await player.getByText("WHO SITS AT THE TABLE", { exact: false }).count()).toBe(0);

    await gm.close();
    await player.close();
  }, 30000);

  test("player half: lacking the affordance is not the wall — an illicit game_command is dropped server-side", async () => {
    const player = await stack.browser.newPage();
    await armGameSocketRecorder(player);
    await player.setViewportSize({ width: 1280, height: 860 });
    await loginAsPlayer(player, stack.frontendUrl);
    // Wait for the real picker surface to render before reading the DOM — otherwise a "0
    // count" could just mean the page hasn't painted yet, its own hollow negative.
    await awaitPicker(player);

    // (a) The affordance genuinely isn't there, even at the picker — the SETTINGS page is never
    // mounted anywhere on the player's side of the app (the player strip has no SETTINGS page and
    // the picker doesn't import GmSlots at all; this isn't just canAdminSlots hiding content).
    expect(await stripApp(player, "SETTINGS").count()).toBe(0);

    // (b) — the part that carries the weight: bypass the UI entirely and hand-send the raw
    // wire message on the player's OWN authenticated `/ws/game` socket, exactly like a
    // modified client or a browser devtools console would.
    const slotsBefore = Object.keys(stack.world.game.state.slots as Record<string, unknown>).sort();
    // Baseline BEFORE the illicit send — the player's own join already produced its own
    // legitimate game_change (the `bind` → `broadcastChange` on connect), so the meaningful
    // assertion is "no ADDITIONAL game_change arrived", not "none ever arrived".
    const changeCountBefore = (await recordedFrameTypes(player)).filter((t) => t === "game_change").length;

    await sendRawOnGameSocket(player, {
      type: "game_command",
      actorId: PLAYER_SLOT,
      command: {
        type: "define_slot",
        actorId: PLAYER_SLOT,
        slotId: "hacked",
        name: "Hacked",
        role: "player",
      },
    });

    // THE WITNESS (see file header): a ping on the SAME connection, sent right after the
    // illicit frame. `GameRoom.handle`'s `isGm` gate for `game_command` returns synchronously
    // before ever reaching `applyWireCommand` for a non-GM sender, so there is no reply of any
    // kind to the illicit frame itself (not even the routine game_undo_state a GM's own
    // rejected command still gets) — the pong landing is what proves the server has already
    // finished (synchronously) processing the frame that preceded it on the wire, in order.
    await sendRawOnGameSocket(player, { type: "ping", t: 1 });
    await waitFor(async () => (await recordedFrameTypes(player)).includes("pong"));

    // Only NOW do these absences mean something (not a hollow negative): the illicit
    // define_slot was genuinely dropped, not just "not yet applied."
    const slotsAfter = Object.keys(stack.world.game.state.slots as Record<string, unknown>).sort();
    expect(slotsAfter).toEqual(slotsBefore); // no new slot — the reducer never ran
    expect((stack.world.game.state.slots as Record<string, unknown>)["hacked"]).toBeUndefined();
    // No ADDITIONAL game_change reached the very socket that sent the illicit frame either —
    // the gate rejected before any broadcast fired, not just before a reply to the sender.
    const changeCountAfter = (await recordedFrameTypes(player)).filter((t) => t === "game_change").length;
    expect(changeCountAfter).toBe(changeCountBefore);

    // ── POSITIVE CONTROL ─────────────────────────────────────────────────────────────
    // What this controls for: everything above proves the player's raw send left no trace,
    // but that "nothing happened" is ambiguous on its own — it would read identically if the
    // frame's `type` were typo'd, the payload malformed, or this socket not actually
    // authenticated. None of those would be "the GM gate did its job"; they'd just be a
    // broken test. So, in this SAME test, over the SAME established window, using the exact
    // SAME raw-send mechanism (a hand-built `game_command { define_slot }` frame on an
    // app-authenticated `/ws/game` socket via `page.evaluate`/`ws.send`) — only the sending
    // socket's identity now the GM's instead of the player's — the identical shape of frame
    // is sent and MUST land. A different slotId ("control-slot") keeps this from being
    // mistaken for the player's rejected "hacked" slot. If this half ever went red, it would
    // mean the mechanism itself stopped working (a harness break), which is exactly the
    // failure mode a bare "nothing happened" on the player side alone could never surface.
    const gmControl = await stack.browser.newPage();
    await armGameSocketRecorder(gmControl);
    await gmControl.setViewportSize({ width: 1280, height: 860 });
    await loginAsGm(gmControl, stack.frontendUrl);

    const controlChangeCountBefore = (await recordedFrameTypes(player)).filter((t) => t === "game_change").length;

    await sendRawOnGameSocket(gmControl, {
      type: "game_command",
      actorId: "gm",
      command: {
        type: "define_slot",
        actorId: "gm",
        slotId: "control-slot",
        name: "Control",
        role: "player",
      },
    });

    // Lands authoritatively: the server's OWN durable state gains the slot...
    await waitFor(() => (stack.world.game.state.slots as Record<string, { name: string }>)["control-slot"] !== undefined);
    expect((stack.world.game.state.slots as Record<string, { name: string }>)["control-slot"]?.name).toBe("Control");

    // ...AND the same already-connected player client (the identical "second client" this
    // test already proved got NOTHING from the player's own illicit send) receives a fresh
    // game_change for the GM's identically-shaped frame — the mechanism demonstrably fires
    // here, and demonstrably did not fire above.
    await waitFor(async () => {
      const count = (await recordedFrameTypes(player)).filter((t) => t === "game_change").length;
      return count > controlChangeCountBefore;
    });

    await gmControl.close();
    await player.close();
  }, 30000);
});
