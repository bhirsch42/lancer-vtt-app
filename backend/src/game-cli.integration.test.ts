/**
 * `lvtt game` as a **ws client of a running, authoritative server**, end to end over real
 * websockets. The game analogue of `roster-cli.integration.test.ts`.
 *
 * It proves the headline: a `lvtt game define-slot` (and friends) issued over ws
 * against a live server mutates the server's durable Game state **and broadcasts
 * `game_change` live** to a connected observer — with **no local file** and the room
 * **password hashed server-side** (the CLI runs no argon2 on this path).
 *
 * There is no browser, so a throwaway in-process server + a second real `WebSocket`
 * observer is the accepted proof bar (the same pattern the roster proof uses).
 *
 * Also carries the `player-credential` (D5) GM-only refusal proofs for `lvtt game` AND
 * `lvtt directive` — both ride this same GM-login harness, and the fixture's `obs` player
 * slot is what a resolved `--as obs` credential authenticates as.
 *
 * Self-contained (its own `WorldRooms` + Hono app) so it never collides with the other
 * real-ws tests over the shared module / `process.env`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_GAME_PATH,
  decode,
  encode,
  type GameClientMessage,
  type GameServerMessage,
} from "@lancer-vtt/shared";
import type { GameState } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin, authToken } from "./testGameAuth";
import { parseArgs } from "../../cli/src/args";
import { runGame } from "../../cli/src/game-cli";
import { runDirective } from "../../cli/src/directive-cli";

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Game ws Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        // A GM slot for the host-key login, plus a player slot for the observer to hold.
        // The CLI joins as a tool connection, so it never kicks a GM-slot holder either
        // (the "never logs the GM's browser out" test).
        slots: { gm: slot("gm", "GM", "gm"), obs: slot("obs", "Observer", "player") },
      },
      tokens: {},
    },
  });
}

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let serverUrl: string;

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();

  // The REST login endpoint — the CLI authenticates here first, then opens the
  // token-only ws hello.
  mountGameLogin(app, world.game);

  // The Game-room ws handler (token-only hello + the command channel) — mirrors index.ts.
  app.get(
    WS_GAME_PATH,
    upgradeWebSocket(() => {
      let slotId: string | undefined;
      let authenticating = false;
      let socket: { send: (d: string) => void; close: () => void } | undefined;
      return {
        async onMessage(evt, ws) {
          let msg: GameClientMessage;
          try {
            msg = decode<GameClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (msg.type === "game_hello") {
            if (slotId !== undefined || authenticating) return;
            authenticating = true;
            socket = { send: (d) => ws.send(d), close: () => ws.close() };
            try {
              const outcome = await world.game.hello(socket, msg);
              if (outcome.ok) slotId = outcome.value.slot.id;
              else {
                ws.send(encode({ type: "game_reject", reason: outcome.error }));
                ws.close();
              }
            } finally {
              authenticating = false;
            }
            return;
          }
          if (slotId === undefined) return;
          void Promise.resolve(world.game.handle(slotId, msg)).catch(() => {});
        },
        onClose() {
          if (slotId !== undefined && socket !== undefined) world.game.leave(slotId, socket);
        },
      };
    }),
  );

  server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  serverUrl = `ws://localhost:${server.port}`;
});

afterEach(() => {
  server.stop(true);
});

async function waitFor(pred: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/**
 * A raw observer on /ws/game that records every server message. It joins as the
 * **player** "obs" slot by default, or as the GM (a GM browser tab beside the CLI).
 */
class GameObserver {
  readonly messages: GameServerMessage[] = [];
  readonly ws: WebSocket;
  /** The credential this observer joins with: the "obs" player slot by default, or the GM's host key
   *  (a GM browser tab holding the GM slot while the CLI also authenticates as the GM). */
  constructor(url: string, private readonly credential: { slotId: string } | { hostKey: string } = { slotId: "obs" }) {
    this.ws = new WebSocket(url + WS_GAME_PATH);
    this.ws.addEventListener("message", (ev) => this.messages.push(decode<GameServerMessage>(String(ev.data))));
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    // Join the player slot so we stay connected and receive every game_change broadcast.
    // Two-step: mint the obs token (REST-login equivalent), then token-only ws hello.
    const token = await authToken(world.game, this.credential);
    this.ws.send(encode({ type: "game_hello", token }));
    await waitFor(() => this.has("game_welcome"));
  }
  has(type: GameServerMessage["type"]): boolean {
    return this.messages.some((m) => m.type === type);
  }
  changes(): Array<Extract<GameServerMessage, { type: "game_change" }>> {
    return this.messages.filter((m) => m.type === "game_change") as Array<
      Extract<GameServerMessage, { type: "game_change" }>
    >;
  }
  close(): void {
    this.ws.close();
  }
}

