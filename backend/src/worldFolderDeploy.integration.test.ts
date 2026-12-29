/**
 * Regression — **deploying a combatant into a world-folder encounter room lands in
 * state and survives a reboot from the folder**.
 *
 * A `WorldRooms`-booted encounter room is wired with the ownership-gate `roleOf`
 * resolver, so an `add_combatant` from an actor with no slot is rejected as "a stray
 * player owning nothing" — even on a brand-new world. The deploy works because under
 * server-authoritative identity the GM authenticates via the host key, which
 * **bootstraps a real `gm` slot** (`resolveOrBootstrapGmSlot`) and issues a reclaim
 * token. The encounter socket presents that token, binds to the verified `gm` slot, and
 * `roleOf("gm")` resolves off the real slot — GM ⇒ allowed. There is no empty-slots
 * carve-out: the gate keys on a *real bootstrapped slot*.
 *
 * This is the headless `cli/scripts/world-restart.sh` proof in a test: boot `WorldRooms` from a
 * FRESH (slot-less) `InMemoryWorldStore`, serve the real room `join`/`handle`/`leave`
 * path behind real Bun websockets, GM-authenticate (bootstrapping the `gm` slot + token),
 * deploy a combatant over the token-gated encounter socket, confirm it's in state, then
 * **boot a SECOND `WorldRooms` from the SAME store** (the kill/reboot) and confirm the
 * combatant rehydrated.
 *
 * Self-contained (its own `WorldRooms` + Hono app, NOT the singleton
 * `backend/src/index`) so it can't collide with the other real-ws tests over the
 * shared module / `process.env`. The ws handler closures mirror `index.ts` verbatim.
 */
import type { RoomSocket } from "./commandRoom";
import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_ENCOUNTER_PATH,
  encode,
  decode,
  type EncounterClientMessage,
  type EncounterServerMessage,
} from "@lancer-vtt/shared";
import type { EncounterCommand, EncounterState, Combatant } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { EncounterRoom } from "./encounterRoom";

