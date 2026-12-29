/**
 * **The ws server's `maxPayloadLength` cap**, proven against the REAL exported backend (`backend/src/index.ts`'s default `{ port, fetch, websocket }`), not a
 * hand-rolled harness.
 *
 * Why the real export, not a throwaway `Hono()` + `Bun.serve` (the shape most of this repo's
 * other real-ws integration tests use, e.g. `chatFeed.integration.test.ts`,
 * `ownershipGate.integration.test.ts`): a hand-rolled harness that itself sets
 * `maxPayloadLength` on its own `Bun.serve` call would only prove Bun honors the option — a
 * tautology that stays green even if the production cap were deleted from `index.ts`. This
 * file re-serves `backend.fetch` + `backend.websocket` (the mirrored pattern from
 * `presence.integration.test.ts` and `encounterIdTraversal.integration.test.ts`'s
 * `Bun.serve({ port: 0, fetch: backend.fetch, websocket: backend.websocket })`), so deleting
 * `maxPayloadLength` from the production `websocket` object genuinely reddens this test.
 *
 * The presence room (`/ws`) is the target surface: it's the one route with no hello/token
 * gate, so the frame-size behavior is observable without a login handshake standing between
 * the test and the cap. `maxPayloadLength` is set on the shared `websocket` handler object
 * that ALL FOUR ws routes are wired through (`roomWebSocket` in `index.ts`), so proving it on
 * presence proves it for the shared config every route rides.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { WS_PATH, decode, encode, type ClientMessage, type ServerMessage, type WelcomeMessage } from "@lancer-vtt/shared";
// Isolate this file's default world folder before booting the real server.
import "./testWorldEnv";
import backend, { MAX_WS_PAYLOAD_BYTES } from "./index";

/** Poll a predicate until true (or time out) — the ws is async, settle on it. */
async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/**
 * Open a presence socket, collect every decoded server message it is sent, and settle on
 * its `welcome` (which carries this connection's self-assigned presence id).
 */
async function openClient(url: string): Promise<{ ws: WebSocket; received: ServerMessage[]; welcome: WelcomeMessage }> {
  const ws = new WebSocket(url);
  const received: ServerMessage[] = [];
  ws.addEventListener("message", (ev) => {
    try {
      received.push(decode<ServerMessage>(String(ev.data)));
    } catch {
      /* ignore undecodable frames */
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("ws error")));
  });
  await waitFor(() => received.some((m) => m.type === "welcome"));
  return { ws, received, welcome: received.find((m): m is WelcomeMessage => m.type === "welcome")! };
}

/**
 * The set of names this client was ever broadcast for participant `id`.
 *
 * The presence reducer **clamps a name to 40 characters** (`set_name` in
 * `shared/src/index.ts`), so an assertion phrased as "no participant is ever named
 * `<the 4 MiB string>`" is a tautology — it cannot match whether the cap is in force or
 * not. The observable that actually discriminates is the *set of names the sender's
 * participant took*, which is what this returns.
 */
function namesSeenFor(received: ServerMessage[], id: string): Set<string> {
  return new Set(
    received
      .filter((m) => m.type === "presence")
      .flatMap((m) => m.participants.filter((p) => p.id === id).map((p) => p.name)),
  );
}

let server: ReturnType<typeof Bun.serve>;
let url: string;

beforeAll(() => {
  const b = backend as { fetch: (req: Request, server: unknown) => Response | Promise<Response>; websocket: unknown };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  url = `ws://localhost:${server.port}${WS_PATH}`;
});

afterAll(() => {
  server.stop(true);
});

