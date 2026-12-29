/**
 * Acceptance for the **ownership permission gate**, end to end over real websockets against a
 * **gated world** (a GM slot + three player slots), with **server-authoritative identity**.
 * The strongest proof short of a browser: it boots `WorldRooms` from an `InMemoryWorldStore`
 * (so the roster/encounter rooms are wired with the live slot→role resolver — the gate is ON,
 * and `world.game` holds the verifiable token map), serves the **same hello-gated room path
 * `index.ts` uses** behind real Bun websockets on an ephemeral port, and drives it with real
 * `WebSocket`s.
 *
 * **Identity is the verified token, NOT a client-asserted `actorId`:** each client presents a
 * `roster_hello { token }` / `encounter_join { token }`; the server verifies it via
 * `world.game.slotForToken`, binds the socket to that slot id, and attributes + stamps every
 * command to it. A client cannot forge an `actorId` on the wire — the wire envelope carries
 * none. This is what makes the gate a real server wall rather than a client honour system.
 *
 * Self-contained (its own `WorldRooms` + Hono app, NOT the singleton `backend/src/index`) so
 * it can't collide with the other real-ws tests over the shared module / `process.env`. The ws
 * handler closures mirror `index.ts` (per-connection `let id`/`let room` capture +
 * verify-then-bind — the CLAUDE.md convention plus the hello gate).
 *
 * It proves:
 *   - an absent/invalid token is **rejected + closed** (no ephemeral fallback);
 *   - a player edits only its **own** token/pilot; another player's is **denied**;
 *   - the GM is **unrestricted**;
 *   - a player's **own-pilot edit mid-encounter** is allowed (no turn coupling);
 *   - turn/initiative is GM-only;
 *   - **THE LOAD-BEARING CASE**: a player's resolved **attack writes the enemy's HP
 *     and PASSES** (gate keys on the attacker it owns), while a **direct `set_hp`
 *     of that same enemy is blocked** — the gate keys on the source, not the
 *     touched combatants.
 */
import type { RoomSocket } from "./commandRoom";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_ROSTER_PATH,
  WS_ENCOUNTER_PATH,
  encode,
  decode,
  type RosterClientMessage,
  type EncounterClientMessage,
  type RosterServerMessage,
  type EncounterServerMessage,
  type EncounterIntent,
} from "@lancer-vtt/shared";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import type { RosterCommand, RosterState, EncounterCommand, EncounterState, Combatant } from "@lancer-vtt/domain";
import { squareCell, activeActor } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { EncounterRoom } from "./encounterRoom";

// ── a gated world: a GM slot + two player slots, seeded into the store ─────────────

// Each slot's reclaim token — the credential its socket presents. Seeded into
// `session.tokens` so `world.game.slotForToken` resolves them.
// Carol exists for the co-control proof: with only two player slots, "Bob can act on Alice's
// shared unit" has no control distinguishing a SCOPED grant from a blanket unlock of the unit
// to every player. Carol is that control.
const TOKENS = { gm: "tok-gm", alice: "tok-alice", bob: "tok-bob", carol: "tok-carol" } as const;

const store = InMemoryWorldStore.fixture({
  session: {
    state: {
      schemaVersion: 1,
      id: "g",
      name: "Gate Test",
      passwordHash: null,
      tableScene: { kind: "narrative" },
      savedRulings: {},
      backdrop: null,
      slots: {
        gm: { id: "gm", name: "GM", role: "gm", viewState: { activeBanner: null } },
        alice: { id: "alice", name: "Alice", role: "player", viewState: { activeBanner: null } },
        bob: { id: "bob", name: "Bob", role: "player", viewState: { activeBanner: null } },
        carol: { id: "carol", name: "Carol", role: "player", viewState: { activeBanner: null } },
      },
    },
    tokens: { ...TOKENS },
  },
});

// Deterministic dice so the attack lands: to-hit d20=15 (vs evasion 8 → hit, <20 so
// no crit at attackBonus 0), then a 1d6 damage die = 6.
const diceFor = () => scriptedDiceSource([15, 6]);

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let rosterUrl: string;
let encUrl: string;

beforeAll(async () => {
  world = await WorldRooms.boot(store, { diceFor });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();

  // The roster ws handler — hello-gated: the first message must be a
  // `roster_hello { token }` that verifies via `world.game.slotForToken`; the socket
  // binds to the verified slot. An absent/invalid token → `roster_reject` + close.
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
              ws.send(encode({ type: "roster_reject", reason: msg.token === "" ? "missing_token" : "bad_token" }));
              ws.close();
              return;
            }
            id = world.roster.join({ send: (d) => ws.send(d) }, slotId);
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

  // The encounter ws handler — hello-gated: `encounter_join { token }` verifies the token and
  // binds the socket to the verified slot before resolving the room.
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
  rosterUrl = `ws://localhost:${server.port}${WS_ROSTER_PATH}`;
  encUrl = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
});

afterAll(() => {
  server.stop(true);
});

// ── fixtures + clients ─────────────────────────────────────────────────────────

function mech(id: string, name: string, controllerSlotId: string | null): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, allegiance: "pc",
      weapons: [{ id: "w", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: null,
    controllerSlotId,
  };
}

/**
 * A roster client identified by its **token** — `actorId` is the slot it expects to
 * bind to (asserted, never sent). Commands carry NO `actorId` on the
 * wire; the command-OBJECT `actorId` is still built (the server re-stamps it from the
 * bound slot — proving the server ignores any client-asserted value). `rejected`
 * captures a `roster_reject` reason for the bad-token test.
 */
class RosterClient {
  readonly ws: WebSocket;
  state: RosterState | null = null;
  rejected: string | null = null;
  constructor(url: string, readonly token: string, readonly actorId: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<RosterServerMessage>(String(ev.data));
      if (msg.type === "roster_welcome" || msg.type === "roster_change") this.state = msg.state as RosterState;
      if (msg.type === "roster_reject") this.rejected = msg.reason;
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "roster_hello", token: this.token }));
    await waitFor(() => this.state !== null || this.rejected !== null);
  }
  command(command: RosterCommand): void {
    this.ws.send(encode({ type: "roster_command", seq: 1, command }));
  }
  close(): void {
    this.ws.close();
  }
}

