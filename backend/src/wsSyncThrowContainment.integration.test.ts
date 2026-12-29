/**
 * PERMANENT REGRESSION PIN — a **synchronous** throw in a ws command handler must not kill
 * the backend process.
 *
 * A dispatch written as `void Promise.resolve(room.handle(...)).catch(…)` guards only the
 * **asynchronous** limb: `room.handle(...)` is evaluated *before* `Promise.resolve` is ever
 * called, so a synchronous throw from anywhere inside command handling propagates out of
 * `dispatch`, out of `onMessage`, past Bun's websocket handler, and terminates the server
 * process — one malformed frame from one authenticated socket ends the game night. Both
 * dispatch sites (the shared `roomWebSocket` helper and the bespoke `/ws/game` handler) wrap
 * the call in a `try`/`catch` routing to the *same* error handler as the `.catch`.
 *
 * **This test MUST spawn the real entrypoint as a child process.** The house real-ws harness
 * (`Bun.serve({ port: 0, fetch: backend.fetch, websocket: backend.websocket })`) is the one
 * runtime in which this defect is *invisible*: a server served that way survives an uncaught
 * exception in a websocket handler, so a test written that way passes with the entire fix
 * absent and proves nothing. Measured against three runtimes, the identical frame killed
 * `bun run backend/src/index.ts` and the `bun build`-ed deployed artifact, and left the
 * in-process harness untouched. Do not "simplify" this file onto `Bun.serve`.
 *
 * The liveness assertion is three-part and all three are needed: the child is still alive (alone,
 * this passes against a wedged server), a **fresh** connection is still accepted (alone, this
 * passes against a server that dropped every existing connection), and an **already-open
 * bystander** socket still round-trips. `{type:"ping"}` → `pong` is the cheapest round-trip on the
 * encounter socket — note that a hand-made `add_combatant` payload silently no-ops here (no
 * broadcast, no rejection), which reads as a dead socket and is not one.
 *
 * Guard behavior is **log-and-survive, symmetric with the async path**: the error is logged with
 * room/frame context, the sender's socket stays open, and **no rejection frame is sent** —
 * because the async `.catch` sends nothing either. Symmetry is the target; the two paths should
 * be indistinguishable from the outside. A per-room rejection frame is deliberately out of scope:
 * it needs per-socket watermark state the dispatcher doesn't own.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WS_ENCOUNTER_PATH,
  WS_GAME_PATH,
  encode,
  decode,
  type EncounterServerMessage,
  type GameServerMessage,
} from "@lancer-vtt/shared";

const INDEX = new URL("./index.ts", import.meta.url).pathname;
const GM_TOKEN = "tok-gm";
const ENCOUNTER_ID = "sync-throw-enc";
/** Bun's auto-serve announces the real bound port here when spawned with `PORT=0`. */
const PORT_LINE = /Started development server: http:\/\/localhost:(\d+)/;

/**
 * Seed a world with a GM slot **and a token**, written straight to `session.json` before boot.
 * Same bootstrap `cli/scripts/_world-harness.sh` uses, plus the `tokens` entry so a socket can
 * join without going through the host-key login.
 */
function seedWorld(): string {
  const dir = mkdtempSync(join(tmpdir(), "lvtt-syncthrow-world-"));
  const session = {
    state: {
      schemaVersion: 1,
      id: "game",
      name: "Sync Throw Containment",
      passwordHash: null,
      tableScene: { kind: "narrative" },
      slots: {
        gm: { id: "gm", name: "GM", role: "gm", viewState: { activeBanner: null } },
      },
    },
    tokens: { gm: GM_TOKEN },
  };
  writeFileSync(join(dir, "session.json"), `${JSON.stringify(session, null, 2)}\n`);
  return dir;
}

/** Drain a spawned stream into an accumulator so it can be read while the child is still alive. */
async function pump(stream: ReadableStream<Uint8Array>, sink: (chunk: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    sink(decoder.decode(value, { stream: true }));
  }
}

