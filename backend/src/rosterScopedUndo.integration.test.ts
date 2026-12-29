/**
 * **Scoped undo over a real websocket.**
 *
 * Proves the headline end-to-end against the live `/ws/roster` handler: for one
 * actor, the sequence `[mech: equip weapon] → [pilot: rename] → mech-scoped UNDO`
 * un-equips the weapon while leaving the pilot rename intact, and a subsequent
 * pilot-scoped UNDO reverses the rename. The scope rides the wire (`roster_undo
 * { scope }`), the server walks back only that subject's stack, and the per-scope
 * `undo_state` push is stamped with the affected scope.
 *
 * The CLI can't drive a scoped undo (its `roster_undo` carries no scope), so this drives
 * raw `WebSocket` messages directly, binding a GM-roled socket (GM ⇒ passes the ownership
 * gate for any command). Boots its own `WorldRooms` + Hono app so it never collides with
 * the other real-ws tests.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_ROSTER_PATH,
  decode,
  encode,
  type RosterClientMessage,
  type RosterServerMessage,
} from "@lancer-vtt/shared";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { RoomSocket } from "./commandRoom";

const EVEREST = "mf_standard_pattern_i_everest";
const GM_TOKEN = "tok-gm";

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
        name: "Scoped Undo Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm") },
      },
      // The seeded reclaim token the GM socket presents in its roster hello.
      tokens: { gm: GM_TOKEN },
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

  // The hello-gated roster handler, mirroring index.ts: the first message must be a
  // `roster_hello { token }` that verifies via `slotForToken`.
  app.get(
    WS_ROSTER_PATH,
    upgradeWebSocket(() => {
      let id: string | undefined;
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
              ws.send(encode({ type: "roster_reject", reason: "bad_token" }));
              ws.close();
              return;
            }
            const socket: RoomSocket = { send: (d) => ws.send(d) };
            id = world.roster.join(socket, slotId);
            return;
          }
          void Promise.resolve(world.roster.handle(id, msg)).catch(() => {});
        },
        onClose() {
          if (id !== undefined) world.roster.leave(id);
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

/** A raw GM-bound client on /ws/roster that records every server message. */
class RosterClient {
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
    this.ws.send(encode({ type: "roster_hello", token: GM_TOKEN }));
    await waitFor(() => this.messages.some((m) => m.type === "roster_welcome"));
  }
  send(msg: RosterClientMessage): void {
    this.ws.send(encode(msg));
  }
  changeCount(): number {
    return this.messages.filter((m) => m.type === "roster_change").length;
  }
  /** The most recent `undo_state` for a given scope, if any. */
  undoStateFor(scope: string) {
    return [...this.messages]
      .reverse()
      .find((m) => m.type === "undo_state" && (m.scope ?? "") === scope) as
      | Extract<RosterServerMessage, { type: "undo_state" }>
      | undefined;
  }
  close(): void {
    this.ws.close();
  }
}

describe("roster-scoped-undo — mech-scoped undo over ws reverses only the mech edit", () => {
  test("[mech: equip] → [pilot: rename] → mech-scoped undo leaves the rename; pilot-scoped undo reverses it", async () => {
    const c = new RosterClient(serverUrl);
    await c.open();

    // Each command applies to the GM-bound socket; we wait on the roster_change count.
    let expected = 0;
    async function apply(command: unknown): Promise<void> {
      expected += 1;
      c.send({ type: "roster_command", seq: 1, command });
      await waitFor(() => c.changeCount() >= expected);
    }

    await apply({ type: "create_pilot", actorId: "gm", pilotId: "p", callsign: "ROOK", name: "J", owner: "gm" });
    await apply({ type: "create_mech", actorId: "gm", pilotId: "p", mechId: "m", loadoutId: "l", name: "S" });
    await apply({ type: "select_frame", actorId: "gm", pilotId: "p", mechId: "m", frameId: EVEREST });
    // mech build edit → scope `mech:m` (Everest mount 2 fits a Heavy weapon).
    await apply({
      type: "equip_weapon",
      actorId: "gm",
      pilotId: "p",
      mechId: "m",
      loadoutId: "l",
      mountIdx: 2,
      slotIdx: 0,
      weaponId: "mw_heavy_machine_gun",
    });
    // pilot-record edit → scope `pilot:p`.
    await apply({ type: "set_pilot_text", actorId: "gm", pilotId: "p", field: "callsign", value: "BISHOP" });

    const equipped = () => world.roster.state.pilots["p"]!.mechs[0]!.loadouts[0]!.mounts[2]!.slots[0]!.weaponId;
    expect(equipped()).toBe("mw_heavy_machine_gun");
    expect(world.roster.state.pilots["p"]!.callsign).toBe("BISHOP");

    // The per-scope undo_state push is stamped with the affected scope.
    expect(c.undoStateFor("mech:m")?.canUndo).toBe(true);
    expect(c.undoStateFor("pilot:p")?.canUndo).toBe(true);

    // Mech-scoped UNDO: un-equips the weapon, the (later) pilot rename is untouched.
    expected += 1;
    c.send({ type: "roster_undo", scope: "mech:m" });
    await waitFor(() => c.changeCount() >= expected);
    expect(equipped()).toBeNull();
    expect(world.roster.state.pilots["p"]!.callsign).toBe("BISHOP"); // rename survives

    // Pilot-scoped UNDO: now reverses the rename; the mech stays un-equipped.
    expected += 1;
    c.send({ type: "roster_undo", scope: "pilot:p" });
    await waitFor(() => c.changeCount() >= expected);
    expect(world.roster.state.pilots["p"]!.callsign).toBe("ROOK");
    expect(equipped()).toBeNull();

    c.close();
  });
});