class EncounterClient {
  readonly ws: WebSocket;
  state: EncounterState | null = null;
  rejected: string | null = null;
  // Identified by its verified `token`; commands carry no wire actorId (the server attributes
  // by the bound slot), so no `actorId` field is needed here.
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
    this.ws.send(encode({ type: "encounter_join", encounterId: this.encounterId, token: this.token }));
    await waitFor(() => this.state !== null || this.rejected !== null);
  }
  command(command: EncounterCommand): void {
    this.ws.send(encode({ type: "encounter_command", seq: 1, command }));
  }
  attack(attacker: string, target: string): void {
    this.ws.send(encode({ type: "encounter_intent", intent: { type: "request_attack", attacker, target: { kind: "unit", id: target }, accuracy: 0 } }));
  }
  intent(intent: EncounterIntent): void {
    this.ws.send(encode({ type: "encounter_intent", intent }));
  }
  undo(): void {
    this.ws.send(encode({ type: "encounter_undo" }));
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

/** Give the server a beat to (not) process a command we expect to be a denied no-op. */
async function settle(ms = 60): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

describe("roster-slot-identity — token handshake binds + rejects (Decision 0016)", () => {
  test("an absent token is rejected + closed (missing_token); an unknown token too (bad_token)", async () => {
    // Empty token → missing_token reject, never an ephemeral fallback bind.
    const noToken = new RosterClient(rosterUrl, "", "alice");
    await noToken.open();
    expect(noToken.rejected).toBe("missing_token");
    expect(noToken.state).toBeNull();
    noToken.close();

    // A token that verifies to no slot → bad_token reject.
    const badToken = new RosterClient(rosterUrl, "not-a-real-token", "alice");
    await badToken.open();
    expect(badToken.rejected).toBe("bad_token");
    expect(badToken.state).toBeNull();
    badToken.close();
  });

  test("a command's actor is the VERIFIED token's slot — the server stamps it, ignoring a forged body id", async () => {
    const alice = new RosterClient(rosterUrl, TOKENS.alice, "alice");
    await alice.open();

    // (a) Forge the body's `actorId`/`owner` = "bob". The server stamps `actorId` from
    // the verified slot (alice), but a forged `owner: "bob"` is DENIED by the gate
    // (`create_pilot` requires `owner === actorId`) — the pilot never appears. Proof the
    // server neither honours the forged id nor lets a forged owner slip through.
    alice.ws.send(encode({ type: "roster_command", seq: 1, command: { type: "create_pilot", actorId: "bob", pilotId: "pforged", callsign: "Forged", name: "X", owner: "bob" } }));
    await settle();
    expect(alice.state!.pilots["pforged"]).toBeUndefined();

    // (b) A well-formed create owned by the verified slot is applied + stamped to alice,
    // even though the body's `actorId` is forged to "bob": the stamp wins, the gate then
    // passes (`owner: "alice" === stamped actorId "alice"`).
    alice.ws.send(encode({ type: "roster_command", seq: 1, command: { type: "create_pilot", actorId: "bob", pilotId: "pok", callsign: "Real", name: "Y", owner: "alice" } }));
    await waitFor(() => alice.state!.pilots["pok"] !== undefined);
    expect(alice.state!.pilots["pok"]!.owner).toBe("alice");
    alice.close();
  });
});

describe("Increment 4 — ownership gate over real ws (roster)", () => {
  test("a player edits only its OWN pilot; another player's is denied; the GM is unrestricted", async () => {
    const alice = new RosterClient(rosterUrl, TOKENS.alice, "alice");
    const bob = new RosterClient(rosterUrl, TOKENS.bob, "bob");
    const gm = new RosterClient(rosterUrl, TOKENS.gm, "gm");
    await Promise.all([alice.open(), bob.open(), gm.open()]);

    alice.command({ type: "create_pilot", actorId: "alice", pilotId: "pa", callsign: "Reaper", name: "Alice", owner: "alice" });
    await waitFor(() => alice.state!.pilots["pa"] !== undefined);
    bob.command({ type: "create_pilot", actorId: "bob", pilotId: "pb", callsign: "Hammer", name: "Bob", owner: "bob" });
    await waitFor(() => bob.state!.pilots["pb"] !== undefined);

    // Alice edits her OWN pilot — allowed.
    alice.command({ type: "set_level", actorId: "alice", pilotId: "pa", level: 4 });
    await waitFor(() => alice.state!.pilots["pa"]?.level === 4);
    expect(alice.state!.pilots["pa"]!.level).toBe(4);

    // Alice tries to edit BOB's pilot — DENIED (no-op; stays at a fresh pilot's default 0).
    alice.command({ type: "set_level", actorId: "alice", pilotId: "pb", level: 9 });
    await settle();
    expect(bob.state!.pilots["pb"]!.level).toBe(0);

    // The GM edits Bob's pilot — ALLOWED (unrestricted).
    gm.command({ type: "set_level", actorId: "gm", pilotId: "pb", level: 7 });
    await waitFor(() => gm.state!.pilots["pb"]?.level === 7);
    expect(gm.state!.pilots["pb"]!.level).toBe(7);

    alice.close();
    bob.close();
    gm.close();
  });
});

describe("Increment 4 — ownership gate over real ws (encounter)", () => {
  test("own-token-only, GM-unrestricted, attack-writes-target-HP passes, direct-enemy-edit blocked, turn GM-only, own-pilot edit mid-encounter", async () => {
    const enc = "fight";
    const gm = new EncounterClient(encUrl, TOKENS.gm, enc);
    const alice = new EncounterClient(encUrl, TOKENS.alice, enc);
    await Promise.all([gm.open(), alice.open()]);

    // GM spawns Alice's mech (controlled by `alice`) and an enemy NPC (GM-owned).
    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("amech", "Alice Mech", "alice") });
    await waitFor(() => alice.state!.combatants["amech"] !== undefined);
    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("enemy", "Enemy", null) });
    await waitFor(() => alice.state!.combatants["enemy"] !== undefined);

    // Alice moves her OWN token — allowed. (The server-default encounter is square,
    // so the destination is a square cell.)
    alice.command({ type: "move_token", actorId: "alice", combatantId: "amech", to: squareCell(1, 0) });
    await waitFor(() => alice.state!.combatants["amech"]?.pos != null);

    // Alice tries to MOVE the enemy — DENIED.
    alice.command({ type: "move_token", actorId: "alice", combatantId: "enemy", to: squareCell(2, 0) });
    await settle();
    expect(alice.state!.combatants["enemy"]!.pos ?? null).toBeNull();

    // Alice tries to directly SET the enemy's HP — DENIED (the contrast case).
    alice.command({ type: "set_hp", actorId: "alice", combatantId: "enemy", hp: 1 });
    await settle();
    expect(alice.state!.combatants["enemy"]!.current.hp).toBe(20);

    // Use up the enemy's once-per-round Brace so it is not eligible (its reaction slot would reopen
    // at the folded activation, `decisions/0056`), and the attack below resolves
    // in one pass instead of halting on a cross-actor prompt nobody in this test answers. Needed
    // since `pre-activation-affordances` Phase 1: the room now folds an `activate_unit` in front of
    // a ready, controlled unit's action, so Alice's attack resolves on a REAL turn and
    // `gatherReaction` is live — where before it was silently suppressed by the idle-phase
    // short-circuit. This test is about the ownership gate, not the reaction registry.
    gm.command({ type: "set_activation", actorId: "gm", activation: { ...gm.state!.activation, reactionUses: { enemy: { brace: 1 } } } });
    await waitFor(() => alice.state!.activation.reactionUses["enemy"]?.brace === 1);

    // THE LOAD-BEARING CASE: Alice ATTACKS the enemy — the resolution writes the
    // ENEMY's HP (which Alice does NOT control) and PASSES, because Alice owns the
    // ATTACKER. The very HP a direct set_hp couldn't touch.
    const hpBefore = alice.state!.combatants["enemy"]!.current.hp;
    alice.attack("amech", "enemy");
    await waitFor(() => alice.state!.combatants["enemy"]!.current.hp < hpBefore);
    expect(alice.state!.combatants["enemy"]!.current.hp).toBeLessThan(hpBefore);

    // Bob cannot fire Alice's attacker (he doesn't own it) — denied no-op.
    const bob = new EncounterClient(encUrl, TOKENS.bob, enc);
    await bob.open();
    const hpBeforeBob = alice.state!.combatants["enemy"]!.current.hp;
    bob.attack("amech", "enemy");
    await settle();
    expect(alice.state!.combatants["enemy"]!.current.hp).toBe(hpBeforeBob);

    // The GM may edit anyone (heal the enemy) — unrestricted.
    gm.command({ type: "set_hp", actorId: "gm", combatantId: "enemy", hp: 20 });
    await waitFor(() => alice.state!.combatants["enemy"]!.current.hp === 20);

    // Turn/initiative flow is GM-only: Alice forcing the activation state (the force-apply
    // `set_activation` override) is DENIED at the gate. `set_activation` has no reducer
    // legality — it always applies — so the UNCHANGED state proves the OWNERSHIP GATE blocked
    // it, not a reducer reject.
    const activationBefore = alice.state!.activation;
    alice.command({ type: "set_activation", actorId: "alice", activation: { round: 99, activeSide: "npc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 } });
    await settle();
    expect(alice.state!.activation).toEqual(activationBefore);

    // Own-pilot edit MID-ENCOUNTER: Alice edits her own ROSTER pilot while the encounter is
    // live — allowed (no turn coupling).
    const aliceRoster = new RosterClient(rosterUrl, TOKENS.alice, "alice");
    await aliceRoster.open();
    aliceRoster.command({ type: "create_pilot", actorId: "alice", pilotId: "pmid", callsign: "Mid", name: "Alice", owner: "alice" });
    await waitFor(() => aliceRoster.state!.pilots["pmid"] !== undefined);
    aliceRoster.command({ type: "set_level", actorId: "alice", pilotId: "pmid", level: 2 });
    await waitFor(() => aliceRoster.state!.pilots["pmid"]?.level === 2);
    expect(aliceRoster.state!.pilots["pmid"]!.level).toBe(2);

    gm.close();
    alice.close();
    bob.close();
    aliceRoster.close();
  });

  test("self-activation (player-combat-surface Phase 1): a player activates its OWN unit; another's is denied; GM unaffected; undo round-trips", async () => {
    const enc = "activation-fight";
    const gm = new EncounterClient(encUrl, TOKENS.gm, enc);
    const alice = new EncounterClient(encUrl, TOKENS.alice, enc);
    const bob = new EncounterClient(encUrl, TOKENS.bob, enc);
    await Promise.all([gm.open(), alice.open(), bob.open()]);

    // GM spawns Alice's mech (player side, controlled by `alice`) and a GM-owned NPC.
    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("amech", "Alice Mech", "alice") });
    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("enemy", "Enemy", null) });
    await waitFor(() => alice.state!.combatants["amech"] !== undefined && alice.state!.combatants["enemy"] !== undefined);

    // Alice tries to activate the GM's enemy (which she does NOT control) — DENIED at the
    // GATE even though the reducer would otherwise allow it (enemy is a PC-side mech on the
    // opening PC side, alive + un-acted). The clean gate proof: nobody ends up mid-turn.
    alice.command({ type: "activate_unit", actorId: "alice", combatantId: "enemy" });
    await settle();
    expect(alice.state!.activation.turn.phase).toBe("idle");

    // Alice activates her OWN unit — ALLOWED (the self-activation relaxation). In the
    // two-phase model `activate_unit` makes it the mid-turn (acting) unit.
    alice.command({ type: "activate_unit", actorId: "alice", combatantId: "amech" });
    await waitFor(() => activeActor(alice.state!.activation) === "amech");
    expect(activeActor(alice.state!.activation)).toBe("amech");

    // Bob tries to activate Alice's mech — DENIED (he doesn't control it). amech stays the
    // mid-turn unit, untouched by Bob.
    bob.command({ type: "activate_unit", actorId: "bob", combatantId: "amech" });
    await settle();
    expect(activeActor(alice.state!.activation)).toBe("amech");

    // The GM UNDOES Alice's activation — round-trips even though the `set_activation`
    // inverse is gate-denied for a player (undo replays the inverse off the gate, never
    // through `allowed`/`permits` at all — an orthogonal property from WHO may issue the
    // undo request). The requester must be the GM: the shared gameplay stack is what Alice's
    // `activate_unit` landed on, and a player cannot gameplay-undo it herself. amech is no
    // longer mid-turn.
    gm.undo();
    await waitFor(() => alice.state!.activation.turn.phase === "idle");
    expect(alice.state!.activation.turn.phase).toBe("idle");

    // The GM activates the enemy — unrestricted by the relaxation (GM ⇒ anything).
    gm.command({ type: "activate_unit", actorId: "gm", combatantId: "enemy" });
    await waitFor(() => activeActor(alice.state!.activation) === "enemy");
    expect(activeActor(alice.state!.activation)).toBe("enemy");

    gm.close();
    alice.close();
    bob.close();
  });
});