async function waitFor(pred: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out: ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function settle(ms = 250): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** An authenticated `/ws/encounter` client against the spawned child. */
class Client {
  readonly ws: WebSocket;
  readonly received: EncounterServerMessage[] = [];
  closed = false;
  constructor(port: number) {
    this.ws = new WebSocket(`ws://localhost:${port}${WS_ENCOUNTER_PATH}`);
    this.ws.addEventListener("message", (ev) => {
      this.received.push(decode<EncounterServerMessage>(String(ev.data)));
    });
    this.ws.addEventListener("close", () => {
      this.closed = true;
    });
  }
  async join(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "encounter_join", encounterId: ENCOUNTER_ID, token: GM_TOKEN }));
    await waitFor(() => this.has("encounter_welcome"), "encounter_welcome");
  }
  /** The round-trip liveness probe: `ping` → `pong`, the cheapest one on this socket. */
  async roundTrips(): Promise<boolean> {
    const before = this.received.filter((m) => m.type === "pong").length;
    this.ws.send(encode({ type: "ping", t: Date.now() }));
    try {
      await waitFor(() => this.received.filter((m) => m.type === "pong").length > before, "pong", 2000);
      return true;
    } catch {
      return false;
    }
  }
  has(type: EncounterServerMessage["type"]): boolean {
    return this.received.some((m) => m.type === type);
  }
  /** Send raw wire text — the payloads under test are deliberately malformed, so they don't typecheck. */
  sendRaw(frame: unknown): void {
    this.ws.send(JSON.stringify(frame));
  }
  close(): void {
    this.ws.close();
  }
}

/**
 * A GM-authenticated `/ws/game` client — the **bespoke** dispatch site, which is not reachable
 * through `roomWebSocket` and carries its own copy of the guard.
 */
class GameClient {
  readonly ws: WebSocket;
  readonly received: GameServerMessage[] = [];
  closed = false;
  constructor(port: number) {
    this.ws = new WebSocket(`ws://localhost:${port}${WS_GAME_PATH}`);
    this.ws.addEventListener("message", (ev) => {
      this.received.push(decode<GameServerMessage>(String(ev.data)));
    });
    this.ws.addEventListener("close", () => {
      this.closed = true;
    });
  }
  async join(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "game_hello", token: GM_TOKEN }));
    await waitFor(() => this.received.some((m) => m.type === "game_welcome"), "game_welcome");
  }
  async roundTrips(): Promise<boolean> {
    const before = this.received.filter((m) => m.type === "pong").length;
    this.ws.send(encode({ type: "ping", t: Date.now() }));
    try {
      await waitFor(
        () => this.received.filter((m) => m.type === "pong").length > before,
        "pong",
        2000,
      );
      return true;
    } catch {
      return false;
    }
  }
  sendRaw(frame: unknown): void {
    this.ws.send(JSON.stringify(frame));
  }
  close(): void {
    this.ws.close();
  }
}

let proc: ReturnType<typeof Bun.spawn>;
let port: number;
let stdout = "";
let stderr = "";

