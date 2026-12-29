/**
 * **The population canary: originating-socket replies keep arriving as the live socket
 * count grows.** The planning session's throwaway reproduction (`backend-socket-reply-ceiling`,
 * 2026-08-03), promoted into a permanent test.
 *
 * ## What this pins, and what it deliberately does not
 *
 * The friction capture that opened this project claimed a **count-based ceiling**: "past ~10
 * live sockets on one server the harness starts dropping originating-socket-only replies (a
 * rejection relay, an undo echo) under send backpressure while broadcasts still land." That
 * claim was disproven live at planning — replies arrived in 5–6ms at every population from 2
 * to 39 server-wide sockets, including 15 in a single room — and the *real* defect turned out
 * to be population-independent: Bun's `ServerWebSocket.send()` silently discards a frame past
 * the per-socket ~16MiB `backpressureLimit`, which `backend/src/roomSocket.ts` now makes loud
 * (log + close → reconnect → `encounter_welcome` full-state resync). That drop branch is unit-
 * pinned in `roomSocket.test.ts`.
 *
 * So this file exists for exactly one job: **pin that no socket-count ceiling creeps back in.**
 * It is the capture's third "done means" — the >10-socket regression test — and nothing more:
 *
 *  - It is **not a load measurement.** Nothing here asserts a latency bound; it asserts
 *    *arrival*. A slow box makes it slower, never red. (`ws-suite-load-contention` owns
 *    suite/runner load behavior and the quiet-box measurement; this file is deterministic
 *    delivery.)
 *  - It is **not a stalled-reader wire test.** Genuinely filling Bun's 16MiB buffer needs a raw
 *    TCP client that completes the handshake and then never reads — subprocess choreography
 *    disproportionate to what the unit red already proves. Ruled out of scope at planning; do
 *    not build one here.
 *
 * ## Why sockets are LEAKED inside a test
 *
 * The capture's failing configuration was a flow-test file whose clients were never closed, so
 * the population accumulated across the file's lifetime. Reproducing "does a reply still land
 * at population N" requires that accumulation to be real: every socket opened by a probe round
 * stays open for the rest of the file and is torn down only in `afterAll`. This is the one
 * place in the backend suite where leaking is the point rather than a bug.
 *
 * ## The three signals, and why each is a distinct failure mode
 *
 * Each probe drives one socket and waits for three different pieces of server plumbing:
 *
 *  1. **rejection relay** — an illegal `encounter_command` (a `move_token` naming a combatant
 *     that does not exist) routes through `CommandRoom.sendRejection` with the ORIGINATING
 *     socket threaded, so it is a targeted single-socket send, not a fan-out. This is the
 *     narrowest delivery path the server has, and the one the capture said vanished.
 *  2. **undo echo** — `encounter_undo` produces an `undo_state` on both of its branches (a
 *     real undo broadcasts one via `broadcastChange` → `broadcastUndoState`; a no-op undo
 *     sends one via `sendUndoState` → `sendActor`, the per-slot fan-out). Either way a NEW
 *     `undo_state` must land, which is why the assertion is "one more than the baseline"
 *     rather than "one exists" — a join already seeds `undo_state`, so the naive form would be
 *     vacuous.
 *  3. **broadcast control** — a LEGAL `add_combatant`, asserted on a DIFFERENT socket in the
 *     same room than the one that sent it. This is the control the capture's own description
 *     leans on ("broadcasts still land"): if the broadcast were failing too, the failure would
 *     be "the server is wedged", not "originating-socket replies are being dropped". Asserting
 *     it on the sender would prove nothing about fan-out.
 *
 * The probes run against the REAL exported backend (`backend/src/index`'s default
 * `{ port, fetch, websocket }` re-served on `Bun.serve({ port: 0 })`, the pattern
 * `wsPayloadCap.integration.test.ts` and `presence.integration.test.ts` use) behind
 * `testWorldEnv`'s isolated world folder — a hand-rolled Hono app would only prove the
 * harness's own wiring, and the whole question here is about production's send path.
 * **`port: 0`** matters: sibling build lanes run this repo's suite concurrently, so a fixed
 * port would collide across worktrees.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  WS_ENCOUNTER_PATH,
  GAME_LOGIN_PATH,
  decode,
  encode,
  type EncounterClientMessage,
  type EncounterServerMessage,
  type GameLoginResponse,
} from "@lancer-vtt/shared";
import { hexCell, type Combatant } from "@lancer-vtt/domain";
// Isolate this file's default world folder before booting the real server.
import "./testWorldEnv";
import backend from "./index";

let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;
/** Every socket this file opened — leaked for the file's lifetime (see the header), closed here. */
const leaked: WebSocket[] = [];
/** The GM's reclaim token + slot id, minted once over the real REST handshake. */
let gmToken: string;
let gmSlot: string;

