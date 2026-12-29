/**
 * The **token ↔ slot ↔ actorId** binding under server-authoritative identity, validated
 * end to end: the undo stack stays intact across a reconnect within a server lifetime.
 *
 * **The settled mapping: the verified slot id IS the actorId.** A client authenticates
 * over `/ws/game` (here: the GM host key, which bootstraps + binds the `gm` slot) and
 * receives a **reclaim token**. It then opens `/ws/roster`, presents that token in a
 * `roster_hello`, and the room **binds the socket to the verified slot** — the slot id is
 * the `actorId` every command is attributed to. The wire envelope no longer carries an
 * `actorId` (the server stamps it from the bound slot), so a client can't spoof identity.
 * The room keys its **per-actor undo stacks** by that bound slot id, and a `leave` only
 * drops the *socket* — the history (and its undo stacks) lives on the room. So when a
 * client drops and reconnects (presenting the SAME token → reclaiming the SAME slot), it
 * keeps the same actorId, and its undo stack is exactly where it left it.
 *
 * This proves it against the **real roster room over real websockets**: authenticate to
 * get a token, connect + make an edit, drop, reconnect with the same token, and undo —
 * the undo reverses *its own* edit (the stack survived the reconnect). It drives the wire
 * messages directly (rather than `RemoteRosterController`) to exercise the hello-gated
 * token-bind path the Game-room login establishes.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { WS_ROSTER_PATH, WS_GAME_PATH, encode, decode } from "@lancer-vtt/shared";
import type { RosterServerMessage } from "@lancer-vtt/shared";
import { pilotScope, type RosterCommand, type RosterState } from "@lancer-vtt/domain";
// Isolate this file's default world folder before booting the real server.
import "../../../../backend/src/testWorldEnv";
import backend from "../../../../backend/src/index";
import { restLogin } from "./restLogin";

/**
 * A raw-ws roster client that authenticates by presenting a reclaim `token` in its
 * opening `roster_hello`. The room binds the socket to the token's
 * verified slot; commands/undo carry NO actorId (the server stamps the bound slot).
 */
class SlotClient {
  readonly ws: WebSocket;
  state: RosterState | null = null;
  constructor(url: string, readonly token: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<RosterServerMessage>(String(ev.data));
      if (msg.type === "roster_welcome") this.state = msg.state as RosterState;
      else if (msg.type === "roster_change") this.state = msg.state as RosterState;
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => {
        // Hello-gated bind: the FIRST message must present the token.
        this.ws.send(encode({ type: "roster_hello", token: this.token }));
        res();
      });
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    await waitFor(() => this.state !== null); // welcome seeded (the bind succeeded)
  }
  command(command: RosterCommand): void {
    // No actorId on the wire — the server attributes it to the bound slot.
    this.ws.send(encode({ type: "roster_command", seq: 1, command }));
  }
  undo(scope?: string): void {
    // The client names the undo sub-partition; the server walks that scope's stack (an
    // undefined scope is the default `""`).
    this.ws.send(encode({ type: "roster_undo", scope }));
  }
  close(): void {
    this.ws.close();
  }
}

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/**
 * Authenticate over `/ws/game` as the GM (host key "gm") and resolve the issued reclaim
 * token + bound slot id. A fresh in-memory game bootstraps a `gm` slot on the first
 * host-key hello, so the bound slot id (the actorId) is `"gm"`.
 */
async function gmLogin(gameUrl: string): Promise<{ token: string; slotId: string }> {
  // Two-step: REST-login as the GM (host key); the ws is token-only.
  const out = await restLogin({ hostKey: "gm" }, gameUrl);
  if (!out.ok) throw new Error(`game login failed: ${out.error.reason ?? out.error.status}`);
  return { token: out.value.token, slotId: out.value.slotId };
}

let server: ReturnType<typeof Bun.serve>;
let url: string;
let token: string;
let slotId: string;

beforeAll(async () => {
  const b = backend as { fetch: (req: Request, server: unknown) => Response | Promise<Response>; websocket: unknown };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  url = `ws://localhost:${server.port}${WS_ROSTER_PATH}`;
  ({ token, slotId } = await gmLogin(`ws://localhost:${server.port}${WS_GAME_PATH}`));
});

afterAll(() => {
  server.stop(true);
});

describe("Increment 3 — token binds the slot/actorId; undo survives reconnect (real ws)", () => {
  test("an edit by the bound slot is undoable after a drop+reconnect (same token reclaims the slot)", async () => {
    // First connection, bound to the slot by the token — make an edit. The command's
    // own `actorId`/`owner` are server-stamped from the bound slot id.
    const a1 = new SlotClient(url, token);
    await a1.open();
    a1.command({ type: "create_pilot", actorId: slotId, pilotId: "pa", callsign: "Reaper", name: "Jane", owner: slotId });
    await waitFor(() => a1.state!.pilots["pa"] !== undefined);
    a1.command({ type: "set_level", actorId: slotId, pilotId: "pa", level: 3 });
    await waitFor(() => a1.state!.pilots["pa"]?.level === 3);

    // Drop the socket (the player disconnects). The room's per-actor undo stack for the
    // bound slot lives on the room, not the socket — it survives the leave.
    a1.close();

    // Reconnect presenting the SAME token (the reclaim). New socket, same verified slot.
    const a2 = new SlotClient(url, token);
    await a2.open();
    // The reconnected client sees the authoritative state (level 3 persisted).
    expect(a2.state!.pilots["pa"]?.level).toBe(3);

    // Undo — the stack survived: it reverses the slot's last edit (level 3 → 0, a fresh
    // pilot's default level). The `set_level` is a pilot-record edit, so the client names
    // the pilot scope. If the stack had been lost on disconnect, this
    // undo would be a no-op and level would stay 3.
    a2.undo(pilotScope("pa"));
    await waitFor(() => a2.state!.pilots["pa"]?.level === 0);
    expect(a2.state!.pilots["pa"]?.level).toBe(0);

    a2.close();
  });
});