// A plain mech combatant with no controllerSlotId (the bootstrap GM deploy — the
// deploy carries no owner because no slots exist yet).
function mech(id: string, name: string): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0,
      weapons: [],
      allegiance: "pc",
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** Stand up a Hono app serving the encounter ws against a booted `WorldRooms`. */
function serve(world: WorldRooms): { server: ReturnType<typeof Bun.serve>; encUrl: string } {
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
  app.get(
    WS_ENCOUNTER_PATH,
    upgradeWebSocket(() => {
      let room: EncounterRoom | undefined;
      let socket: RoomSocket | undefined;
      let id: string | undefined;
      return {
        onMessage(evt, ws) {
          let msg: EncounterClientMessage;
          try {
            msg = decode<EncounterClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (msg.type === "encounter_join") {
            if (room !== undefined) return;
            // Hello-gated: verify the token and bind to the verified slot; an
            // absent/invalid token → reject + close.
            const slotId = msg.token === "" ? undefined : world.game.slotForToken(msg.token);
            if (slotId === undefined) {
              ws.send(encode({ type: "encounter_reject", reason: msg.token === "" ? "missing_token" : "bad_token" }));
              ws.close();
              return;
            }
            room = world.resolveEncounter(msg.encounterId);
            socket = { send: (d) => ws.send(d) };
            id = room.join(socket, slotId);
            return;
          }
          if (room === undefined || id === undefined) return;
          void Promise.resolve(room.handle(id, msg, socket)).catch(() => {});
        },
        onClose() {
          if (room !== undefined && id !== undefined) room.leave(id, socket);
        },
      };
    }),
  );
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  return { server, encUrl: `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}` };
}

class EncounterClient {
  readonly ws: WebSocket;
  state: EncounterState | null = null;
  rejected: string | null = null;
  constructor(url: string, readonly token: string, readonly encounterId: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<EncounterServerMessage>(String(ev.data));
      if (msg.type === "encounter_welcome" || msg.type === "encounter_change") this.state = msg.state as EncounterState;
      if (msg.type === "encounter_reject") this.rejected = msg.reason;
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    // Present the reclaim token; identity is server-bound, no wire actorId.
    this.ws.send(encode({ type: "encounter_join", encounterId: this.encounterId, token: this.token }));
    await waitFor(() => this.state !== null || this.rejected !== null);
  }
  command(command: EncounterCommand): void {
    this.ws.send(encode({ type: "encounter_command", seq: 1, command }));
  }
  close(): void {
    this.ws.close();
  }
}

/**
 * Authenticate as the GM over the GameRoom (host key) and return the issued reclaim
 * token. A slot-less world bootstraps a `gm` slot on this login (`resolveOrBootstrapGmSlot`);
 * a world that already defines a `gm` slot binds to it. This is how a GM-driven socket
 * obtains the token it then presents to the roster/encounter rooms.
 */
async function gmToken(world: WorldRooms): Promise<string> {
  // `authenticate` verifies the credential and mints the token without locking/binding —
  // exactly what this GM-driven socket needs.
  const outcome = await world.game.authenticate({ hostKey: "gm" });
  if (!outcome.ok) throw new Error(`GM login failed: ${outcome.error}`);
  return outcome.value.token;
}

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("world-folder-encounter-deploy regression — deploy lands + survives reboot", () => {
  let servers: ReturnType<typeof Bun.serve>[] = [];
  afterEach(() => {
    for (const s of servers) s.stop(true);
    servers = [];
  });

  test("a combatant deployed into a fresh (slot-less) world folder lands in state and survives a reboot from the folder", async () => {
    // A FRESH world: an empty store with NO session.json (so GameState has zero
    // slots — the solo-GM bootstrap). This is exactly what world-restart.sh sees.
    const store = new InMemoryWorldStore();
    const enc = "persisted-fight";

    // ── lifetime 1: deploy into the fresh world ──────────────────────────────────
    const world1 = await WorldRooms.boot(store);
    const { server: s1, encUrl: url1 } = serve(world1);
    servers.push(s1);

    // The CLI authenticates as the GM (host key), which bootstraps the `gm` slot in the
    // slot-less world and issues a reclaim token. The encounter socket presents that
    // token, binds to the verified `gm` slot, and the deploy lands (GM ⇒ allowed).
    const token1 = await gmToken(world1);
    // The GM login bootstrapped a REAL `gm` slot — the gate keys on this actual slot,
    // there is no empty-slots carve-out.
    expect(world1.game.state.slots["gm"]?.role).toBe("gm");
    const driver = new EncounterClient(url1, token1, enc);
    await driver.open();
    driver.command({ type: "add_combatant", actorId: "gm", combatant: mech("atk", "Attacker") });
    await waitFor(() => driver.state!.combatants["atk"] !== undefined);
    expect(driver.state!.combatants["atk"]!.name).toBe("Attacker");

    // A follow-on per-combatant mutation also passes (the original repro's `set-hp`
    // 404'd because the add never landed).
    driver.command({ type: "set_hp", actorId: "gm", combatantId: "atk", hp: 5 });
    await waitFor(() => driver.state!.combatants["atk"]!.current.hp === 5);
    expect(driver.state!.combatants["atk"]!.current.hp).toBe(5);

    driver.close();
    s1.stop(true);
    servers = [];

    // ── lifetime 2: reboot from the SAME store (the kill/restart) ────────────────
    const world2 = await WorldRooms.boot(store);
    const { server: s2, encUrl: url2 } = serve(world2);
    servers.push(s2);

    // The encounter id is listed off the persisted snapshot/log, so the rebooted
    // server already holds the room.
    expect(world2.encounterIds()).toContain(enc);

    const token2 = await gmToken(world2);
    const reader = new EncounterClient(url2, token2, enc);
    await reader.open();
    // Zero loss across the reboot: the deployed combatant + its HP edit survived.
    expect(reader.state!.combatants["atk"]).toBeDefined();
    expect(reader.state!.combatants["atk"]!.name).toBe("Attacker");
    expect(reader.state!.combatants["atk"]!.current.hp).toBe(5);
    reader.close();
  });

  test("a stray socket with no valid token is rejected at the handshake; the GM (verified token) deploys", async () => {
    // A GATED world: a GM slot + a player slot defined, with their tokens seeded so
    // `world.game.slotForToken` resolves them. Under server-authoritative identity a
    // stray socket cannot assert an un-slotted actor — it has no valid token, so it is
    // REJECTED at the token handshake (closed), never binding and never reaching the
    // room at all.
    const store = InMemoryWorldStore.fixture({
      session: {
        state: {
          schemaVersion: 1,
          id: "g",
          name: "Gated",
          passwordHash: null,
          tableScene: { kind: "narrative" },
          savedRulings: {},
          backdrop: null,
          slots: {
            gm: { id: "gm", name: "GM", role: "gm", viewState: { activeBanner: null } },
            alice: { id: "alice", name: "Alice", role: "player", viewState: { activeBanner: null } },
          },
        },
        tokens: { gm: "tok-gm", alice: "tok-alice" },
      },
    });
    const enc = "gated-fight";
    const world = await WorldRooms.boot(store);
    const { server, encUrl } = serve(world);
    servers.push(server);

    // A stray socket presenting a bogus token — REJECTED at the handshake (bad_token),
    // never binds, never deploys.
    const stray = new EncounterClient(encUrl, "not-a-token", enc);
    await stray.open();
    expect(stray.rejected).toBe("bad_token");
    expect(stray.state).toBeNull();

    // The GM presenting its verified token — binds + deploys (GM ⇒ allowed anything).
    const gm = new EncounterClient(encUrl, "tok-gm", enc);
    await gm.open();
    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("ghost", "Ghost") });
    await waitFor(() => gm.state!.combatants["ghost"] !== undefined);
    expect(gm.state!.combatants["ghost"]!.name).toBe("Ghost");

    stray.close();
    gm.close();
  });
});
