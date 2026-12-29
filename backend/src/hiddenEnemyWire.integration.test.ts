/**
 * **The RAW-Hidden wire proof** (`decisions/0188`, superseding `decisions/0092`'s born-Hidden
 * omission). A real two-socket GM+player round-trip over actual websockets, asserting on the
 * ENCODED FRAME BYTES a player socket receives: a born-Hidden enemy is on the player's wire from
 * spawn — in `encounter_welcome`, `combatants`, `order` and the activation records — carrying its
 * `Hidden` status. HIDDEN takes away targeting, not knowledge: a direct attack on it is refused,
 * while a Blast that catches it lands, names it in the resolution rider and the durable feed, and
 * leaves it Hidden (RAW Hidden is not cleared by taking damage). Only `concealed` still omits,
 * proven by `fogOfWarWire.integration.test.ts`.
 */
import type { RoomSocket } from "./commandRoom";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { customTerrainCell, HIDDEN_STATUS, hasStatus } from "@lancer-vtt/domain";
import type { EncounterCommand, EncounterState, Combatant } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import type { SystemFeedEntry } from "@lancer-vtt/shared";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { EncounterRoom } from "./encounterRoom";

// ── a gated world: a GM slot + one player slot ──────────────────────────────────────

const TOKENS = { gm: "tok-gm-h", alice: "tok-alice-h" } as const;

const store = InMemoryWorldStore.fixture({
  session: {
    state: {
      schemaVersion: 1,
      id: "g",
      name: "Hidden Enemy Test",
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

// The AoE resolution's dice, copied verbatim from `fogOfWarWire.integration.test.ts`'s proven
// Howitzer fixture (same weapon shape + geometry): shared base 2d6=[3,3], crit-ext 2d6=[1,1]
// (drawn once regardless of crit), then a to-hit per caught target in disk order — "target1"
// (the aimed cell itself) d20=12, "hidden2" (Chebyshev 2 out) d20=14. Both clear evasion 8 at
// attackBonus 0.
const diceFor = () => scriptedDiceSource([3, 3, 1, 1, 12, 14]);

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let encUrl: string;

beforeAll(async () => {
  world = await WorldRooms.boot(store, { diceFor });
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

  server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  encUrl = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
});

afterAll(() => {
  server.stop(true);
});

// ── fixtures + a wire-capturing client (mirrors fogOfWarWire's own, `hidden` in place of `concealed`) ──

function npc(id: string, name: string, opts: { pos?: { x: number; y: number }; hidden?: boolean } = {}): Combatant {
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: opts.hidden ? [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }] : [],
    pos: opts.pos ? squareCell(opts.pos.x, opts.pos.y) : null,
    controllerSlotId: null,
  };
}

/** Alice's own mech — placed at `pos`, carrying the Howitzer for the AoE test. */
function ownMech(id: string, name: string, pos: { x: number; y: number } | null): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, allegiance: "pc",
      weapons: [{
        id: "w_howitzer", name: "Howitzer",
        damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
        ap: false, overkill: false, reliable: 0,
        range: [{ kind: "range", val: 20 }, { kind: "blast", val: 2 }],
      }],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: pos ? squareCell(pos.x, pos.y) : null,
    controllerSlotId: "alice",
  };
}

/**
 * An encounter client that captures every **raw encoded frame** it receives (the
 * string-level proof surface), alongside decoded messages and reconciled `state` for
 * structural asserts. `rejection` captures the last relayed `encounter_command_rejected`
 * reason.
 */