describe("player-combat-surface Phase 4.1 — the player command set engages the gate over the ws path (status + track edits)", () => {
  // The gate ALLOWS each of HP/heat/status edits on an owned combatant and DENIES each on a
  // combatant another slot owns — no broadcast, no state change — over the same hello-gated
  // ws path the browser rides.
  test("a player edits its OWN combatant's HP/heat/status; the same edits on the enemy are denied", async () => {
    const enc = "edits-fight";
    const gm = new EncounterClient(encUrl, TOKENS.gm, enc);
    const alice = new EncounterClient(encUrl, TOKENS.alice, enc);
    await Promise.all([gm.open(), alice.open()]);

    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("amech", "Alice Mech", "alice") });
    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("enemy", "Enemy", null) });
    await waitFor(() => alice.state!.combatants["amech"] !== undefined && alice.state!.combatants["enemy"] !== undefined);

    // set_hp — own ALLOWED, enemy DENIED.
    alice.command({ type: "set_hp", actorId: "alice", combatantId: "amech", hp: 12 });
    await waitFor(() => alice.state!.combatants["amech"]!.current.hp === 12);
    alice.command({ type: "set_hp", actorId: "alice", combatantId: "enemy", hp: 1 });
    await settle();
    expect(alice.state!.combatants["enemy"]!.current.hp).toBe(20);

    // set_heat — own ALLOWED, enemy DENIED.
    alice.command({ type: "set_heat", actorId: "alice", combatantId: "amech", heat: 3 });
    await waitFor(() => alice.state!.combatants["amech"]!.current.heat === 3);
    alice.command({ type: "set_heat", actorId: "alice", combatantId: "enemy", heat: 5 });
    await settle();
    expect(alice.state!.combatants["enemy"]!.current.heat).toBe(0);

    // apply_status — own ALLOWED, enemy DENIED.
    alice.command({ type: "apply_status", actorId: "alice", combatantId: "amech", status: "Impaired" });
    await waitFor(() => alice.state!.combatants["amech"]!.statuses.some((s) => s.name === "Impaired"));
    alice.command({ type: "apply_status", actorId: "alice", combatantId: "enemy", status: "Lock On" });
    await settle();
    expect(alice.state!.combatants["enemy"]!.statuses).toHaveLength(0);

    // remove_status — own ALLOWED.
    alice.command({ type: "remove_status", actorId: "alice", combatantId: "amech", status: "Impaired" });
    await waitFor(() => !alice.state!.combatants["amech"]!.statuses.some((s) => s.name === "Impaired"));

    gm.close();
    alice.close();
  });
});

