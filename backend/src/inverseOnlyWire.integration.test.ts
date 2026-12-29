/**
 * **Inverse-only commands are refused at wire intake** (`projects/inverse-commands-wire-intake.md`
 * Phase 2) — a real GM + player pair over actual websockets, the `disclosureWire` harness shape
 * with a roster route beside the encounter one.
 *
 * Every internal `restore_*` is unvalidated by design (it replays a state the entity was already
 * in), so a client that sends one skips the forward validation its public twin runs — a player's
 * `restore_pos` rewrites their token's position with no movement check at all. The encounter and
 * roster rooms refuse any command that is, or batches, an inverse-only type before the gate or
 * the referee ladder runs, and relay the refusal to the sender. The negatives matter as much:
 * `set_activation` (dual-use, `decisions/0034`) and `restore_destroyed_mech` (a real Core p.82
 * gesture) are public and must still reach the reducer.
 *
 * Payloads are sent as raw wire frames (the envelope's `command` is `unknown`): the refusal fires
 * on the type alone, and a hand-rolled client is exactly what this wall is for.
 */
import type { RoomSocket } from "./commandRoom";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_ENCOUNTER_PATH,
  WS_ROSTER_PATH,
  encode,
  decode,
  type EncounterClientMessage,
  type EncounterServerMessage,
  type RosterClientMessage,
  type RosterServerMessage,
} from "@lancer-vtt/shared";
import type { Combatant, EncounterState, RosterState } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { EncounterRoom } from "./encounterRoom";

const TOKENS = { gm: "tok-gm-inv", alice: "tok-alice-inv" } as const;

const store = InMemoryWorldStore.fixture({
  session: {
    state: {
      schemaVersion: 1,
      id: "g",
      name: "Inverse Wall Test",
      passwordHash: null,
      tableScene: { kind: "narrative" },
      savedRulings: {},
      backdrop: null,
      slots: {
        gm: { id: "gm", name: "GM", role: "gm", viewState: { activeBanner: null } },
        alice: { id: "alice", name: "Alice", role: "player", viewState: { activeBanner: null } },
      },
    },
    tokens: { ...TOKENS },
  },
});

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let encUrl: string;
let rosterUrl: string;

beforeAll(async () => {
  world = await WorldRooms.boot(store);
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
          const msg = decode<EncounterClientMessage>(String(evt.data));
          if (msg.type === "encounter_join") {
            const slotId = world.game.slotForToken(msg.token);
            if (room !== undefined || slotId === undefined) return;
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

  app.get(
    WS_ROSTER_PATH,
    upgradeWebSocket(() => {
      let socket: RoomSocket | undefined;
      let id: string | undefined;
      return {
        onMessage(evt, ws) {
          const msg = decode<RosterClientMessage>(String(evt.data));
          if (msg.type === "roster_hello") {
            const slotId = world.game.slotForToken(msg.token);
            if (id !== undefined || slotId === undefined) return;
            socket = { send: (d) => ws.send(d) };
            id = world.roster.join(socket, slotId);
            return;
          }
          if (id === undefined) return;
          void Promise.resolve(world.roster.handle(id, msg, socket)).catch(() => {});
        },
        onClose() {
          if (id !== undefined) world.roster.leave(id, socket);
        },
      };
    }),
  );

  server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  encUrl = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
  rosterUrl = `ws://localhost:${server.port}${WS_ROSTER_PATH}`;
});

afterAll(() => {
  server.stop(true);
});

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

type Rejection = { reason: string; category: string };

/** A raw wire command — the envelope's `command` is `unknown`, so no domain type applies. */
type WireCommand = { type: string; [field: string]: unknown };

/** One socket on either room: the latest state, every command rejection, and a raw-frame sender. */
class WireClient<S> {
  readonly ws: WebSocket;
  state: S | null = null;
  readonly rejections: Rejection[] = [];
  private seq = 0;
  constructor(
    url: string,
    private readonly kind: "encounter" | "roster",
  ) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<EncounterServerMessage | RosterServerMessage>(String(ev.data));
      if (msg.type === `${kind}_welcome` || msg.type === `${kind}_change`) this.state = (msg as { state: unknown }).state as S;
      if (msg.type === "encounter_command_rejected" || msg.type === "roster_command_rejected") {
        this.rejections.push({ reason: msg.reason, category: msg.category });
      }
    });
  }
  async open(hello: EncounterClientMessage | RosterClientMessage): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode(hello));
    await waitFor(() => this.state !== null);
  }
  /** Send `command` and wait for this socket's rejection; `undefined` if none arrives. */
  async send(command: WireCommand): Promise<Rejection | undefined> {
    const before = this.rejections.length;
    this.ws.send(encode({ type: `${this.kind}_command`, seq: ++this.seq, command }));
    await waitFor(() => this.rejections.length > before).catch(() => {});
    return this.rejections[before];
  }
  close(): void {
    this.ws.close();
  }
}

const INVERSE_ONLY_REASON = "inverse-only";

function aliceMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: "Alice's Mech",
    base: { maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(0, 0),
    controllerSlotId: "alice",
  };
}

