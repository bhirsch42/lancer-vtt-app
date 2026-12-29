/**
 * The presence room (`/ws`), end to end over real websockets. `history.test.ts` covers the
 * presence reducer + `PresenceHistory` on their own; this covers the cross-cutting wiring
 * they can't reach:
 *
 *   - it re-serves the **real backend** on an ephemeral port — the actual `/ws`
 *     presence handler, the actual `PresenceHistory`, the real broadcast loop;
 *   - it connects **two real `WebSocket` clients** and decodes every server
 *     message they receive;
 *   - it proves **apply → broadcast → reconcile**: A sends `set_name`, and BOTH
 *     A and B observe the authoritative `presence` broadcast with the new name;
 *   - it proves **per-actor undo/redo**: A undoes its rename (B sees the revert),
 *     A redoes it (B sees it re-applied), and B has nothing of its own to undo.
 *
 * Mirrors the roster/encounter real-ws harness (`Bun.serve({ port: 0 })` +
 * `waitFor`), but drives raw `WebSocket`s directly since presence has no client
 * controller class.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  WS_PATH,
  decode,
  encode,
  type ClientMessage,
  type Participant,
  type ServerMessage,
  type WelcomeMessage,
} from "@lancer-vtt/shared";
// Isolate this file's default world folder before booting the real server — it always boots one.
import "./testWorldEnv";
import backend from "./index";

/** Poll a predicate until true (or time out) — the ws is async, settle on it. */
async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A raw presence client: the live socket, its assigned id, and every decoded message. */
type Client = {
  ws: WebSocket;
  id: string;
  received: ServerMessage[];
  send: (msg: ClientMessage) => void;
  /** The latest participant list this client was broadcast. */
  participants: () => Participant[];
  /** This client's last `undo_state` (canUndo/canRedo/labels). */
  undoState: () => Extract<ServerMessage, { type: "undo_state" }> | undefined;
}

async function connect(url: string): Promise<Client> {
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
  // The welcome handshake assigns this connection's id (== its actorId).
  await waitFor(() => received.some((m) => m.type === "welcome"));
  const welcome = received.find((m): m is WelcomeMessage => m.type === "welcome")!;
  return {
    ws,
    id: welcome.you.id,
    received,
    send: (msg) => ws.send(encode(msg)),
    participants: () => {
      const last = [...received].reverse().find((m) => m.type === "presence");
      return last ? (last as { participants: Participant[] }).participants : welcome.participants;
    },
    undoState: () =>
      [...received].reverse().find((m): m is Extract<ServerMessage, { type: "undo_state" }> => m.type === "undo_state"),
  };
}

/** The name a client currently sees for actor `id` in the broadcast participant list. */
function nameOf(c: Client, id: string): string | undefined {
  return c.participants().find((p) => p.id === id)?.name;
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

describe("presence room — apply → broadcast → reconcile + per-actor undo/redo (real ws)", () => {
  test("A's set_name broadcasts to BOTH clients; A's undo/redo round-trips and is actor-isolated", async () => {
    const a = await connect(url);
    const b = await connect(url);

    await waitFor(() => a.participants().some((p) => p.id === b.id) && b.participants().some((p) => p.id === a.id));
    const aOldName = nameOf(b, a.id);
    expect(aOldName).toBeDefined();

    a.send({ type: "command", command: { type: "set_name", actorId: a.id, name: "Ada Lovelace" } });
    // BOTH clients reconcile to the authoritative broadcast — the rename is shared state.
    await waitFor(() => nameOf(a, a.id) === "Ada Lovelace" && nameOf(b, a.id) === "Ada Lovelace");

    // A has something to undo now; B (which issued nothing) does not.
    await waitFor(() => a.undoState()?.canUndo === true);
    expect(a.undoState()?.undoLabel).toBe("set_name");
    expect(b.undoState()?.canUndo ?? false).toBe(false);

    a.send({ type: "undo" });
    await waitFor(() => nameOf(a, a.id) === aOldName && nameOf(b, a.id) === aOldName);
    await waitFor(() => a.undoState()?.canRedo === true);

    a.send({ type: "redo" });
    await waitFor(() => nameOf(a, a.id) === "Ada Lovelace" && nameOf(b, a.id) === "Ada Lovelace");

    a.ws.close();
    b.ws.close();
  });
});