describe("player-combat-surface Phase 4.2 — apply_resolved gates on the ATTACKER/source, not the touched target", () => {
  // The standing-resolution path (`apply_resolved`) keys on the attacker recorded in the
  // to_hit step — the source the player owns — NOT the combatants whose HP the steps
  // write. The intent path is proven above; this drives `apply_resolved` DIRECTLY so the
  // command-level gate is the thing under test, and it GUARDS the inverse: the
  // self-activation relaxation added a per-combatant `controls(command.combatantId)` case,
  // and `apply_resolved` must NOT be re-keyed onto a touched combatant.
  function attackSteps(attacker: string, target: string) {
    return [
      { op: "to_hit" as const, attacker, target, d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "evasion" as const, defense: 8, result: "hit" as const },
      { op: "hp_delta" as const, target, delta: -5 },
    ];
  }

  test("a player's resolved attack writes the enemy's HP and PASSES (owns the attacker); a resolution it does NOT initiate is DENIED even when it touches a unit the player owns", async () => {
    const enc = "resolved-fight";
    const gm = new EncounterClient(encUrl, TOKENS.gm, enc);
    const alice = new EncounterClient(encUrl, TOKENS.alice, enc);
    await Promise.all([gm.open(), alice.open()]);

    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("amech", "Alice Mech", "alice") });
    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("enemy", "Enemy", null) });
    await waitFor(() => alice.state!.combatants["amech"] !== undefined && alice.state!.combatants["enemy"] !== undefined);

    // ALLOWED: Alice owns the attacker (amech). The steps write the ENEMY's HP — a
    // combatant Alice does NOT own — and that must pass, because the gate keys on the
    // source, not the touched cells.
    alice.command({ type: "apply_resolved", actorId: "alice", steps: attackSteps("amech", "enemy"), kind: "attack" });
    await waitFor(() => alice.state!.combatants["enemy"]!.current.hp === 15);
    expect(alice.state!.combatants["enemy"]!.current.hp).toBe(15);

    // THE GUARD (against re-keying onto the touched combatant): a resolution whose
    // ATTACKER is the enemy (Alice does NOT own it) but whose hp_delta TOUCHES Alice's
    // own mech. If the gate had been re-keyed onto the touched combatant, Alice owning
    // `amech` would wrongly let this through. Keyed on the attacker, it is DENIED — the
    // enemy's "attack on Alice" is not Alice's to issue. amech's HP is unchanged.
    const amechHpBefore = alice.state!.combatants["amech"]!.current.hp;
    alice.command({ type: "apply_resolved", actorId: "alice", steps: attackSteps("enemy", "amech"), kind: "attack" });
    await settle();
    expect(alice.state!.combatants["amech"]!.current.hp).toBe(amechHpBefore);

    // And the GM may issue that same enemy-initiated resolution — unrestricted.
    gm.command({ type: "apply_resolved", actorId: "gm", steps: attackSteps("enemy", "amech"), kind: "attack" });
    await waitFor(() => alice.state!.combatants["amech"]!.current.hp === amechHpBefore - 5);
    expect(alice.state!.combatants["amech"]!.current.hp).toBe(amechHpBefore - 5);

    gm.close();
    alice.close();
  });
});