describe("inverse-only encounter commands are refused at wire intake", () => {
  test("a player's inverses (batched or not) are refused with a relayed reason and change nothing; the GM's set_activation still applies", async () => {
    const enc = "inverse-wall";
    const gm = new WireClient<EncounterState>(encUrl, "encounter");
    await gm.open({ type: "encounter_join", encounterId: enc, token: TOKENS.gm });
    gm.ws.send(encode({ type: "encounter_command", seq: 0, command: { type: "add_combatant", actorId: "gm", combatant: aliceMech("am") } }));
    await waitFor(() => gm.state!.combatants["am"] !== undefined);

    const alice = new WireClient<EncounterState>(encUrl, "encounter");
    await alice.open({ type: "encounter_join", encounterId: enc, token: TOKENS.alice });
    const before = JSON.stringify(gm.state);
    const activation = gm.state!.activation;

    const inverses = [
      { type: "restore_pos", actorId: "alice", combatantId: "am", pos: squareCell(9, 9) },
      { type: "restore_stand", actorId: "alice", combatantId: "am", statuses: [], activation },
      { type: "restore_combatant", actorId: "alice", combatant: aliceMech("forged"), orderIndex: 0 },
      { type: "restore_combatant_base", actorId: "alice", combatantId: "am", base: { ...aliceMech("am").base, maxHp: 999 }, current: { hp: 999 } },
      { type: "restore_statuses", actorId: "alice", combatantId: "am", statuses: [] },
      { type: "restore_door_state", actorId: "alice", statuses: {} },
      { type: "restore_budget", actorId: "alice", activation },
      { type: "unstamp_activated", actorId: "alice", combatantId: "am" },
      { type: "batch", commands: [{ type: "restore_pos", actorId: "alice", combatantId: "am", pos: squareCell(9, 9) }] },
    ];
    for (const command of inverses) {
      const rejection = await alice.send(command);
      expect(rejection, command.type).toBeDefined();
      expect(rejection!.category).toBe("permission");
      expect(rejection!.reason).toContain(INVERSE_ONLY_REASON);
    }
    // The GM sends one too: the wall is by type, not by role.
    const gmRejection = await gm.send({ type: "restore_pos", actorId: "gm", combatantId: "am", pos: squareCell(9, 9) });
    expect(gmRejection?.reason).toContain(INVERSE_ONLY_REASON);
    expect(JSON.stringify(gm.state)).toBe(before);

    // set_activation is dual-use (decisions/0034), not inverse-only — the GM's override applies.
    gm.ws.send(encode({ type: "encounter_command", seq: 99, command: { type: "set_activation", actorId: "gm", activation: { ...activation, round: activation.round + 2 } } }));
    await waitFor(() => gm.state!.activation.round === activation.round + 2);
    expect(gm.rejections).toHaveLength(1);

    gm.close();
    alice.close();
  });
});

describe("inverse-only roster commands are refused at wire intake", () => {
  test("a player's inverses on their own pilot are refused; restore_destroyed_mech still reaches the reducer", async () => {
    const alice = new WireClient<RosterState>(rosterUrl, "roster");
    await alice.open({ type: "roster_hello", token: TOKENS.alice });
    alice.ws.send(encode({ type: "roster_command", seq: 0, command: { type: "create_pilot", actorId: "alice", pilotId: "p1", callsign: "ACE", name: "Alice", owner: "alice" } }));
    await waitFor(() => alice.state!.pilots["p1"] !== undefined);
    const pilot = alice.state!.pilots["p1"]!;
    const before = JSON.stringify(alice.state);

    // Canonical owner-gated shapes, so `canIssueRoster` alone would have let each one through.
    const inverses = [
      { type: "restore_pilot", actorId: "alice", pilot: { ...pilot, id: "p2" } },
      { type: "restore_mech", actorId: "alice", pilotId: "p1", mech: { id: "m1" } },
      { type: "restore_loadout", actorId: "alice", pilotId: "p1", mechId: "m1", frameId: null, loadoutIndex: 0, loadout: {} },
      { type: "restore_printed_mech_state", actorId: "alice", pilotId: "p1", mechId: "m1", state: null },
      { type: "un_retrofit_mount", actorId: "alice", pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 0, originalMount: {} },
      { type: "batch", commands: [{ type: "restore_pilot", actorId: "alice", pilot: { ...pilot, id: "p3" } }] },
    ];
    for (const command of inverses) {
      const rejection = await alice.send(command);
      expect(rejection, command.type).toBeDefined();
      expect(rejection!.category).toBe("permission");
      expect(rejection!.reason).toContain(INVERSE_ONLY_REASON);
    }
    expect(JSON.stringify(alice.state)).toBe(before);

    // restore_destroyed_mech is a real gesture: it passes the wall and the owner gate, and the
    // reducer is what refuses it here (there is no destroyed mech to restore).
    const rejection = await alice.send({ type: "restore_destroyed_mech", actorId: "alice", pilotId: "p1", mechId: "m1", contributions: [] });
    expect(rejection?.category).toBe("illegal");
    expect(rejection?.reason).not.toContain(INVERSE_ONLY_REASON);

    alice.close();
  });
});