describe("MAX_WS_PAYLOAD_BYTES — the real backend's shared websocket handler (real ws)", () => {
  test("POSITIVE CONTROL: a normal, well-under-cap frame on the socket is processed normally", async () => {
    const { ws, received, welcome } = await openClient(url);

    const send = (msg: ClientMessage) => ws.send(encode(msg));
    send({ type: "command", command: { type: "set_name", actorId: welcome.you.id, name: "control-name" } });

    await waitFor(() =>
      received.some(
        (m) => m.type === "presence" && m.participants.some((p) => p.id === welcome.you.id && p.name === "control-name"),
      ),
    );

    ws.close();
  });

  test("a frame just over MAX_WS_PAYLOAD_BYTES is refused: never processed, and the socket closes", async () => {
    // A SECOND socket in the same presence room, opened BEFORE the over-cap send and left
    // open for the whole test — it, not the sender, is the witness for "never processed".
    // The sender is torn down by the cap, so asking *it* whether the command landed proves
    // almost nothing (a dead socket receives nothing either way). Presence is a shared
    // authoritative broadcast, so a processed `set_name` would reach the observer.
    const observer = await openClient(url);

    const { ws, received, welcome } = await openClient(url);
    let closeCode: number | undefined;
    ws.addEventListener("close", (ev) => {
      closeCode = ev.code;
    });

    // The observer is a PROVEN-LIVE witness, not just an open socket: an in-cap `set_name`
    // from this same sender must reach it as a `presence` broadcast first. Without this, a
    // silently-broken observer would make the absence assertion at the bottom vacuous.
    const controlName = "observer-liveness-control";
    ws.send(encode({ type: "command", command: { type: "set_name", actorId: welcome.you.id, name: controlName } }));
    await waitFor(() => namesSeenFor(observer.received, welcome.you.id).has(controlName));
    // Everything the observer receives from here on is strictly after that proof.
    const afterControl = observer.received.length;

    // A `set_name` command whose `name` alone pushes the encoded frame just past the cap —
    // shaped like a real (if absurd) command, not an arbitrary raw blob.
    const overCapName = "z".repeat(MAX_WS_PAYLOAD_BYTES + 1);
    const overCapFrame = encode({ type: "command", command: { type: "set_name", actorId: welcome.you.id, name: overCapName } });
    expect(overCapFrame.length).toBeGreaterThan(MAX_WS_PAYLOAD_BYTES);
    ws.send(overCapFrame);

    // The socket must close in reaction to the oversized frame — Bun's `maxPayloadLength`
    // rejection is a connection-level event, not a reply message. Observed (not assumed):
    // Bun does NOT send a WS close frame for an over-`maxPayloadLength` frame — it tears down
    // the TCP connection directly, which the client's `WebSocket` reports as **1006** ("abnormal
    // closure" — no close frame received). This was confirmed to be the CAP firing, not an
    // unrelated error, by temporarily raising `maxPayloadLength` 1000x on this exact harness:
    // with the cap effectively disabled, this same oversized send produces NO close at all (the
    // `waitFor` below times out instead) — so 1006 only appears when the cap is actually in force.
    await waitFor(() => closeCode !== undefined, 3000);
    expect(closeCode).toBe(1006);

    // CLOSE THE WINDOW: the observer must see the sender *depart* the presence room — a
    // broadcast the server can only emit after it has finished with that connection, and
    // therefore strictly after it would have processed the over-cap frame. This does double
    // duty: it proves the observer is still live at read time, and it bounds the absence
    // assertion below (a processed rename would necessarily have been broadcast BEFORE the
    // departure, so "not seen by now" means "never happened").
    const departed = () =>
      observer.received
        .slice(afterControl)
        .some((m) => m.type === "presence" && !m.participants.some((p) => p.id === welcome.you.id));
    await waitFor(departed, 3000);
    // A last beat on top, so a late broadcast would still have landed before the read.
    await new Promise((r) => setTimeout(r, 50));

    // The over-cap command was never processed. The observer — live throughout, proven to
    // receive this sender's presence broadcasts, and already past the sender's departure —
    // only ever saw the sender's participant hold its two legitimate names: the `Pilot-N`
    // it joined under and the in-cap control. A third entry here IS the over-cap rename
    // having landed. (Asserting the exact set rather than "never named <the 4 MiB string>"
    // is what makes this discriminating — see {@link namesSeenFor} on the 40-char clamp;
    // measured at fix-minus, the uncapped server puts a 40-char `"zzz…"` in this set.)
    expect(namesSeenFor(observer.received, welcome.you.id)).toEqual(
      new Set([`Pilot-${welcome.you.id}`, controlName]),
    );
    // Same read on the torn-down sender's own socket (weak on its own — a cheap extra).
    expect(namesSeenFor(received, welcome.you.id)).toEqual(new Set([`Pilot-${welcome.you.id}`, controlName]));

    observer.ws.close();
  });
});