describe("combat-map-annotations Phase 1 — the FIRST player-writable map primitive (decisions/0070 §3)", () => {
  // Unlike every other map-authoring primitive (terrain/edges/rooms — GM-only), a player
  // may `add_annotation` directly. The gate: `add_annotation` checks the NEW annotation's
  // own `authorSlotId` against the verified actor (a forged authorship is denied, exactly
  // like `create_pilot`'s `owner` forgery test above); `remove_annotation`/`set_annotation`
  // check the EXISTING annotation's `authorSlotId` — owner + GM erase, never a shared
  // whiteboard where any player erases any other's marks.
  test("a player authors its own annotation; forged authorship is denied; owner+GM erase, cross-owner denied", async () => {
    const enc = "annotations-fight";
    const gm = new EncounterClient(encUrl, TOKENS.gm, enc);
    const alice = new EncounterClient(encUrl, TOKENS.alice, enc);
    const bob = new EncounterClient(encUrl, TOKENS.bob, enc);
    await Promise.all([gm.open(), alice.open(), bob.open()]);

    // Alice adds an annotation she authors — ALLOWED.
    alice.command({
      type: "add_annotation",
      actorId: "alice",
      annotation: { id: "a1", kind: "polyline", points: [{ x: 0, y: 0 }, { x: 40, y: 0 }], color: "cyan", authorSlotId: "alice" },
    });
    await waitFor(() => alice.state!.annotations?.["a1"] !== undefined);
    expect(alice.state!.annotations!["a1"]!.authorSlotId).toBe("alice");

    // Alice tries to add one FORGED as Bob's authorship — DENIED (no-op; never appears).
    alice.command({
      type: "add_annotation",
      actorId: "alice",
      annotation: { id: "forged", kind: "polyline", points: [{ x: 1, y: 1 }], color: "amber", authorSlotId: "bob" },
    });
    await settle();
    expect(alice.state!.annotations?.["forged"]).toBeUndefined();

    // Bob tries to REMOVE Alice's stroke — DENIED; still present.
    bob.command({ type: "remove_annotation", actorId: "bob", annotationId: "a1" });
    await settle();
    expect(alice.state!.annotations!["a1"]).toBeDefined();

    // Bob tries to RECOLOR (set_annotation) Alice's stroke — DENIED; color unchanged.
    bob.command({
      type: "set_annotation",
      actorId: "bob",
      annotation: { id: "a1", kind: "polyline", points: [{ x: 0, y: 0 }, { x: 40, y: 0 }], color: "pink", authorSlotId: "alice" },
    });
    await settle();
    expect(alice.state!.annotations!["a1"]!.color).toBe("cyan");

    // The GM removes Alice's stroke — ALLOWED (owner + GM erase — never a shared-whiteboard
    // mode where any player erases any other's marks).
    gm.command({ type: "remove_annotation", actorId: "gm", annotationId: "a1" });
    await waitFor(() => alice.state!.annotations?.["a1"] === undefined);
    expect(alice.state!.annotations?.["a1"]).toBeUndefined();

    // Bob adds his OWN stroke, then removes it himself — ALLOWED both ways (any player may
    // always clear its own scribbles).
    bob.command({
      type: "add_annotation",
      actorId: "bob",
      annotation: { id: "b1", kind: "freehand", points: [{ x: 2, y: 2 }, { x: 3, y: 3 }], color: "green", authorSlotId: "bob" },
    });
    await waitFor(() => alice.state!.annotations?.["b1"] !== undefined);
    bob.command({ type: "remove_annotation", actorId: "bob", annotationId: "b1" });
    await waitFor(() => alice.state!.annotations?.["b1"] === undefined);
    expect(alice.state!.annotations?.["b1"]).toBeUndefined();

    gm.close();
    alice.close();
    bob.close();
  });
});