/** Poll a predicate until true (or time out), naming what was waited on. */
async function waitFor(pred: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out: ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A raw encounter-socket client: every decoded server message, plus a sender. */
type Client = {
  received: EncounterServerMessage[];
  send: (msg: EncounterClientMessage) => void;
  /** How many messages of `type` have arrived so far — the baseline for a "one MORE" wait. */
  count: (type: EncounterServerMessage["type"]) => number;
};

/**
 * Open one encounter socket, join `encounterId` as the GM, and settle on its
 * `encounter_welcome`. The socket is registered in `leaked` and never closed until `afterAll`.
 */
async function joinEncounter(encounterId: string): Promise<Client> {
  const ws = new WebSocket(`${baseUrl.replace("http", "ws")}${WS_ENCOUNTER_PATH}`);
  leaked.push(ws);
  const received: EncounterServerMessage[] = [];
  ws.addEventListener("message", (ev) => {
    try {
      received.push(decode<EncounterServerMessage>(String(ev.data)));
    } catch {
      /* ignore undecodable frames */
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error(`encounter socket failed to open for ${encounterId}`)), { once: true });
  });
  const client: Client = {
    received,
    send: (msg) => ws.send(encode(msg)),
    count: (type) => received.filter((m) => m.type === type).length,
  };
  client.send({ type: "encounter_join", encounterId, token: gmToken });
  await waitFor(() => client.count("encounter_welcome") > 0, `encounter_welcome for ${encounterId}`);
  return client;
}

/** A GM-owned mech — no `controllerSlotId` needed; the GM passes `canIssueEncounter` outright. */
function gmMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/**
 * Drive the three signals from `sender`, with `observer` (a DIFFERENT socket in the same room)
 * as the broadcast witness. `tag` names the probe in every timeout message, so a red says which
 * population and which room it died at rather than "waitFor timed out".
 *
 * Every wait is baseline-relative ("one MORE than before this send"), so an earlier round's
 * messages can never satisfy a later round's assertion.
 */
async function probe(sender: Client, observer: Client, tag: string): Promise<void> {
  // 1. Rejection relay — the targeted, originating-socket-only send.
  const rejectsBefore = sender.count("encounter_command_rejected");
  sender.send({
    type: "encounter_command",
    seq: 1,
    command: { type: "move_token", actorId: gmSlot, combatantId: `no-such-combatant-${tag}`, to: hexCell(0, 0) },
  });
  await waitFor(
    () => sender.count("encounter_command_rejected") > rejectsBefore,
    `${tag}: rejection relay for the illegal move_token`,
  );

  // 2. Undo echo — a new `undo_state`, on whichever of the two undo branches fires.
  const undoStatesBefore = sender.count("undo_state");
  sender.send({ type: "encounter_undo" });
  await waitFor(() => sender.count("undo_state") > undoStatesBefore, `${tag}: undo_state after encounter_undo`);

  // 3. Broadcast control — asserted on the OBSERVER, so it proves fan-out, not self-echo.
  const changesBefore = observer.count("encounter_change");
  sender.send({
    type: "encounter_command",
    seq: 2,
    command: { type: "add_combatant", actorId: gmSlot, combatant: gmMech(`m-${tag}`) },
  });
  await waitFor(
    () => observer.count("encounter_change") > changesBefore,
    `${tag}: broadcast control (encounter_change on a sibling socket)`,
  );
}