class WireEncounterClient {
  readonly ws: WebSocket;
  state: EncounterState | null = null;
  rejected: string | null = null;
  rejection: string | null = null;
  readonly raw: string[] = [];
  readonly messages: EncounterServerMessage[] = [];
  constructor(url: string, readonly token: string, readonly encounterId: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const s = String(ev.data);
      this.raw.push(s);
      const msg = decode<EncounterServerMessage>(s);
      this.messages.push(msg);
      if (msg.type === "encounter_welcome" || msg.type === "encounter_change") this.state = msg.state as EncounterState;
      if (msg.type === "encounter_reject") this.rejected = msg.reason;
      if (msg.type === "encounter_command_rejected") this.rejection = msg.reason;
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "encounter_join", encounterId: this.encounterId, token: this.token }));
    await waitFor(() => this.state !== null || this.rejected !== null);
  }
  command(command: EncounterCommand): void {
    this.ws.send(encode({ type: "encounter_command", seq: 1, command }));
  }
  /** Undo this socket's own last command (server pops its inverse, re-applies, broadcasts). */
  undo(): void {
    this.ws.send(encode({ type: "encounter_undo" }));
  }
  attack(attacker: string, cell: { x: number; y: number }, weapon: string): void {
    this.ws.send(encode({
      type: "encounter_intent",
      intent: { type: "request_attack", attacker, target: { kind: "cell", cell: squareCell(cell.x, cell.y) }, weapon, accuracy: 0 },
    }));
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

/** Give the server a beat to process a fire-and-forget command with no state change to await on. */
async function settle(ms = 60): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** Every raw frame joined into one haystack, for a single "never appeared anywhere" assertion. */
function haystack(client: WireEncounterClient): string {
  return client.raw.join("\n");
}

describe("RAW Hidden on the wire — a born-Hidden enemy is on every player's board (GM + player, real websockets)", () => {
  test("welcome, order, activation, refused direct attack, Blast damage + rider + feed, and reveal/undo all keep it visible", async () => {
    const enc = "hidden-fight";
    const gm = new WireEncounterClient(encUrl, TOKENS.gm, enc);
    await gm.open();

    // ── Phase A: a born-Hidden ambusher is on the player's wire from her first frame ──

    gm.command({ type: "add_combatant", actorId: "gm", combatant: npc("ambusher1", "Ambusher One", { pos: { x: 2, y: 12 }, hidden: true }) });
    await waitFor(() => gm.state!.combatants["ambusher1"] !== undefined);
    expect(hasStatus(gm.state!.combatants["ambusher1"]!.statuses, HIDDEN_STATUS)).toBe(true);

    const alice = new WireEncounterClient(encUrl, TOKENS.alice, enc);
    await alice.open();
    expect(alice.state!.combatants["ambusher1"]).toBeDefined();
    expect(hasStatus(alice.state!.combatants["ambusher1"]!.statuses, HIDDEN_STATUS)).toBe(true);
    expect(alice.state!.combatants["ambusher1"]!.pos).toEqual(squareCell(2, 12));
    expect(alice.state!.order).toContain("ambusher1");
    expect(haystack(alice)).toContain("Ambusher One");

    // The per-unit activation record reaches her too — nothing scrubs a Hidden id any more.
    gm.command({ type: "stamp_activated", actorId: "gm", combatantId: "ambusher1" });
    await waitFor(() => alice.state!.activation.activated.includes("ambusher1"));

    // ── Phase B: the mixed Blast — one visible + one born-Hidden target ──

    // "target1" — a visible NPC at the aimed cell. "hidden2" — a second born-Hidden NPC,
    // Chebyshev-2 away (inside the Howitzer's Blast 2). Every attack resolution fires the
    // `coverDestroyedObserver` full sweep (a Hidden unit fully exposed to a hostile with a clear
    // line loses Hidden, whether or not IT was hit), so both born-Hidden units sit behind
    // LOCALIZED `blocksSight` blockers on the Bresenham spine from `amech` (0,0) to each of them,
    // never on the spine to the Blast's origin (10,12) — the Blast stays legal (`checkAttackCellLoS`,
    // RAW Core p.64) and the sweep leaves both Hidden:
    //  - (3,3) sits on the diagonal (0,0)→(12,12) to `hidden2` but off the (0,0)→(10,12) spine.
    //  - (1,6) sits on the (0,0)→(2,12) spine to `ambusher1`, which never crosses (0,0)→(10,12).
    gm.command({ type: "add_combatant", actorId: "gm", combatant: npc("target1", "Target One", { pos: { x: 10, y: 12 } }) });
    gm.command({ type: "add_combatant", actorId: "gm", combatant: npc("hidden2", "Hidden Two", { pos: { x: 12, y: 12 }, hidden: true }) });
    gm.command({ type: "add_combatant", actorId: "gm", combatant: ownMech("amech", "Alice Mech", { x: 0, y: 0 }) });
    gm.command({ type: "set_terrain", actorId: "gm", cell: squareCell(3, 3), terrain: customTerrainCell({ blocksSight: true }) });
    gm.command({ type: "set_terrain", actorId: "gm", cell: squareCell(1, 6), terrain: customTerrainCell({ blocksSight: true }) });
    await waitFor(() => alice.state!.combatants["hidden2"] !== undefined && alice.state!.combatants["amech"] !== undefined);
    await settle();

    // A DIRECT attack on a Hidden unit is refused by the engine (RAW: Hidden can't be targeted by
    // hostile attacks), and nothing lands. "exposed" sits in clear line of sight and range of
    // `amech`, so the Hidden wall is the only one that can refuse it. It is refused before the
    // Blast below, because the Blast's cover sweep would strip Hidden from a unit this exposed.
    gm.command({ type: "add_combatant", actorId: "gm", combatant: npc("exposed", "Exposed", { pos: { x: 4, y: 0 }, hidden: true }) });
    await waitFor(() => alice.state!.combatants["exposed"] !== undefined);
    alice.ws.send(encode({
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "exposed" }, weapon: "w_howitzer", accuracy: 0 },
    }));
    await waitFor(() => alice.rejection !== null);
    expect(alice.rejection).toContain("Exposed is Hidden");
    expect(gm.state!.combatants["exposed"]!.current.hp).toBe(10);

    const beforeAttackFrameCount = alice.raw.length;
    alice.attack("amech", { x: 10, y: 12 }, "w_howitzer");
    await waitFor(() => gm.state!.combatants["target1"]!.current.hp < 10);

    // Area damage reaches the Hidden unit, and it stays Hidden.
    expect(gm.state!.combatants["hidden2"]!.current.hp).toBeLessThan(10);
    expect(hasStatus(gm.state!.combatants["hidden2"]!.statuses, HIDDEN_STATUS)).toBe(true);
    await waitFor(() => (alice.state!.combatants["hidden2"]?.current.hp ?? 10) < 10);
    expect(hasStatus(alice.state!.combatants["hidden2"]!.statuses, HIDDEN_STATUS)).toBe(true);

    // The resolution rider names BOTH caught targets for the player.
    const resolutionFrames = alice.messages.slice(beforeAttackFrameCount).filter(
      (m): m is Extract<EncounterServerMessage, { type: "encounter_change" }> =>
        m.type === "encounter_change" && "resolution" in m && m.resolution !== undefined,
    );
    expect(resolutionFrames.length).toBeGreaterThan(0);
    const aliceResolutionText = resolutionFrames.map((m) => JSON.stringify(m.resolution)).join("\n");
    expect(aliceResolutionText).toContain("target1");
    expect(aliceResolutionText).toContain("hidden2");

    // …and the durable feed carries the Blast, the Hidden unit included — no suppression.
    const feedText = world.game.feedSnapshot().map((e) => JSON.stringify(e)).join("\n");
    expect(feedText).toContain("hidden2");

    // ── Phase C: reveal → undo — the unit never leaves the player's wire ──

    expect(hasStatus(gm.state!.combatants["ambusher1"]!.statuses, HIDDEN_STATUS)).toBe(true);
    gm.command({ type: "remove_status", actorId: "gm", combatantId: "ambusher1", status: "Hidden" });
    await waitFor(() => !hasStatus(alice.state!.combatants["ambusher1"]!.statuses, HIDDEN_STATUS));
    gm.undo();
    await waitFor(() => hasStatus(alice.state!.combatants["ambusher1"]!.statuses, HIDDEN_STATUS));
    expect(alice.state!.order).toContain("ambusher1");

    gm.close();
    alice.close();
  });

  test("resolution-narration 1.1: a Hidden attacker's `about` reaches the player intact", async () => {
    // The `about` drop in `resolutionFor` only fires for an actor the viewer's state omits. A
    // Hidden attacker is never omitted (`decisions/0188`), so `about` names it for everyone.
    const enc = "hidden-fight-about";
    const gm2 = new WireEncounterClient(encUrl, TOKENS.gm, enc);
    await gm2.open();
    const alice2 = new WireEncounterClient(encUrl, TOKENS.alice, enc);
    await alice2.open();

    gm2.command({ type: "add_combatant", actorId: "gm", combatant: npc("sneak", "Sneak", { pos: { x: 1, y: 1 }, hidden: true }) });
    gm2.command({ type: "add_combatant", actorId: "gm", combatant: ownMech("amech2", "Alice Mech 2", { x: 2, y: 1 }) });
    await waitFor(() => gm2.state!.combatants["amech2"] !== undefined);

    // GM `gm_force` skips turn/budget setup. Weaponless NPC ⇒ the resolver's FALLBACK_WEAPON;
    // hit or miss doesn't matter, only that `about` was recorded naming "sneak".
    const beforeAlice2 = alice2.messages.length;
    gm2.ws.send(encode({
      type: "encounter_intent",
      intent: { type: "gm_force", intent: { type: "request_attack", attacker: "sneak", target: { kind: "unit", id: "amech2" }, accuracy: 0 } },
    }));
    await waitFor(() => alice2.messages.slice(beforeAlice2).some((m) => m.type === "encounter_change" && "resolution" in m && m.resolution !== undefined));

    const aliceResolutionFrame = alice2.messages
      .slice(beforeAlice2)
      .find((m): m is Extract<EncounterServerMessage, { type: "encounter_change" }> => m.type === "encounter_change" && "resolution" in m && m.resolution !== undefined)!;
    expect(aliceResolutionFrame.resolution!.about?.actor).toBe("sneak");

    gm2.close();
    alice2.close();
  });
});