describe("ai-cascade-subsystem P2 — Cascading control-reroute + Shut-Down recovery over the real gate", () => {
  // A player's unit goes rogue (the GM lands the `Cascading` marker directly here — the
  // automatic 1d20 trigger inside resolveOverheating/resolveStructureDamage is proven
  // elsewhere; this test covers the control-reroute + recovery over the REAL server wall).
  // Proves: a non-shutdown command/intent against the Cascading unit is REJECTED
  // server-side (no broadcast/no state change); `request_shutdown` is ACCEPTED and clears
  // Cascading; afterward the Cascading-specific deny is LIFTED at the gate level (a plain
  // gate-only mutation like `apply_status`/`set_hp`, which carries no reducer legality
  // wall, passes again — the mech's now-Shut-Down Stunned can't-act wall is a SEPARATE,
  // existing gate this test doesn't exercise). GM commands pass throughout.
  test("non-GM denied-but-shutdown on a Cascading unit; Shut Down clears Cascading and lifts the gate deny; GM unaffected throughout", async () => {
    const enc = "cascade-fight";
    const gm = new EncounterClient(encUrl, TOKENS.gm, enc);
    const alice = new EncounterClient(encUrl, TOKENS.alice, enc);
    await Promise.all([gm.open(), alice.open()]);

    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("amech", "Alice Mech", "alice") });
    await waitFor(() => alice.state!.combatants["amech"] !== undefined);

    // The GM lands the Cascading marker on Alice's mech — it has gone rogue.
    gm.command({ type: "apply_status", actorId: "gm", combatantId: "amech", status: "Cascading" });
    await waitFor(() => alice.state!.combatants["amech"]!.statuses.some((s) => s.name === "Cascading"));

    // Alice's direct command against her OWN (now-Cascading) unit is REJECTED server-side —
    // no broadcast, no state change (the unit is under GM control now).
    alice.command({ type: "apply_status", actorId: "alice", combatantId: "amech", status: "Impaired" });
    await settle();
    expect(alice.state!.combatants["amech"]!.statuses.some((s) => s.name === "Impaired")).toBe(false);

    // Same for a resolution INTENT (not just a direct command): request_activate is denied
    // before any dice are drawn — the actor never enters "acting".
    alice.intent({ type: "request_activate", actor: "amech", action: "act_something" });
    await settle();
    expect(alice.state!.activation.turn.phase).toBe("idle");

    // Alice fires request_shutdown through the SAME Cascading unit — ACCEPTED (RAW: "this
    // is the only action a pilot in a cascading mech can take").
    alice.intent({ type: "request_shutdown", actor: "amech" });
    await waitFor(() => alice.state!.combatants["amech"]!.statuses.some((s) => s.name === "Shut Down"));
    expect(alice.state!.combatants["amech"]!.statuses.some((s) => s.name === "Cascading")).toBe(false);

    // Afterward, the Cascading-specific deny is LIFTED at the gate: the same gate-only
    // mutation that was denied above now passes for Alice again.
    alice.command({ type: "apply_status", actorId: "alice", combatantId: "amech", status: "Impaired" });
    await waitFor(() => alice.state!.combatants["amech"]!.statuses.some((s) => s.name === "Impaired"));
    expect(alice.state!.combatants["amech"]!.statuses.some((s) => s.name === "Impaired")).toBe(true);

    // The GM's commands pass throughout, unaffected by the whole sequence.
    gm.command({ type: "set_heat", actorId: "gm", combatantId: "amech", heat: 2 });
    await waitFor(() => alice.state!.combatants["amech"]!.current.heat === 2);
    expect(alice.state!.combatants["amech"]!.current.heat).toBe(2);

    gm.close();
    alice.close();
  });
});

describe("unit-control-assignment Phase 1.6 — set_controller MOVES the gate, over the real ws", () => {
  // A GM-owned, hostile-side unit starts out-of-reach for every player (the ordinary
  // ownership gate). The GM reassigns it with `set_controller` — control AND side in one
  // command — and the SAME player command that was denied a moment ago is now accepted,
  // with a POSITIVE witness (authoritative HP actually changed, not just "no error"). A
  // second, uninvolved player slot stays denied throughout — proof the gate moved to the
  // one slot named, not that it opened up for everyone. The inverse (the same command
  // type, carrying both prior values) restores control+side exactly and re-denies Alice.
  function allyFor(controllerSlotId: string | null, allegiance: "pc" | "npc"): Combatant {
    const base = mech("ally", "Neutral Ally", controllerSlotId);
    return { ...base, base: { ...base.base, allegiance } };
  }

  test("player command denied on a GM-owned unit; GM reassigns control+side; the SAME command is accepted (positive witness); a different player stays denied; the inverse restores both prior values and re-denies", async () => {
    const enc = "control-fight";
    const gm = new EncounterClient(encUrl, TOKENS.gm, enc);
    const alice = new EncounterClient(encUrl, TOKENS.alice, enc);
    const bob = new EncounterClient(encUrl, TOKENS.bob, enc);
    await Promise.all([gm.open(), alice.open(), bob.open()]);

    // Seed a GM-owned, hostile-side NPC: controllerSlotId: null, allegiance: "npc".
    gm.command({ type: "add_combatant", actorId: "gm", combatant: allyFor(null, "npc") });
    await waitFor(() => alice.state!.combatants["ally"] !== undefined);
    expect(alice.state!.combatants["ally"]!.controllerSlotId ?? null).toBeNull();
    expect(alice.state!.combatants["ally"]!.base.allegiance).toBe("npc");

    // 1. A control-gated command (set_hp) from Alice against the GM-owned unit — DENIED.
    // Negative witness: read authoritative state, confirm HP did NOT change.
    alice.command({ type: "set_hp", actorId: "alice", combatantId: "ally", hp: 5 });
    await settle();
    expect(alice.state!.combatants["ally"]!.current.hp).toBe(20);

    // 2. The GM reassigns control to Alice's slot AND flips the side to pc, in the SAME
    // command — `set_controller`'s whole point (a control-only handoff could leave a
    // player-controlled unit activating in the hostile bucket).
    gm.command({ type: "set_controller", actorId: "gm", combatantId: "ally", controllerSlotId: "alice", allegiance: "pc" });
    await waitFor(() => alice.state!.combatants["ally"]!.controllerSlotId === "alice");
    expect(alice.state!.combatants["ally"]!.controllerSlotId).toBe("alice");
    expect(alice.state!.combatants["ally"]!.base.allegiance).toBe("pc");

    // CONTROL: Bob — a DIFFERENT, uninvolved player slot — issues the SAME command Alice
    // will be allowed below, and is STILL denied. Proves the gate moved to Alice's slot
    // specifically, not that it opened up for every player.
    bob.command({ type: "set_hp", actorId: "bob", combatantId: "ally", hp: 7 });
    await settle();
    expect(alice.state!.combatants["ally"]!.current.hp).toBe(20);

    // 3. Alice re-issues the IDENTICAL command denied in step 1 — ACCEPTED. POSITIVE
    // WITNESS: authoritative server HP actually changed (not exit-0/no-error).
    alice.command({ type: "set_hp", actorId: "alice", combatantId: "ally", hp: 5 });
    await waitFor(() => alice.state!.combatants["ally"]!.current.hp === 5);
    expect(alice.state!.combatants["ally"]!.current.hp).toBe(5);

    // 4. The GM applies the INVERSE — the SAME command type, carrying both prior values
    // (`SetControllerCommand`'s documented lossless symmetric inverse) — restoring
    // controllerSlotId AND allegiance exactly.
    gm.command({ type: "set_controller", actorId: "gm", combatantId: "ally", controllerSlotId: null, allegiance: "npc" });
    await waitFor(() => (alice.state!.combatants["ally"]!.controllerSlotId ?? null) === null);
    expect(alice.state!.combatants["ally"]!.controllerSlotId ?? null).toBeNull();
    expect(alice.state!.combatants["ally"]!.base.allegiance).toBe("npc");

    // 5. Alice's control is revoked again: re-issue the SAME command — DENIED once more.
    // HP stays at its step-3 value (5), never reaching the newly-attempted 9.
    alice.command({ type: "set_hp", actorId: "alice", combatantId: "ally", hp: 9 });
    await settle();
    expect(alice.state!.combatants["ally"]!.current.hp).toBe(5);

    gm.close();
    alice.close();
    bob.close();
  });
});