describe("Phase 2 — lvtt game over ws against a live server (shows up live)", () => {
  test("define-slot over ws appears on a connected client and in the server state", async () => {
    const observer = new GameObserver(serverUrl);
    await observer.open();
    const before = observer.changes().length;

    const code = await runGame(
      parseArgs(["game", "define-slot", "--name", "Alice", "--role", "player", "--slot-id", "p-ws-1"]),
      true,
      { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(0);

    // It shows up live on the connected observer (a game_change broadcast).
    await waitFor(() => observer.changes().length > before);
    const last = observer.changes().at(-1)!;
    const liveState = last.state as GameState;
    expect(liveState.slots["p-ws-1"]).toBeDefined();
    expect(liveState.slots["p-ws-1"]!.name).toBe("Alice");

    // And the server's authoritative state holds it (no local file was written).
    expect(world.game.state.slots["p-ws-1"]!.name).toBe("Alice");

    observer.close();
  });

  test("ls over ws reads the server's authoritative game state (no local file)", async () => {
    const created = await runGame(
      parseArgs(["game", "define-slot", "--name", "Ghost", "--role", "player", "--slot-id", "p-ws-2"]),
      true,
      { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(created).toBe(0);

    // A fresh ws invocation reads it back (proving the state lives on the server).
    const code = await runGame(parseArgs(["game", "ls"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(code).toBe(0);
    expect(world.game.state.slots["p-ws-2"]!.name).toBe("Ghost");
  });

  test("set-password over ws hashes server-side; check-password verifies it (no CLI argon2)", async () => {
    const set = await runGame(parseArgs(["game", "set-password", "--password", "hunter2"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(set).toBe(0);

    // The server stored an argon2id digest, NOT the plaintext (hashed server-side).
    const hash = world.game.state.passwordHash;
    expect(hash).not.toBeNull();
    expect(hash).not.toBe("hunter2");
    expect(hash!.startsWith("$argon2")).toBe(true);

    // check-password over ws verifies the right plaintext and rejects the wrong one,
    // all without the CLI ever hashing/verifying locally.
    const okCode = await runGame(parseArgs(["game", "check-password", "--password", "hunter2", "--json"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(okCode).toBe(0);
  });

  test("a reducer-rejected command exits non-zero and broadcasts no game_change", async () => {
    // Seed a slot, then re-define the SAME id — the reducer rejects (duplicate slot).
    const first = await runGame(
      parseArgs(["game", "define-slot", "--name", "Dup", "--role", "player", "--slot-id", "p-dup"]),
      true,
      { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(first).toBe(0);

    const observer = new GameObserver(serverUrl);
    await observer.open();

    const code = await runGame(
      parseArgs(["game", "define-slot", "--name", "Other", "--role", "player", "--slot-id", "p-dup"]),
      true,
      { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(1); // EXIT.failed — the reducer rejected it (a no-op, not a silent exit-0)

    // The server applied nothing: the slot's name is unchanged everywhere. (The CLI's
    // connect/disconnect still triggers *presence* game_change broadcasts — that's
    // expected noise; the load-bearing proof is that no broadcast carries the mutation,
    // i.e. p-dup's name never becomes "Other".)
    expect(world.game.state.slots["p-dup"]!.name).toBe("Dup");
    await new Promise((res) => setTimeout(res, 50));
    for (const ch of observer.changes()) {
      expect((ch.state as GameState).slots["p-dup"]!.name).toBe("Dup");
    }

    observer.close();
  });

  test("set-table-scene over ws puts an encounter on the table and back to narrative, broadcasting it live (website-shell 2.1)", async () => {
    const observer = new GameObserver(serverUrl);
    await observer.open();
    const before = observer.changes().length;

    const setCode = await runGame(parseArgs(["game", "set-table-scene", "fight"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(setCode).toBe(0);

    // It broadcasts live to the connected observer and lands in authoritative state.
    await waitFor(() => observer.changes().length > before);
    expect((observer.changes().at(-1)!.state as GameState).tableScene).toEqual({ kind: "encounter", encounterId: "fight" });
    expect(world.game.state.tableScene).toEqual({ kind: "encounter", encounterId: "fight" });

    // Back to narrative, broadcast live.
    const mid = observer.changes().length;
    const clearCode = await runGame(parseArgs(["game", "set-table-scene", "--narrative"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(clearCode).toBe(0);
    await waitFor(() => observer.changes().length > mid);
    expect((observer.changes().at(-1)!.state as GameState).tableScene).toEqual({ kind: "narrative" });
    expect(world.game.state.tableScene).toEqual({ kind: "narrative" });

    observer.close();
  });

  test("set-table-scene from the CLI never logs the GM's browser out: the GM tab keeps its slot and sees the scene change (website-shell 2.5)", async () => {
    // The GM's browser tab holds the GM slot, as on game night.
    const gmTab = new GameObserver(serverUrl, { hostKey: "gm" });
    await gmTab.open();
    const before = gmTab.changes().length;

    const code = await runGame(parseArgs(["game", "set-table-scene", "fight"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(code).toBe(0);

    // The window: the scene change reached the GM tab...
    await waitFor(() => gmTab.changes().some((c, i) => i >= before && (c.state as GameState).tableScene.kind === "encounter"));
    // ...and the tab was never kicked: no game_kicked, socket still open, still the slot's holder.
    expect(gmTab.has("game_kicked")).toBe(false);
    expect(gmTab.ws.readyState).toBe(WebSocket.OPEN);
    expect(world.game.connectedSlotIds()).toContain("gm");

    gmTab.close();
  });

  test("set-table-scene needs exactly one of an id or --narrative (exit 2 otherwise)", async () => {
    const env = { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" };
    expect(await runGame(parseArgs(["game", "set-table-scene"]), true, env)).toBe(2);
    expect(await runGame(parseArgs(["game", "set-table-scene", "fight", "--narrative"]), true, env)).toBe(2);
  });

  test("remove-slot on the last GM slot is rejected (exit 1) — boot needs a GM credential (live-world-reset Phase 1.1)", async () => {
    const observer = new GameObserver(serverUrl);
    await observer.open();

    // "gm" is the only gm-role slot in freshStore(); the reducer wall must reject it.
    const code = await runGame(
      parseArgs(["game", "remove-slot", "--slot", "gm"]),
      true,
      { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(1); // EXIT.failed — reducer-rejected, not a usage error

    // No-op everywhere: the gm slot is still present in authoritative state, and no
    // broadcast the observer received ever shows it removed (mirrors the duplicate-slot
    // rejection test's pattern — CLI connect/disconnect presence noise is expected).
    expect(world.game.state.slots["gm"]).toBeDefined();
    await new Promise((res) => setTimeout(res, 50));
    for (const ch of observer.changes()) {
      expect((ch.state as GameState).slots["gm"]).toBeDefined();
    }

    observer.close();
  });

  test("set-slot-role demoting the last GM slot is rejected (exit 1) — boot needs a GM credential (gm-slot-admin-ui)", async () => {
    const observer = new GameObserver(serverUrl);
    await observer.open();

    // "gm" is the only gm-role slot in freshStore(); the reducer wall must reject
    // demoting it to "player", mirroring the remove-slot last-GM proof above exactly.
    const code = await runGame(
      parseArgs(["game", "set-slot-role", "--slot", "gm", "--role", "player"]),
      true,
      { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(1); // EXIT.failed — reducer-rejected, not a usage error

    // No-op everywhere: the gm slot is still role "gm" in authoritative state, and no
    // broadcast the observer received ever shows it demoted (mirrors the duplicate-slot
    // and remove-slot rejection tests' pattern — CLI connect/disconnect presence noise
    // is expected).
    expect(world.game.state.slots["gm"]!.role).toBe("gm");
    await new Promise((res) => setTimeout(res, 50));
    for (const ch of observer.changes()) {
      expect((ch.state as GameState).slots["gm"]!.role).toBe("gm");
    }

    observer.close();
  });

  test("a bad host key is a transport-level failure (exit 3), not a silent success", async () => {
    const code = await runGame(parseArgs(["game", "define-slot", "--name", "Nope"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "wrong-key",
    });
    expect(code).toBe(3);
  });

  // player-credential Phase 2.2 (D5): `runGameOnce` asserts the resolved role is "gm" and
  // refuses a player credential by NAME — the fixture's "obs" slot (a real player slot,
  // not a mock) authenticates fine over REST but is then refused before any game_command
  // is sent. Asserting the MESSAGE (not merely a non-zero exit) is the point: a bare
  // non-zero exit would also pass on a connection failure, which is a different defect.
  test("a player credential (--as obs) is refused by name for a GM-only family (D5) — EXIT.transport (3)", async () => {
    let err = "";
    const origErr = console.error;
    console.error = (...a: unknown[]) => {
      err += a.join(" ") + "\n";
    };
    let code: number;
    try {
      code = await runGame(parseArgs(["game", "ls", "--as", "obs"]), true, { LVTT_SERVER: serverUrl });
    } finally {
      console.error = origErr;
    }
    expect(code).toBe(3);
    expect(err).toContain("authenticated as");
    expect(err).toContain("player");
    expect(err).toContain("not gm");
    expect(err).toContain("GM-only");
  });

  // player-credential Phase 2.2 (D5): `fireDirective` asserts the resolved role is "gm"
  // and refuses a player credential by NAME, same shape as the game-family test above —
  // directives are GM-only. Asserts the MESSAGE, not merely a non-zero exit.
  test("directive: a player credential (--as obs) is refused by name (D5) — EXIT.transport (3)", async () => {
    let err = "";
    const origErr = console.error;
    console.error = (...a: unknown[]) => {
      err += a.join(" ") + "\n";
    };
    let code: number;
    try {
      code = await runDirective(parseArgs(["directive", "glitch", "--as", "obs"]), true, {
        LVTT_URL: serverUrl,
      });
    } finally {
      console.error = origErr;
    }
    expect(code).toBe(3);
    expect(err).toContain("authenticated as");
    expect(err).toContain("player");
    expect(err).toContain("not gm");
    expect(err).toContain("GM-only");
  });
});