beforeAll(async () => {
  const world = seedWorld();
  proc = Bun.spawn(["bun", INDEX], {
    env: {
      ...process.env,
      PORT: "0",
      LVTT_WORLD: world,
      LVTT_HOST_KEY: "gm",
      // The seeded world carries no sidecar pack; the boot backstop would otherwise refuse.
      LVTT_ALLOW_SIDECARLESS: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  void pump(proc.stdout as ReadableStream<Uint8Array>, (c) => (stdout += c));
  void pump(proc.stderr as ReadableStream<Uint8Array>, (c) => (stderr += c));
  await waitFor(() => PORT_LINE.test(stdout + stderr), "the child to announce its bound port", 15000);
  port = Number(PORT_LINE.exec(stdout + stderr)?.[1]);
});

afterAll(() => {
  proc?.kill();
});

describe("a synchronous throw in a ws command handler (the real entrypoint, spawned)", () => {
  test("is contained: the process survives, both sockets keep working, fresh connections are accepted", async () => {
    const sender = new Client(port);
    const bystander = new Client(port);
    await Promise.all([sender.join(), bystander.join()]);
    expect(await bystander.roundTrips()).toBe(true); // the probe itself works pre-throw

    // The frame: `command: null` throws synchronously at `stampActor` (`commandRoom.ts`, reading
    // `command.type` off null) — before any `await`, so it is a genuine synchronous throw and
    // never becomes a rejected promise the `.catch` limb could see.
    sender.sendRaw({ type: "encounter_command", command: null, seq: 1 });
    await settle();

    // (1) the child is still alive — `exitCode` stays null until it exits.
    expect(proc.exitCode).toBeNull();

    // (2) an already-open bystander still round-trips, and was never disturbed.
    expect(bystander.closed).toBe(false);
    expect(await bystander.roundTrips()).toBe(true);

    // (3) a *fresh* connection is still accepted and can complete the join handshake.
    const latecomer = new Client(port);
    await latecomer.join();
    expect(await latecomer.roundTrips()).toBe(true);

    // Symmetric with the async path: the sender's own socket stays OPEN and gets no
    // rejection frame, exactly as an async `.catch` would leave it.
    expect(sender.closed).toBe(false);
    expect(sender.ws.readyState).toBe(WebSocket.OPEN);
    expect(await sender.roundTrips()).toBe(true);
    expect(sender.has("encounter_command_rejected")).toBe(false);

    // The error is logged with room context, not swallowed — the child's stderr carries it.
    expect(stderr).toContain("handle failed");

    sender.close();
    bystander.close();
    latecomer.close();
  }, 30000);

  test("the other Finding-D malformed payloads are contained too", async () => {
    // Several other payload shapes throw inside command handling. The guard makes every one of
    // them non-fatal at a stroke — that breadth is the whole win, so pin it rather than only the
    // one frame the reproduction used. (Converting the individual throw sites to the `Result`
    // channel stays deferred.)
    const client = new Client(port);
    await client.join();
    for (const frame of [
      { type: "encounter_command", command: { type: "batch", commands: null }, seq: 2 },
      { type: "encounter_command", command: { type: "batch", commands: [null] }, seq: 3 },
      { type: "encounter_intent", intent: null },
      { type: "encounter_intent", intent: { type: "request_attack", attacker: "nobody" } },
      { type: "encounter_move_preview", preview: { cells: null } },
    ]) {
      client.sendRaw(frame);
      await settle(120);
      expect(proc.exitCode).toBeNull();
    }
    expect(client.closed).toBe(false);
    expect(await client.roundTrips()).toBe(true);
    client.close();
  }, 30000);

  test("the bespoke /ws/game dispatch site is guarded too", async () => {
    // `/ws/game` is NOT served through `roomWebSocket` — it is a hand-written handler carrying
    // its own copy of the dispatch, so it needs its own witness rather than inheriting the one
    // above. The reachable synchronous throw here is a malformed FX `target`: the `game_fx` case
    // calls `fireFx` synchronously (no `await` anywhere before it), and `targetSockets` does
    // `new Set(target.slotIds)`, which throws a TypeError on a non-iterable. Verified to kill the
    // unguarded child, exactly as the encounter frame does.
    const gm = new GameClient(port);
    await gm.join();
    expect(await gm.roundTrips()).toBe(true);

    gm.sendRaw({ type: "game_fx", target: { slotIds: 7 }, directive: { type: "shake" } });
    await settle();

    expect(proc.exitCode).toBeNull();
    expect(gm.closed).toBe(false);
    expect(await gm.roundTrips()).toBe(true);
    expect(stderr).toContain("game: handle failed");

    // A fresh connection is still accepted on the OTHER socket family too — one room's throw
    // must not take the server down for the rest.
    const encounter = new Client(port);
    await encounter.join();
    expect(await encounter.roundTrips()).toBe(true);

    gm.close();
    encounter.close();
  }, 30000);

  test("the ASYNC rejection limb still logs and survives, indistinguishably from the sync one", async () => {
    // The `try` must not cost the `.catch`. `game_command` routes to `applyWireCommand`, which
    // IS `async`, so a `command: null` throws *inside* the async function and surfaces as a
    // REJECTED PROMISE rather than a synchronous throw — which is also why this frame, unlike
    // the `game_fx` one above, never killed an unguarded server.
    //
    // The target is symmetry, so this asserts the same outcomes the sync cases do: logged with
    // room context, process alive, socket open, no rejection frame back to the sender.
    const gm = new GameClient(port);
    await gm.join();
    const errorsBefore = stderr.split("game: handle failed").length - 1;

    gm.sendRaw({ type: "game_command", command: null });
    await settle();

    expect(stderr.split("game: handle failed").length - 1).toBeGreaterThan(errorsBefore);
    expect(proc.exitCode).toBeNull();
    expect(gm.closed).toBe(false);
    expect(await gm.roundTrips()).toBe(true);

    gm.close();
  }, 30000);
});