/**
 * **Shared control moves the gate for MORE THAN ONE slot at once**, over the real ws with
 * genuinely-verified player tokens.
 *
 * This tier is not a preference. The gate cannot be proven at the domain tier (a pure
 * `canIssueEncounter` call takes `actorId` as an argument, so it proves the predicate, not
 * that the server binds and enforces it). The CLI now CAN authenticate as a named player
 * slot (`lvtt encounter <verb> --as <slotId>` / `LVTT_AS`, `player-credential`), but that
 * doesn't make this provable as a CLI script either: each `lvtt` invocation opens and
 * closes its own short-lived socket, so proving three DISTINCT slots' sockets live
 * *simultaneously* (Bob's grant landing while Alice's and Carol's connections are still
 * open, to tell a scoped grant from a blanket one) needs three sockets held open at once —
 * exactly what a real ws integration test gives you and a one-shot CLI invocation doesn't.
 *
 * The load-bearing assertion is **Carol**. "Bob can now act on Alice's unit" is satisfied
 * just as well by a bug that unlocked the unit to every player; only a third, un-granted
 * slot staying denied discriminates a scoped grant from a blanket one.
 */
describe("unit-control-assignment Phase C1 — co-control widens the gate, scoped, over the real ws", () => {
  test("Alice owns; the GM adds Bob as a co-driver; Bob's command is ACCEPTED with a positive witness; Carol's identical command is DENIED; the inverse revokes Bob", async () => {
    const enc = "co-control-fight";
    const gm = new EncounterClient(encUrl, TOKENS.gm, enc);
    const alice = new EncounterClient(encUrl, TOKENS.alice, enc);
    const bob = new EncounterClient(encUrl, TOKENS.bob, enc);
    const carol = new EncounterClient(encUrl, TOKENS.carol, enc);
    await Promise.all([gm.open(), alice.open(), bob.open(), carol.open()]);

    // Seed a unit Alice owns of record, with no co-drivers.
    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("rig", "Terraforming Rig", "alice") });
    await waitFor(() => bob.state!.combatants["rig"] !== undefined);
    expect(bob.state!.combatants["rig"]!.controllerSlotId).toBe("alice");
    expect(bob.state!.combatants["rig"]!.coControllerSlotIds).toBeUndefined();

    // 1. Bob is not a controller yet — DENIED. Negative witness: HP did NOT change.
    bob.command({ type: "set_hp", actorId: "bob", combatantId: "rig", hp: 12 });
    await settle();
    expect(bob.state!.combatants["rig"]!.current.hp).toBe(20);

    // 2. The GM grants Bob co-control. Alice stays the owner of record — that asymmetry is
    // deliberate: attribution, party size, and deploy inheritance keep reading the scalar.
    gm.command({
      type: "set_controller",
      actorId: "gm",
      combatantId: "rig",
      controllerSlotId: "alice",
      coControllerSlotIds: ["bob"],
    });
    await waitFor(() => (bob.state!.combatants["rig"]!.coControllerSlotIds ?? []).includes("bob"));
    expect(bob.state!.combatants["rig"]!.controllerSlotId).toBe("alice");

    // 3. Bob re-issues the IDENTICAL command denied in step 1 — ACCEPTED, with a POSITIVE
    // witness (authoritative HP actually moved, not merely "no error came back").
    bob.command({ type: "set_hp", actorId: "bob", combatantId: "rig", hp: 12 });
    await waitFor(() => bob.state!.combatants["rig"]!.current.hp === 12);
    expect(bob.state!.combatants["rig"]!.current.hp).toBe(12);

    // 4. THE CONTROL. Carol — a third player, never granted anything — issues the same
    // command. DENIED. Without this, step 3 is equally consistent with the unit having
    // been unlocked to every player.
    carol.command({ type: "set_hp", actorId: "carol", combatantId: "rig", hp: 3 });
    await settle();
    expect(bob.state!.combatants["rig"]!.current.hp).toBe(12);

    // 5. Alice, the owner of record, still controls it — sharing grants, never transfers.
    alice.command({ type: "set_hp", actorId: "alice", combatantId: "rig", hp: 15 });
    await waitFor(() => bob.state!.combatants["rig"]!.current.hp === 15);
    expect(bob.state!.combatants["rig"]!.current.hp).toBe(15);

    // 6. The inverse revokes the share: the same command type carrying the prior co-list
    // (an explicit `[]`, since the combatant had none — see setController.test.ts for why
    // omitting would be wrong here). Bob is denied once more.
    gm.command({
      type: "set_controller",
      actorId: "gm",
      combatantId: "rig",
      controllerSlotId: "alice",
      coControllerSlotIds: [],
    });
    await waitFor(() => (bob.state!.combatants["rig"]!.coControllerSlotIds ?? []).length === 0);
    bob.command({ type: "set_hp", actorId: "bob", combatantId: "rig", hp: 1 });
    await settle();
    expect(bob.state!.combatants["rig"]!.current.hp).toBe(15);

    gm.close();
    alice.close();
    bob.close();
    carol.close();
  });

  // A GM-owned unit with a non-empty co-list is the useful shape for RAW's player-nominated
  // allied NPC (Core p.60). Proving it over real ws matters because
  // `controllerSlotId: null` is overloaded three ways in the server (GM-owned for the gate,
  // "attribute to the sender" for resolutions, "the GM is the audience" for waits), so
  // "nobody owns it but two players drive it" is exactly the combination most likely to
  // fall down a null-handling crack.
  test("a GM-owned unit with two co-drivers is drivable by BOTH of them, and by nobody else", async () => {
    const enc = "allied-npc-fight";
    const gm = new EncounterClient(encUrl, TOKENS.gm, enc);
    const alice = new EncounterClient(encUrl, TOKENS.alice, enc);
    const bob = new EncounterClient(encUrl, TOKENS.bob, enc);
    const carol = new EncounterClient(encUrl, TOKENS.carol, enc);
    await Promise.all([gm.open(), alice.open(), bob.open(), carol.open()]);

    gm.command({ type: "add_combatant", actorId: "gm", combatant: mech("ally", "Allied NPC", null) });
    await waitFor(() => alice.state!.combatants["ally"] !== undefined);

    gm.command({
      type: "set_controller",
      actorId: "gm",
      combatantId: "ally",
      controllerSlotId: null,
      coControllerSlotIds: ["alice", "bob"],
    });
    await waitFor(() => (alice.state!.combatants["ally"]!.coControllerSlotIds ?? []).length === 2);
    expect(alice.state!.combatants["ally"]!.controllerSlotId ?? null).toBeNull();

    alice.command({ type: "set_hp", actorId: "alice", combatantId: "ally", hp: 18 });
    await waitFor(() => alice.state!.combatants["ally"]!.current.hp === 18);

    bob.command({ type: "set_hp", actorId: "bob", combatantId: "ally", hp: 16 });
    await waitFor(() => alice.state!.combatants["ally"]!.current.hp === 16);

    // The control again: ownerless does NOT mean open to everyone.
    carol.command({ type: "set_hp", actorId: "carol", combatantId: "ally", hp: 2 });
    await settle();
    expect(alice.state!.combatants["ally"]!.current.hp).toBe(16);

    gm.close();
    alice.close();
    bob.close();
    carol.close();
  });
});

