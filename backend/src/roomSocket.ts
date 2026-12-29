/**
 * @module roomSocket
 *
 * **The one place a ws frame leaves the server.** Every room hands its broadcasts to a
 * `RoomSocket`-shaped object; this module builds that object from a Hono `WSContext`, and
 * it is the only construction site (`index.ts` used to paste the identical
 * `{ send: (data) => ws.send(data) }` closure at three places).
 *
 * Why it exists at all: **Hono's `WSContext.send` returns `undefined`**, so it swallows
 * Bun's send return code, and Bun signals a dropped frame *only* through that code:
 *
 *  - `> 0` — bytes written, delivered/kernel-buffered.
 *  - `-1`  — QUEUED under backpressure. Delivered later. **Not an error**, no log; it
 *    self-heals when the reader drains.
 *  - `0`   — **the frame was SILENTLY DROPPED** (past Bun's ~16MiB per-socket
 *    `backpressureLimit`) or the socket is already CLOSING/CLOSED. On a drop the socket
 *    stays OPEN with no error, no close, and no drain notification — so a client whose
 *    reader stalls (wedged tab, closed laptop lid, a phone in a tunnel) misses an
 *    arbitrary subset of frames, keeps its connection, and diverges from the authority
 *    invisibly. Disproportionately the lost frames are the ones telling a client its own
 *    command was rejected. See `projects/backend-socket-reply-ceiling.md` Verdict 3.
 *
 * The fix is to read the code off `ws.raw` (the real `ServerWebSocket` —
 * `createBunWebSocket<ServerWebSocket>()` in `index.ts` exists for exactly this) and make
 * a drop **loud: log it, then close the socket.** Closing is the recovery, not a
 * punishment — a client that lost a frame is already out of sync, and the close forces a
 * reconnect into the `*_welcome` full-state resync path that every room already has.
 * Logging alone would leave the divergence in place.
 */

/**
 * The slice of Bun's `ServerWebSocket` this wrapper needs — the send **return code** and
 * the live buffer/readyState readings that Hono's `WSContext` doesn't surface. Declared
 * structurally (rather than importing Bun's type) so a unit test can pass a fake raw.
 */
export type RawServerSocket = {
  /** Bun's real `send`: `>0` bytes written, `-1` queued, `0` dropped. */
  send(data: string): number;
  close(code?: number, reason?: string): void;
  /** **Live** readyState (0 CONNECTING, 1 OPEN, 2 CLOSING, 3 CLOSED). */
  readonly readyState: number;
  getBufferedAmount(): number;
};

/**
 * The slice of Hono's `WSContext` this wrapper needs. Structural, so tests need no Hono.
 *
 * `raw` is **optional** in Hono's own types, and this module honors that: with no raw
 * there is no return code to check, so the wrapper degrades to a plain `ws.send`.
 *
 * Deliberately NOT used for `readyState`: `WSContext.readyState` is a value snapshotted
 * when the adapter built the context for the current event, not a live getter. Read
 * liveness off `raw` instead.
 */
export type WsContextLike = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  raw?: RawServerSocket;
};

/** OPEN, per the WebSocket readyState enum. */
const OPEN = 1;

/**
 * Close code + reason for a backpressure drop. `1011` (internal error) is a legal
 * server-initiated code; the client treats every close the same way — reconnect, re-hello,
 * take the `*_welcome` full state — so the code is for the operator reading logs, not for
 * client branching.
 */
const DROP_CLOSE_CODE = 1011;
const DROP_CLOSE_REASON = "frame dropped under backpressure";

/**
 * The connection surface the rooms consume. `send` is the whole of `RoomSocket`
 * (`commandRoom.ts`) — the command rooms never see `close`; `GameRoom` additionally
 * wants `close` to evict a kicked stale connection, and satisfying both shapes from one
 * helper is why `close` is exposed here. `RoomSocket` itself stays `send`-only: the
 * backpressure close lives *inside* this closure, which has `ws` in scope, so no room
 * code and no room type changes to make a drop loud.
 */
export type WiredSocket = {
  send(data: string): void;
  close(): void;
};

/**
 * Build the per-connection socket a room broadcasts through.
 *
 * @param ws     the Hono `WSContext` for this connection
 * @param label  the room label used in logs (`presence`, `roster`, `encounter`, `game`)
 * @param slotOf lazily read the bound slot id for the log line — lazy because two of the
 *               three call sites construct the socket *before* the join that assigns it
 */
export function roomSocketFor(
  ws: WsContextLike,
  label: string,
  slotOf: () => string | undefined = () => undefined,
): WiredSocket {
  return {
    send(data: string): void {
      const raw = ws.raw;
      // No raw (Hono types it optional; a non-Bun adapter or a test double) ⇒ no return
      // code exists to inspect. Send and stay quiet rather than pretend to check.
      if (raw === undefined) {
        ws.send(data);
        return;
      }
      const written = raw.send(data);
      // `> 0` delivered. `-1` queued under backpressure — delivered when the reader
      // drains, so it is deliberately silent: logging it would spam every slow client.
      if (written !== 0) return;
      // `0` is either a backpressure DROP or a send onto an already-CLOSING/CLOSED
      // socket. Only the first is news, and the readyState read must come off `raw`:
      // `WSContext.readyState` is a value snapshotted when the adapter built the context
      // for the current event, so it goes stale the moment anything closes the socket.
      if (raw.readyState !== OPEN) return;
      console.error(
        `${label}: ws frame DROPPED under backpressure (slot=${slotOf() ?? "unbound"}, ` +
          `bytes=${data.length}, buffered=${raw.getBufferedAmount()}) — closing to force a full-state resync`,
      );
      // **Deferred on purpose.** Bun runs the `close` handler SYNCHRONOUSLY (measured —
      // see roomSocket.test.ts), and that handler is `onClose` → `room.leave`, which
      // mutates the slot's `Set<RoomSocket>` and `CommandRoom`'s parallel `watermarks`
      // map. This `send` is called from inside `sendAll`'s iteration over that very set,
      // so closing inline would mutate two collections mid-fan-out. The microtask lets
      // the loop finish first.
      queueMicrotask(() => ws.close(DROP_CLOSE_CODE, DROP_CLOSE_REASON));
    },
    close(): void {
      ws.close();
    },
  };
}