beforeAll(async () => {
  const b = backend as { fetch: (req: Request, server: unknown) => Response | Promise<Response>; websocket: unknown };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  baseUrl = `http://localhost:${server.port}`;

  // The real REST handshake. `LVTT_HOST_KEY` is unset under `testWorldEnv`, and
  // `resolveHostKey` defaults to `"gm"` (`index.ts`) — so this is the ordinary GM login.
  const res = await fetch(`${baseUrl}${GAME_LOGIN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hostKey: "gm" }),
  });
  expect(res.status).toBe(200);
  const login = (await res.json()) as GameLoginResponse;
  gmToken = login.token;
  gmSlot = login.slotId;
  expect(login.role).toBe("gm");
});

afterAll(() => {
  for (const ws of leaked) {
    try {
      ws.close();
    } catch {
      /* best-effort */
    }
  }
  server?.stop(true);
});

describe("reply delivery at scale — no socket-count ceiling (backend-socket-reply-ceiling Phase 2)", () => {
  test("all three signals arrive at every cumulative population as 20 sockets accumulate across 5 rooms", async () => {
    // Five rooms, four sockets each, opened in rounds. Nothing is closed between rounds, so
    // the server-wide population steps 4 → 8 → 12 → 16 → 20 and the probe re-runs at each
    // step. A count-based ceiling would show up as the FIRST round past its threshold going
    // red while the earlier ones passed — which is exactly what the friction capture described.
    for (let round = 0; round < 5; round++) {
      const roomId = `reply-ceiling-canary-spread-${round}`;
      const clients: Client[] = [];
      for (let i = 0; i < 4; i++) clients.push(await joinEncounter(roomId));
      const population = (round + 1) * 4;

      // Probe from a socket in the room just opened, witnessed by its neighbour.
      await probe(clients[0]!, clients[1]!, `spread-round-${round}-pop-${population}`);

      // ...and from the LAST socket opened, so the probe isn't always the room's oldest
      // connection (a per-socket bookkeeping ceiling would plausibly bite the newest one).
      await probe(clients[3]!, clients[2]!, `spread-round-${round}-newest-pop-${population}`);
    }
    // The population really did accumulate — the leak is load-bearing, so assert it rather
    // than trusting that nothing closed a socket behind our back.
    expect(leaked.length).toBe(20);
    expect(leaked.filter((ws) => ws.readyState === WebSocket.OPEN).length).toBe(20);
  });

  test("all three signals arrive with 15 sockets in ONE room (35 server-wide)", async () => {
    // The dense case: the previous test's 20 sockets are still open, so this room's 15 push
    // the server-wide count to 35 — comfortably past the capture's claimed ~10 — while also
    // concentrating them on a single room's slot `Set` and `watermarks` map, the bookkeeping a
    // per-room ceiling would live in.
    const roomId = "reply-ceiling-canary-dense";
    const clients: Client[] = [];
    for (let i = 0; i < 15; i++) clients.push(await joinEncounter(roomId));
    expect(leaked.length).toBe(35);

    // Probe from the first, middle, and last socket of the dense room — every one of them
    // gets its own rejection relay and undo echo, and every one's broadcast reaches a sibling.
    for (const [label, senderIdx, observerIdx] of [
      ["dense-first", 0, 1],
      ["dense-middle", 7, 8],
      ["dense-last", 14, 13],
    ] as const) {
      await probe(clients[senderIdx]!, clients[observerIdx]!, label);
    }

    // A broadcast from the dense room reaches EVERY one of its 15 sockets, not just the
    // sibling the probe watched — the fan-out loop itself is complete at this population.
    const before = clients.map((c) => c.count("encounter_change"));
    clients[0]!.send({
      type: "encounter_command",
      seq: 3,
      command: { type: "add_combatant", actorId: gmSlot, combatant: gmMech("m-dense-fanout") },
    });
    await waitFor(
      () => clients.every((c, i) => c.count("encounter_change") > before[i]!),
      "dense: encounter_change reaching all 15 sockets in the room",
    );

    expect(clients.filter((c) => c.received.length > 0).length).toBe(15);
  });
});