/**
 * **Phase G — a CONTROL-ONLY grant moves the gate, and moves nothing else** (`decisions/0179`).
 *
 * The developer's 2026-09-19 ruling asked for "grant a PC control of an NPC without affecting
 * anything else," and the grill found that the co-controller list already IS that grant. What
 * this proves over real ws — which the domain tier structurally cannot, because the gate needs
 * two genuinely verified player identities — is that the grant reaches `canIssueEncounter`
 * **without** a view grant riding along: Alice can drive a GM-owned hostile she has not been
 * shown, Carol (the control) cannot, and a revoke puts the wall back.
 *
 * Carol is load-bearing. Without her, "Alice can act on a GM-owned unit" is equally consistent
 * with the gate having been unlocked for every player, which is a strictly worse bug than the
 * one the test is aimed at.
 */
describe("unit-control-assignment Phase G — a control-only grant moves the gate, over the real ws", () => {
  test("GM grants CTRL only (no EYES, owner stays GM): Alice's set_hp on the GM-owned hostile is ACCEPTED, Carol's identical command is DENIED, revoke re-denies Alice", async () => {
    const enc = "control-only-grant";
    const gm = new EncounterClient(encUrl, TOKENS.gm, enc);
    const alice = new EncounterClient(encUrl, TOKENS.alice, enc);
    const carol = new EncounterClient(encUrl, TOKENS.carol, enc);
    await Promise.all([gm.open(), alice.open(), carol.open()]);

    // A GM-owned hostile: no owner of record, NPC side. Nothing about the grant will change
    // either — that decoupling is the whole ruling.
    const hostile: Combatant = {
      ...mech("hostile", "Hostile NPC", null),
      base: { ...mech("hostile", "Hostile NPC", null).base, allegiance: "npc" },
    };
    gm.command({ type: "add_combatant", actorId: "gm", combatant: hostile });
    await waitFor(() => alice.state!.combatants["hostile"] !== undefined);

    // 1. The negative witness BEFORE the grant: Alice is denied, HP unmoved.
    alice.command({ type: "set_hp", actorId: "alice", combatantId: "hostile", hp: 9 });
    await settle();
    expect(alice.state!.combatants["hostile"]!.current.hp).toBe(20);

    // 2. The grant: CTRL only. Owner stays null (GM-owned of record), side stays "npc", and
    // NO visibility grant is written — a control grant confers no view (`decisions/0179`).
    gm.command({
      type: "set_controller",
      actorId: "gm",
      combatantId: "hostile",
      controllerSlotId: null,
      coControllerSlotIds: ["alice"],
    });
    await waitFor(() => (alice.state!.combatants["hostile"]!.coControllerSlotIds ?? []).includes("alice"));
    expect(alice.state!.combatants["hostile"]!.controllerSlotId ?? null).toBeNull();
    expect(alice.state!.combatants["hostile"]!.base.allegiance).toBe("npc");
    expect(alice.state!.combatants["hostile"]!.visibilityGrantSlotIds).toBeUndefined();

    // 3. The positive witness: Alice's identical command now lands.
    alice.command({ type: "set_hp", actorId: "alice", combatantId: "hostile", hp: 14 });
    await waitFor(() => alice.state!.combatants["hostile"]!.current.hp === 14);

    // 4. THE CONTROL: Carol, a verified player who was granted nothing, is still denied.
    carol.command({ type: "set_hp", actorId: "carol", combatantId: "hostile", hp: 1 });
    await settle();
    expect(alice.state!.combatants["hostile"]!.current.hp).toBe(14);

    // 5. Revoke: the same command type carrying an explicit empty co-list. Alice is denied
    // again, and the HP stays where step 3 left it.
    gm.command({
      type: "set_controller",
      actorId: "gm",
      combatantId: "hostile",
      controllerSlotId: null,
      coControllerSlotIds: [],
    });
    await waitFor(() => (alice.state!.combatants["hostile"]!.coControllerSlotIds ?? []).length === 0);
    alice.command({ type: "set_hp", actorId: "alice", combatantId: "hostile", hp: 2 });
    await settle();
    expect(alice.state!.combatants["hostile"]!.current.hp).toBe(14);

    gm.close();
    alice.close();
    carol.close();
  });
});
