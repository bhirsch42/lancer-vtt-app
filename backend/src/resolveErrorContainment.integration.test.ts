/**
 * PERMANENT REGRESSION PIN — a `ResolveError` thrown deep inside the `resolve()`-family (an
 * unknown combatant id, `resolve/targeting.ts`'s `requireCombatant`: `` `resolve: unknown combatant ${id}` ``)
 * must be a CONTAINED rejection, never an escape past `EncounterRoom.handle` and
 * `backend/src/index.ts`'s dispatch wrapper.
 *
 * Containment lives in `refereeIntent` (`packages/rules/src/encounter/referee/refereeIntent.ts`),
 * which wraps the whole resolve()-family switch in its own `try { … } catch (err) { if (err
 * instanceof ResolveError) return rejected(state, err.message, "unresolvable"); throw err; }`.
 * This test proves that empirically over a real ws round-trip against an authenticated PLAYER
 * socket — a garbage id could in principle take a dispatch branch that reading alone would miss.
 * It is kept permanently because a future `refereeIntent` refactor could silently reopen the hole
 * (narrowing that `try` block's scope, or moving the resolve()-family call back out of it); the
 * room boundary needs no `Result` conversion of its own as long as this stays green.
 *
 * **SCOPE: this file can never witness a PROCESS-FATAL escape — don't claim one here.** An
 * in-process `Bun.serve` server does not die from an uncaught exception in a websocket handler;
 * the real entrypoint does. The same frame that kills `bun run backend/src/index.ts` and the
 * deployed artifact leaves this harness's socket open and processing. The sync-throw claim is
 * pinned at the right seam by `wsSyncThrowContainment.integration.test.ts`, which spawns the real
 * entrypoint as a child process. Both dispatch sites wrap the call in a `try`/`catch` routing to
 * the same handler as the `.catch`, so neither limb escapes; the mirror below carries that shape.
 *
 * **Probe shape.** A garbage/non-carried `request_activate.action` id never reaches
 * `resolveActivate`: the carrier-ownership wall (`isActivateActionLegal`, rung in
 * `refereeIntent.ts` ahead of the `resolve()`-family pass) rejects it earlier as a clean
 * `"illegal"` no-op. The deep `ResolveError` invariant is still reachable, though — a genuinely
 * CARRIED action can name a target id that doesn't exist, and `resolveActivate`'s
 * `requireCombatant(state, intent.target)` throws before `gatherActions` is ever called. So the
 * probe fires a real, frozen-carried granted action (`pg_patch:0`, directly on `base.affordances`
 * so the wall passes) at a nonexistent target id: the wall has nothing to say about target
 * existence, only actor possession, so it sails through and hits the deep throw site.
 *
 * Mirrors `ownershipGate.integration.test.ts`'s real-ws harness shape (`WorldRooms.boot` over an
 * `InMemoryWorldStore` fixture, `Bun.serve({ port: 0 })`, real `WebSocket` clients), with the ws
 * handler's dispatch mirroring `backend/src/index.ts`'s ACTUAL shape (`void
 * Promise.resolve(room.handle(id, msg, socket)).catch((err) => …)`, not the simplified swallow-
 * everything `.catch(() => {})` other suites use), since the exact shape of that wrapper is what's
 * under test.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { grantedAffordance, grantedAffordanceKeys, type Affordance } from "@lancer-vtt/domain";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_ENCOUNTER_PATH,
  encode,
  decode,
  type EncounterClientMessage,
  type EncounterIntent,
  type EncounterServerMessage,
} from "@lancer-vtt/shared";
import type { Combatant } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { EncounterRoom } from "./encounterRoom";

const TOKENS = { gm: "tok-gm", alice: "tok-alice" } as const;

const store = InMemoryWorldStore.fixture({
  session: {
    state: {
      schemaVersion: 1,
      id: "g",
      name: "ResolveError Escape Probe",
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
// Anything landing here means a throw escaped ALL the way to process level — the
// worst-case outcome this probe is checking for.
const processLevelEscapes: unknown[] = [];
const onUncaught = (err: unknown) => processLevelEscapes.push(err);

beforeAll(async () => {
  world = await WorldRooms.boot(store);
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onUncaught);

  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();

  // Mirrors `backend/src/index.ts`'s ACTUAL encounter ws handler shape verbatim for the one
  // thing under test — the dispatch wrapper — including its real `.catch((err) => console.error
  // (...))` (not a silent swallow), so this probe exercises the real production wrapper shape,
  // not a weakened stand-in.
  app.get(
    WS_ENCOUNTER_PATH,
    upgradeWebSocket(() => {
      let room: EncounterRoom | undefined;
      let id: string | undefined;
      let socket: { send: (d: string) => void } | undefined;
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
          if (room === undefined || id === undefined || socket === undefined) return;
          // The EXACT shape under test — `backend/src/index.ts`'s `dispatch`, verbatim, INCLUDING
          // the `try` that guards the synchronous limb: a throw during the `room.handle(...)` call
          // itself occurs while evaluating `Promise.resolve`'s ARGUMENT, before `Promise.resolve`
          // is ever invoked, so the `.catch` alone cannot see it. Keep this mirror faithful to
          // production — the exact shape of the wrapper is what this file is pinning.
          const onHandleError = (err: unknown): void => console.error(`probe: handle failed`, err);
          try {
            void Promise.resolve(room.handle(id, msg, socket)).catch(onHandleError);
          } catch (err) {
            onHandleError(err);
          }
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
  process.off("uncaughtException", onUncaught);
  process.off("unhandledRejection", onUncaught);
});

function mech(id: string, controllerSlotId: string | null, affordances?: readonly Affordance[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", ...(affordances ? { affordances: [...affordances] } : {}) },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
    controllerSlotId,
  };
}

class EncounterClient {
  readonly ws: WebSocket;
  received: EncounterServerMessage[] = [];
  rejected: string | null = null;
  closed = false;
  constructor(url: string, readonly token: string, readonly encounterId: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<EncounterServerMessage>(String(ev.data));
      this.received.push(msg);
      if (msg.type === "encounter_reject") this.rejected = msg.reason;
    });
    this.ws.addEventListener("close", () => {
      this.closed = true;
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "encounter_join", encounterId: this.encounterId, token: this.token }));
    await waitFor(() => this.received.some((m) => m.type === "encounter_welcome") || this.rejected !== null);
  }
  command(actorId: string, kind: "add_combatant", combatant: Combatant): void {
    this.ws.send(encode({ type: "encounter_command", seq: 1, command: { type: kind, actorId, combatant } }));
  }
  intent(intent: EncounterIntent): void {
    this.ws.send(encode({ type: "encounter_intent", intent }));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    return [...this.received].reverse().find((m) => m.type === type) as Extract<EncounterServerMessage, { type: T }> | undefined;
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

async function settle(ms = 80): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

describe("Phase-4 probe — a ResolveError deep in resolveActivate (an unknown TARGET id, past a real carried action) over real ws, from an authenticated PLAYER socket", () => {
  test("is a CONTAINED rejection: encounter_command_rejected/unresolvable, socket stays open, a well-formed follow-up still works, no process-level escape", async () => {
    const gm = new EncounterClient(encUrl, TOKENS.gm, "probe-enc");
    const alice = new EncounterClient(encUrl, TOKENS.alice, "probe-enc");
    await Promise.all([gm.open(), alice.open()]);

    // `atk` genuinely carries `pg_patch:0` (frozen directly on `base.affordances`), so the
    // carrier-ownership wall (`isActivateActionLegal`) passes this actor/action pair and the
    // intent reaches `resolveActivate` for real. A purely-garbage `action` id would red
    // "illegal" at the wall instead, never touching `resolveActivate` — hence the garbage piece
    // is the `target`, which the wall has no opinion on.
    gm.command("gm", "add_combatant", mech("atk", "alice", [grantedAffordance("pg_patch", 0)]));
    await settle();

    // The forged/garbage frame: a real, carried action naming a TARGET id that exists nowhere in
    // the encounter — `resolveActivate`'s `requireCombatant(state, intent.target)` throws before
    // `gatherActions` is ever reached, the exact shape `ResolveError` fires on today.
    alice.intent({ type: "request_activate", actor: "atk", action: "pg_patch:0", target: "zzz_totally_bogus_target_id_does_not_exist_xyz" });
    await settle();

    const rej = alice.last("encounter_command_rejected");
    expect(rej).toBeDefined();
    expect(rej?.category).toBe("unresolvable");
    expect(rej?.reason).toContain("zzz_totally_bogus_target_id_does_not_exist_xyz");

    // The socket is still alive — a contained rejection, not a connection-killing throw.
    expect(alice.closed).toBe(false);
    expect(alice.ws.readyState).toBe(WebSocket.OPEN);

    // A well-formed follow-up on the SAME connection still works — the room/history didn't wedge.
    gm.command("gm", "add_combatant", mech("atk2", "alice"));
    await waitFor(() => gm.received.some((m) => m.type === "encounter_change" && (m.state as { combatants: Record<string, unknown> }).combatants["atk2"] !== undefined));

    // Nothing escaped to process level (no uncaughtException / unhandledRejection observed).
    expect(processLevelEscapes).toEqual([]);

    gm.close();
    alice.close();
  });
});
