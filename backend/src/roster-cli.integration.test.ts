/**
 * `lvtt roster` as a **ws client of a running, authoritative server**, end to end over real
 * websockets.
 *
 * It proves the headline: a `lvtt roster create-pilot` issued over ws against a live
 * server **shows up live on another connected client**. There is no browser here, so
 * a throwaway in-process server + a second real `WebSocket` observer is the accepted
 * proof bar (the same pattern the C3 roster proof and the directive proof use):
 *
 *   - boot `WorldRooms` from an `InMemoryWorldStore` seeded with a **GM slot** (the
 *     host-key login binds to it), so the roster room is ownership-gated
 *     and the GM-authenticated CLI passes the gate (GM ⇒ anything);
 *   - serve the real `/ws/game` + `/ws/roster` handlers behind real Bun websockets
 *     (the handler closures mirror `index.ts`'s per-connection binding discipline);
 *   - connect a raw observer `WebSocket` to `/ws/roster`;
 *   - run the real `runRoster` CLI entry with `--server` pointed at the ephemeral
 *     server, and assert (a) the CLI exits 0, (b) the observer receives a
 *     `roster_change` carrying the new pilot, and (c) the server's authoritative
 *     roster state now holds it.
 *
 * Self-contained (its own `WorldRooms` + Hono app) so it never collides with the
 * other real-ws tests over the shared module / `process.env`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_GAME_PATH,
  WS_ROSTER_PATH,
  decode,
  encode,
  type GameClientMessage,
  type RosterClientMessage,
  type RosterServerMessage,
} from "@lancer-vtt/shared";
import type { RosterState } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import type { RoomSocket } from "./commandRoom";
import { parseArgs } from "../../cli/src/args";
import { runRoster } from "../../cli/src/roster-cli";
import { createPilot, setLevel } from "../../cli/src/roster-commands";
import { runRosterOnce } from "../../cli/src/roster-session";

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
        name: "Roster ws Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm"), watcher: slot("watcher", "Watcher", "player") },
      },
      // Seed the reclaim tokens so a socket can present one in its hello.
      // The host-key GM login (the CLI) reclaims the gm token via issueAndBind;
      // the raw observer presents the separate `watcher` token so it binds to a DISTINCT
      // slot — a same-slot rebind would evict the CLI/observer from the room's socket map.
      tokens: { gm: GM_TOKEN, watcher: WATCHER_TOKEN },
    },
  });
}

/** The seeded GM reclaim token — the credential the GM-authenticated CLI's socket binds with. */
const GM_TOKEN = "tok-gm";
/** The seeded observer (player) token — a distinct slot so its socket doesn't collide with the CLI's. */
const WATCHER_TOKEN = "tok-watcher";

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let serverUrl: string;

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
  // REST login endpoint: the CLI authenticates here first.
  mountGameLogin(app, world.game);

  // The Game-room ws handler (login/auth) — mirrors index.ts.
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

  // The roster-room ws handler — hello-gated, mirroring index.ts: the
  // first message must be a `roster_hello { token }` that verifies via
  // `world.game.slotForToken`; the socket binds to that verified slot. An absent/invalid
  // token → `roster_reject` + close (no eager join, no ephemeral fallback).
  app.get(
    WS_ROSTER_PATH,
    upgradeWebSocket(() => {
      let id: string | undefined;
      let socket: RoomSocket | undefined;
      return {
        onMessage(evt, ws) {
          let msg: RosterClientMessage;
          try {
            msg = decode<RosterClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (id === undefined) {
            if (msg.type !== "roster_hello") return;
            const slotId = msg.token === "" ? undefined : world.game.slotForToken(msg.token);
            if (slotId === undefined) {
              ws.send(encode({ type: "roster_reject", reason: msg.token === "" ? "missing_token" : "bad_token" }));
              ws.close();
              return;
            }
            socket = { send: (d) => ws.send(d) };
            id = world.roster.join(socket, slotId);
            return;
          }
          void Promise.resolve(world.roster.handle(id, msg, socket)).catch(() => {});
        },
        onClose() {
          if (id !== undefined) world.roster.leave(id, socket);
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

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A raw observer on /ws/roster that records every server message. */
class RosterObserver {
  readonly messages: RosterServerMessage[] = [];
  readonly ws: WebSocket;
  constructor(url: string) {
    this.ws = new WebSocket(url + WS_ROSTER_PATH);
    this.ws.addEventListener("message", (ev) => this.messages.push(decode<RosterServerMessage>(String(ev.data))));
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    // The roster room is hello-gated: present the seeded watcher token
    // so the observer binds to its own verified slot (distinct from the CLI's gm slot)
    // and receives broadcasts.
    this.ws.send(encode({ type: "roster_hello", token: WATCHER_TOKEN }));
    await waitFor(() => this.has("roster_welcome"));
  }
  has(type: RosterServerMessage["type"]): boolean {
    return this.messages.some((m) => m.type === type);
  }
  changes(): Array<Extract<RosterServerMessage, { type: "roster_change" }>> {
    return this.messages.filter((m) => m.type === "roster_change") as Array<
      Extract<RosterServerMessage, { type: "roster_change" }>
    >;
  }
  close(): void {
    this.ws.close();
  }
}

describe("Phase 1 — lvtt roster over ws against a live server (shows up live)", () => {
  test("create-pilot over ws appears on a connected client and in the server state", async () => {
    const observer = new RosterObserver(serverUrl);
    await observer.open();

    // The CLI ws-client: create a pilot against the running server (--json so we can
    // read the structured result off stdout if we wanted; here we assert exit + live).
    const code = await runRoster(
      parseArgs(["roster", "create-pilot", "--callsign", "Nemesis", "--pilot-id", "p-ws-1"]),
      true,
      { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(0);

    // It shows up live on the connected observer (a roster_change broadcast).
    await waitFor(() => observer.changes().length > 0);
    const last = observer.changes().at(-1)!;
    const liveState = last.state as RosterState;
    expect(liveState.pilots["p-ws-1"]).toBeDefined();
    expect(liveState.pilots["p-ws-1"]!.callsign).toBe("Nemesis");

    // And the server's authoritative state holds it (no local file was written).
    expect(world.roster.state.pilots["p-ws-1"]!.callsign).toBe("Nemesis");

    observer.close();
  });

  test("ls over ws reads the server's authoritative roster (no local file)", async () => {
    // Seed one pilot via the CLI ws path...
    const created = await runRoster(
      parseArgs(["roster", "create-pilot", "--callsign", "Ghost", "--pilot-id", "p-ws-2"]),
      true,
      { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(created).toBe(0);

    // ...then a fresh ws invocation reads it back (proving the state lives on the server).
    const code = await runRoster(parseArgs(["roster", "ls"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(code).toBe(0);
    expect(world.roster.state.pilots["p-ws-2"]!.callsign).toBe("Ghost");
  });

  test("a reducer rejection reaches the CLI acknowledgement with its exact reason", async () => {
    // An authenticated GM (correct host key ⇒ passes auth + the ownership gate) issues
    // a command the *reducer* rejects: create-pilot with an id that already exists. The
    // server drops a rejection silently (no roster_change broadcast), so the only signal
    // the ws driver gets is zero events — which must surface as a failure (exit 1), NOT
    // a false exit-0. (The regression this guards: an `&& state === before` clause that is
    // always false leaves the error branch dead and a rejection wrongly returns ok.)
    const first = await runRoster(
      parseArgs(["roster", "create-pilot", "--callsign", "Dup", "--pilot-id", "p-dup"]),
      true,
      { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(first).toBe(0);
    expect(world.roster.state.pilots["p-dup"]!.callsign).toBe("Dup");

    const observer = new RosterObserver(serverUrl);
    await observer.open();

    // Re-create the SAME id — the reducer rejects (`pilot p-dup already exists`).
    const result = await runRosterOnce({
      serverUrl,
      credential: { hostKey: "gm" },
      build: () => createPilot({ pilotId: "p-dup", callsign: "Other", name: "Other" }),
    });
    expect(result.events).toEqual([]);
    expect(result.rejection).toEqual({ reason: "create_pilot: pilot p-dup already exists", category: "illegal" });

    // The server applied nothing: state unchanged (still the first callsign) and the
    // observer saw no roster_change for the rejected command.
    expect(world.roster.state.pilots["p-dup"]!.callsign).toBe("Dup");
    // Give any (erroneous) broadcast a moment to arrive, then assert none did.
    await new Promise((res) => setTimeout(res, 50));
    expect(observer.changes().length).toBe(0);

    observer.close();
  });

  test("a bad host key is a transport-level failure (exit 3), not a silent success", async () => {
    const code = await runRoster(
      parseArgs(["roster", "create-pilot", "--callsign", "Nope"]),
      true,
      { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "wrong-key" },
    );
    expect(code).toBe(3);
  });
});

/**
 * player-credential Phase 2.1/2.2 (D1/D5): `runRosterOnce` now takes the full resolved
 * `GameLoginRequest` and carries NO GM assertion, so a player credential (the fixture's
 * `watcher` slot — a real, distinct player slot, not a mock) reaches the server and is
 * judged by `canIssueRoster`'s ownership gate, not a CLI-side guess.
 *
 * The point of D5 is that the denial comes back over the wire as a server rejection
 * (`category: "permission"`), NOT as a thrown CLI error — so this asserts the rejection's
 * ORIGIN, discriminated against the "illegal" (reducer-rejected) category the test above
 * this one already pins for the SAME mechanism (zero events + a `rejection` object), never
 * merely "it failed."
 */
describe("player-credential D5 — a player credential is judged by the ownership gate, not a CLI-side guess", () => {
  test("watcher may create + edit its OWN pilot (ALLOWED), but editing the GM's pilot is DENIED with category permission", async () => {
    // The GM creates an unowned pilot (owner: null ⇒ GM-owned only).
    const gmPilot = await runRosterOnce({
      serverUrl,
      credential: { hostKey: "gm" },
      build: () => createPilot({ pilotId: "p-gm-owned", callsign: "GMs", name: "GMs" }),
    });
    expect(gmPilot.rejection).toBeNull();
    expect(world.roster.state.pilots["p-gm-owned"]).toBeDefined();

    // ALLOWED: watcher creates a pilot it owns itself (`owner: actorId` — the reducer/gate
    // rule, `permissions.ts`'s `canIssueRoster` create_pilot case), then edits it.
    const created = await runRosterOnce({
      serverUrl,
      credential: { slotId: "watcher" },
      build: () => createPilot({ pilotId: "p-watcher-owned", callsign: "Mine", name: "Mine", owner: "watcher" }),
    });
    expect(created.rejection).toBeNull();
    expect(world.roster.state.pilots["p-watcher-owned"]!.owner).toBe("watcher");

    const editedOwn = await runRosterOnce({
      serverUrl,
      credential: { slotId: "watcher" },
      build: () => setLevel("p-watcher-owned", 2),
    });
    expect(editedOwn.rejection).toBeNull();
    expect(editedOwn.events.length).toBeGreaterThan(0);
    expect(world.roster.state.pilots["p-watcher-owned"]!.level).toBe(2);

    // DENIED, category "permission": watcher (a real, distinct verified slot) attempts to
    // edit the GM's pilot. This is a SERVER rejection over the wire (a targeted
    // `roster_command_rejected`), not a CLI-side throw — `runRosterOnce` resolves
    // normally and reports the rejection object, exactly like the reducer-rejection test
    // above, but with the DISCRIMINATING category that tells the two apart.
    const denied = await runRosterOnce({
      serverUrl,
      credential: { slotId: "watcher" },
      build: () => setLevel("p-gm-owned", 5),
    });
    expect(denied.events).toEqual([]);
    expect(denied.rejection).not.toBeNull();
    expect(denied.rejection!.category).toBe("permission");
    // The GM's pilot is untouched — the denial actually blocked the write.
    expect(world.roster.state.pilots["p-gm-owned"]!.level).toBe(0);
  });
});
