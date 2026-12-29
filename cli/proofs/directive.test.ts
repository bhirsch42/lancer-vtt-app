/**
 * GM directives over the `lvtt directive` command surface (Increment 6, Story E + targeting).
 * Ported from `cli/scripts/directive.sh`.
 *
 * Two players (alice, bob) hold live `/ws/game` connections while the GM fires directives with the
 * real CLI (host key; directives are GM-only):
 *  - `banner --target all --tone narration` banners BOTH players (standing view-state, persisted, tone included);
 *  - `banner --target alice` pins a banner on ONLY alice (single-slot target, durable channel);
 *  - `glitch --target bob` fires a one-shot FX at ONLY bob (ephemeral: not persisted, not replayed);
 *  - `fx shake --target all` fires a GENERIC effect by name (a new effect needs no protocol change).
 *
 * The bash script printed what its listeners received and asserted nothing, and its listeners sent
 * the retired `game_hello { slotId }`, which the token-only ws path refuses, so their log was empty.
 * Here the listeners REST-login for a token first, and every claim in the script's narration is an
 * assertion: what each client received, what persisted to `session.json`, and (after a restart)
 * that a reconnecting player gets the standing view-state back but no replayed FX.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { GAME_LOGIN_PATH, type GameLoginResponse } from "@lancer-vtt/shared";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;
/** `lvtt directive <verb>` as the GM, with the script's explicit `--url` at `/ws/game` (the harness's `LVTT_URL` names `/ws/encounter`). */
const directive = (...args: string[]) => gm("directive", ...args, "--url", `${world.server}/ws/game`, "--json");
const clients: Listener[] = [];

beforeEach(async () => {
  world = await ProofWorld.up({ playerSlots: ["alice", "bob"], worldName: "Directive Demo" });
  gm = world.gm;
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.ws.close();
  await world.down();
});

const ALL_BANNER = { text: "Hold the ridge.", tone: "narration" };
const BANNER = { text: "The vault door grinds open." };

/** A live player client on `/ws/game`: REST-login for a token, then a token-only `game_hello`. */
type Listener = { ws: WebSocket; messages: JsonRecord[] };

async function waitFor(pred: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

async function listen(slotId: string): Promise<Listener> {
  const res = await fetch(`${world.server.replace(/^ws/, "http")}${GAME_LOGIN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slotId }),
  });
  expect(res.status).toBe(200);
  const { token } = (await res.json()) as GameLoginResponse;
  const ws = new WebSocket(`${world.server}/ws/game`);
  const client: Listener = { ws, messages: [] };
  clients.push(client);
  ws.onmessage = (ev) => void client.messages.push(JSON.parse(String(ev.data)));
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error(`ws open failed for ${slotId}`));
  });
  ws.send(JSON.stringify({ type: "game_hello", token }));
  await waitFor(() => client.messages.some((m) => m.type === "game_welcome" || m.type === "game_reject"), `${slotId} welcome`);
  const welcome = client.messages.find((m) => m.type === "game_welcome");
  expect(welcome?.slotId).toBe(slotId);
  return client;
}

const views = (c: Listener) => c.messages.filter((m) => m.type === "game_view").map((m) => m.viewState);
const fx = (c: Listener) => c.messages.filter((m) => m.type === "game_fx_event").map((m) => m.directive);
const welcomeView = (c: Listener) => c.messages.find((m) => m.type === "game_welcome")!.viewState;

async function persistedSlots(): Promise<Record<string, JsonRecord>> {
  return JSON.parse(await readFile(join(world.dir, "session.json"), "utf8")).state.slots;
}

test("directive: narration banner all, banner alice only, glitch bob only, generic fx all; standing view persists, FX does not", async () => {
  const alice = await listen("alice");
  const bob = await listen("bob");

  // banner --target all --tone narration: both players get the narration banner.
  const all = expectOk(await directive("banner", "--target", "all", "--text", ALL_BANNER.text, "--tone", "narration")).json!;
  expect(all).toMatchObject({ ok: true, directive: "banner", target: "all", banner: ALL_BANNER });

  // banner --target alice: single-slot target on the durable channel.
  const banner = expectOk(await directive("banner", "--target", "alice", "--text", BANNER.text)).json!;
  expect(banner).toMatchObject({ ok: true, directive: "banner", target: { slotIds: ["alice"] }, banner: BANNER });

  // glitch --target bob: one-shot FX at bob only.
  const glitch = expectOk(await directive("glitch", "--target", "bob")).json!;
  expect(glitch).toMatchObject({ ok: true, directive: "glitch", target: { slotIds: ["bob"] } });

  // fx shake --target all: a generic effect by name, payload carried through untouched.
  const shake = expectOk(await directive("fx", "shake", "--target", "all", "--payload", '{"intensity":3}')).json!;
  expect(shake).toMatchObject({ ok: true, directive: "shake", target: "all", payload: { intensity: 3 } });

  // The server sends in order, so once `shake` (the last directive) has reached a client, every
  // earlier directive meant for it has too, and anything absent was never sent to it.
  const SHAKE = { type: "shake", payload: { intensity: 3 } };
  await waitFor(() => fx(alice).length > 0 && fx(bob).some((d) => d.type === "shake"), "shake at both clients");

  // What the live clients received.
  expect(views(alice)).toEqual([
    { activeBanner: ALL_BANNER },
    { activeBanner: BANNER },
  ]);
  expect(views(bob)).toEqual([{ activeBanner: ALL_BANNER }]);
  expect(fx(alice)).toEqual([SHAKE]);
  expect(fx(bob)).toEqual([{ type: "glitch" }, SHAKE]);

  // The standing view-state persisted into session.json; the FX did not.
  const slots = await persistedSlots();
  expect(slots.alice!.viewState).toEqual({ activeBanner: BANNER });
  expect(slots.bob!.viewState).toEqual({ activeBanner: ALL_BANNER });
  const onDisk = await readFile(join(world.dir, "session.json"), "utf8");
  expect(onDisk).not.toContain("glitch");
  expect(onDisk).not.toContain("shake");

  // Durable vs ephemeral across a restart: a reconnecting player gets the banner back in its
  // tone (welcome carries the view-state) and is not replayed any FX.
  for (const c of clients.splice(0)) c.ws.close();
  await world.restart();
  const alice2 = await listen("alice");
  const bob2 = await listen("bob");
  expect(welcomeView(alice2)).toEqual({ activeBanner: BANNER });
  expect(welcomeView(bob2)).toEqual({ activeBanner: ALL_BANNER });
  // A GM round trip after both joined: any replayed FX would have been sent before it lands.
  expectOk(await directive("banner", "--target", "all", "--clear"));
  await waitFor(() => views(alice2).length > 0 && views(bob2).length > 0, "post-restart views");
  expect(fx(alice2)).toEqual([]);
  expect(fx(bob2)).toEqual([]);
});
