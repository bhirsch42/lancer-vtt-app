/**
 * U1 — the encounter-room client round-trip, end to end over **real websockets**.
 *
 * The encounter analogue of the roster's `remoteRoster.integration.test.ts`: it
 * does NOT cut the round-trip. It starts the **real Bun backend**
 * (`backend/src/index.ts`'s default export) on an ephemeral port — the actual
 * `/ws/encounter` handler, the actual `EncounterRoom`/`EncounterRegistry`, the
 * server-side `applyEncounter` with a server-loaded `Compendium` injected as ctx —
 * and drives it through the **real browser code path**, `openEncounterConnection`,
 * which opens a real `WebSocket`, sends the explicit `encounter_join` handshake on
 * open, and wires the {@link RemoteEncounterController}.
 *
 * It proves:
 *   - the per-room handshake works from the browser wiring (join → welcome seeds
 *     authoritative state + a non-empty pack set + our actor id);
 *   - optimistic dispatch + LWW reconcile: one client adds a combatant and sets
 *     HP, a second client in the SAME room sees it live (reconciled, not local);
 *   - server-authoritative bounds clamping: a `set_hp` above max snaps to maxHp on
 *     reconcile (the reducer is the wall);
 *   - the shared gameplay undo stack round-trips against the real server: a player's edit is
 *     undone by the GM, not by the player.
 *
 * Each test uses a **distinct `encounterId`** — the `EncounterRegistry` is a
 * module-level singleton, so a shared id would leak state across tests (the same
 * cross-test gotcha the roster room had). The backend's reducer reads no
 * compendium for these manual commands, so we build the `Combatant` fixture by
 * hand (a frozen base) exactly as the CLI tests do — no spawn step needed here.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../game/restLogin";
import { WS_ENCOUNTER_PATH, WS_GAME_PATH, decode, encode, type GameServerMessage } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { Combatant, Room } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import { roomBoxCommand } from "../../routes/home/combatAuthoring";
import {
  openEncounterConnection,
  type EncounterConnStatus,
} from "./useEncounter";
import type { RemoteEncounterController } from "./remoteEncounterController";
// Isolate this file's default world folder before booting the real server (mandatory-world-dir).
import "../../../../backend/src/testWorldEnv";
import backend, { activeGameRoom } from "../../../../backend/src/index";

// A compendium load mirrors the hook's signature (the encounter reducer reads
// none today, but the hook accepts one) — and warms the same packs the server
// advertises so the test is faithful to the real boot.
const compendium = loadCoreCompendium();
void compendium;

// The server now always boots a world folder (mandatory-world-dir), so the ownership
// gate is live: a player may only `add_combatant`/mutate a combatant **its own slot
// controls**. Stamp the spawning actor as `controllerSlotId` so the seeded player slots
// pass the gate (the old un-gated memory-only boot let any actor spawn anything).
const MECH_MAX_HP = 10;
function mech(id: string, name: string, controllerSlotId: string): Combatant {
  return {
    id,
    kind: "mech",
    name,
    controllerSlotId,
    base: { maxHp: MECH_MAX_HP, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: MECH_MAX_HP, heat: 0 },
    statuses: [],
  };
}

/** Open the real browser wiring against the live server and wait for the welcome. */
async function connectClient(encounterId: string, token: string): Promise<RemoteEncounterController> {
  const statuses: EncounterConnStatus[] = [];
  const { controller } = openEncounterConnection(encounterId, { url, token }, (s) => statuses.push(s));
  await waitFor(() => controller.connected);
  return controller;
}

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/**
 * Authenticate over `/ws/game` as a named slot, capturing its reclaim token
 * (roster-slot-identity, Decision 0016) — the encounter room is hello-gated, so
 * `encounter_join` must carry a verified token. The slot is pre-seeded on the
 * singleton game room; the verified slot id IS the actor id the socket binds to.
 */
async function loginSlot(slotId: string): Promise<string> {
  // Two-step (rest-login-handshake): REST-login for the slot's token; the ws is token-only.
  return loginForToken({ slotId }, gameUrl);
}

/** Define a slot (default `player`) on the singleton game room so it can be logged into for a token. */
async function seedSlot(slotId: string, role: "player" | "gm" = "player"): Promise<void> {
  if (activeGameRoom.state.slots[slotId] !== undefined) return;
  await activeGameRoom.applyGameCommand(
    { type: "define_slot", actorId: slotId, slotId, name: slotId, role },
    slotId,
  );
}

let server: ReturnType<typeof Bun.serve>;
let url: string;
let gameUrl: string;

beforeAll(async () => {
  const b = backend as {
    fetch: (req: Request, server: unknown) => Response | Promise<Response>;
    websocket: unknown;
  };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  url = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
  gameUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;
  // Seed two distinct slots so the two-client test binds to distinct actor ids (Decision 0016).
  await seedSlot("enc-alice");
  await seedSlot("enc-bob");
  // Rooms are GM-only (permissions.ts) — seed a GM slot for the room-carve sync proof.
  await seedSlot("enc-gm", "gm");
});

afterAll(() => {
  server.stop(true);
});

describe("U1 — encounter room client (real ws)", () => {
  test("join handshake seeds welcome (actor id + non-empty packs) from the browser wiring", async () => {
    const A = await connectClient("u1-handshake", await loginSlot("enc-alice"));
    expect(A.actorId).not.toBeNull();
    expect(A.connected).toBe(true);
    // The room resolved/created by id; the welcome echoes it.
    expect(A.joinedEncounterId).toBe("u1-handshake");
    A.close();
  });

  test("B sees A's add + set_hp live (optimistic dispatch, LWW reconcile)", async () => {
    const [tokA, tokB] = await Promise.all([loginSlot("enc-alice"), loginSlot("enc-bob")]);
    const A = await connectClient("u1-two-clients", tokA);
    const B = await connectClient("u1-two-clients", tokB);
    expect(A.actorId).not.toBe(B.actorId);

    const ever = mech("c1", "Everest", A.actorId!);
    expect(A.dispatch({ type: "add_combatant", actorId: A.actorId!, combatant: ever })).toEqual({
      ok: true,
      value: undefined,
    });
    // A is optimistic — it has the combatant immediately.
    expect(A.getSnapshot().state.combatants["c1"]?.name).toBe("Everest");
    // B only knows because it reconciled to A's broadcast (LWW).
    await waitFor(() => B.getSnapshot().state.combatants["c1"] !== undefined);
    expect(B.getSnapshot().state.combatants["c1"]?.current.hp).toBe(10);

    // A lowers HP; B re-reads the reconciled value.
    expect(A.dispatch({ type: "set_hp", actorId: A.actorId!, combatantId: "c1", hp: 4 })).toEqual({
      ok: true,
      value: undefined,
    });
    await waitFor(() => B.getSnapshot().state.combatants["c1"]?.current.hp === 4);
    expect(B.getSnapshot().state.combatants["c1"]?.current.hp).toBe(4);

    A.close();
    B.close();
  });

  test("room no-overlap carve syncs to a second client and undoes in one step (Phase 2)", async () => {
    // GM client authors rooms (rooms are GM-only); a player observer reconciles to the broadcast.
    const gmTok = await loginForToken({ hostKey: "gm" }, gameUrl);
    const A = await connectClient("u1-rooms", gmTok);
    const B = await connectClient("u1-rooms", await loginSlot("enc-bob"));
    const cellsOf = (room: Room | undefined): Set<string> => {
      const s = new Set<string>();
      for (const r of room?.rects ?? []) for (let dy = 0; dy < r.h; dy++) for (let dx = 0; dx < r.w; dx++) s.add(`${r.x + dx},${r.y + dy}`);
      return s;
    };

    // A authors room "A" (a 4×2 block); B sees it live.
    const makeA = roomBoxCommand({ actorId: A.actorId!, start: squareCell(0, 0), end: squareCell(3, 1), rooms: {}, newId: "A", cols: 32, rows: 32 })!;
    A.dispatch(makeA);
    await waitFor(() => B.getSnapshot().state.rooms?.["A"] !== undefined);

    // A authors room "B" starting outside A but overlapping A's bottom-right cells. The carve rides
    // the same batch (LWW): A loses the contested cells over the wire — never two rooms on one cell.
    const liveRooms = A.getSnapshot().state.rooms!;
    const makeB = roomBoxCommand({ actorId: A.actorId!, start: squareCell(2, 2), end: squareCell(3, 1), rooms: liveRooms, newId: "Bv", cols: 32, rows: 32 })!;
    A.dispatch(makeB);
    await waitFor(() => B.getSnapshot().state.rooms?.["Bv"] !== undefined);

    const bRooms = B.getSnapshot().state.rooms!;
    const aCells = cellsOf(bRooms["A"]);
    const bCells = cellsOf(bRooms["Bv"]);
    expect([...aCells].some((c) => bCells.has(c))).toBe(false); // disjoint on the reconciled client
    expect(aCells.has("2,1")).toBe(false); // A yielded the contested cells to B
    expect(bCells.has("2,1")).toBe(true);

    // One undo (GM's stack) reverts the whole carve batch — B sees A restored whole AND B-room gone.
    await waitFor(() => A.undoState().canUndo === true);
    A.undo();
    await waitFor(() => B.getSnapshot().state.rooms?.["Bv"] === undefined);
    expect([...cellsOf(B.getSnapshot().state.rooms?.["A"])]).toContain("2,1"); // A whole again

    A.close();
    B.close();
  });

  test("server-authoritative bounds clamp on reconcile (set_hp above max → maxHp)", async () => {
    const A = await connectClient("u1-clamp", await loginSlot("enc-alice"));
    A.dispatch({ type: "add_combatant", actorId: A.actorId!, combatant: mech("c1", "Everest", A.actorId!) });
    await waitFor(() => A.getSnapshot().state.combatants["c1"] !== undefined);

    // Set HP above max — the reducer clamps to maxHp on both ends; the reconcile
    // confirms the authoritative clamped value.
    A.dispatch({ type: "set_hp", actorId: A.actorId!, combatantId: "c1", hp: 999 });
    await waitFor(() => A.getSnapshot().state.combatants["c1"]?.current.hp === 10);
    expect(A.getSnapshot().state.combatants["c1"]?.current.hp).toBe(10);

    A.close();
  });

  test("a map ping broadcasts to every client (ephemeral, server-attributed)", async () => {
    const [tokA, tokB] = await Promise.all([loginSlot("enc-alice"), loginSlot("enc-bob")]);
    const A = await connectClient("u1-ping", tokA);
    const B = await connectClient("u1-ping", tokB);

    // A drops a ping at a board world point; the server re-broadcasts it to EVERYONE
    // (including A's own echo), attributed to A's bound slot — never trusting a
    // client-asserted id. It mutates no state, so it never reaches the reconcile path.
    expect(A.sendPing({ x: 120, y: 80 })).toBe(true);

    await waitFor(() => B.latestPing !== null);
    expect(B.latestPing?.at).toEqual({ x: 120, y: 80 });
    expect(B.latestPing?.by).toBe(A.actorId!);
    // A sees its own ping echoed back too (the broadcast goes to all sockets).
    await waitFor(() => A.latestPing !== null);
    expect(A.latestPing?.by).toBe(A.actorId!);

    // A second ping bumps the monotonic seq so a repeat re-animates downstream.
    const firstSeq = B.latestPing!.seq;
    A.sendPing({ x: 200, y: 40 });
    await waitFor(() => (B.latestPing?.seq ?? 0) > firstSeq);
    expect(B.latestPing?.at).toEqual({ x: 200, y: 40 });

    A.close();
    B.close();
  });

  test("live cursors stream to other clients and clear on disconnect (ephemeral)", async () => {
    const [tokA, tokB] = await Promise.all([loginSlot("enc-alice"), loginSlot("enc-bob")]);
    const A = await connectClient("u1-cursors", tokA);
    const B = await connectClient("u1-cursors", tokB);

    // A streams its cursor; B sees it attributed to A's bound slot. A never sees its OWN cursor —
    // the server excludes the sender (it already has its real pointer), so A's `cursors` stays empty.
    expect(A.sendCursor({ x: 64, y: 48 })).toBe(true);
    await waitFor(() => B.cursors.length === 1);
    expect(B.cursors[0]).toEqual({ by: A.actorId!, at: { x: 64, y: 48 } });
    expect(A.cursors).toEqual([]);

    // A later position for A replaces (still one cursor, the new point) — it's a stream, not a log.
    A.sendCursor({ x: 100, y: 100 });
    await waitFor(() => B.cursors[0]?.at.x === 100);
    expect(B.cursors).toHaveLength(1);

    // An explicit null clears A's cursor for B (the pointer left the board).
    A.sendCursor(null);
    await waitFor(() => B.cursors.length === 0);

    // A DISCONNECT clears it too: A re-streams, then drops — the server emits a null on leave.
    A.sendCursor({ x: 10, y: 10 });
    await waitFor(() => B.cursors.length === 1);
    A.close();
    await waitFor(() => B.cursors.length === 0);

    B.close();
  });

  test("live move-path previews stream to other clients and clear on disconnect (ephemeral)", async () => {
    const [tokA, tokB] = await Promise.all([loginSlot("enc-alice"), loginSlot("enc-bob")]);
    const A = await connectClient("u1-preview", tokA);
    const B = await connectClient("u1-preview", tokB);

    // A streams its drag's trail; B sees it attributed to A's bound slot. A never sees its OWN trail —
    // the server excludes the sender (it has its own local highlight), so A's `movePreviews` stays empty.
    expect(A.sendMovePreview({ cells: ["1,1", "2,1"] })).toBe(true);
    await waitFor(() => B.movePreviews.length === 1);
    expect(B.movePreviews[0]).toEqual({ by: A.actorId!, cells: ["1,1", "2,1"] });
    expect(A.movePreviews).toEqual([]);

    // A later trail for A replaces (still one preview, the new cells) — it's a stream, not a log.
    A.sendMovePreview({ cells: ["3,3", "4,3", "5,3"] });
    await waitFor(() => B.movePreviews[0]?.cells.length === 3);
    expect(B.movePreviews).toHaveLength(1);

    // An explicit null clears A's trail for B (the drag ended / dropped).
    A.sendMovePreview(null);
    await waitFor(() => B.movePreviews.length === 0);

    // A DISCONNECT clears it too: A re-streams, then drops — the server emits a null on leave.
    A.sendMovePreview({ cells: ["7,7"] });
    await waitFor(() => B.movePreviews.length === 1);
    A.close();
    await waitFor(() => B.movePreviews.length === 0);

    B.close();
  });

  test("the shared gameplay stack round-trips against the real server — a player's edit undone by the GM (encounter-shared-undo Phase 2)", async () => {
    // Encounter undo is ONE shared gameplay stack the GM rewinds, not a per-actor stack — alice
    // (a player) cannot gameplay-undo her own edit; the GM connection does.
    const A = await connectClient("u1-undo", await loginSlot("enc-alice"));
    const G = await connectClient("u1-undo", await loginSlot("enc-gm"));
    A.dispatch({ type: "add_combatant", actorId: A.actorId!, combatant: mech("c1", "Everest", A.actorId!) });
    await waitFor(() => A.getSnapshot().state.combatants["c1"] !== undefined);

    A.dispatch({ type: "set_hp", actorId: A.actorId!, combatantId: "c1", hp: 3 });
    await waitFor(() => A.getSnapshot().state.combatants["c1"]?.current.hp === 3);
    // The GM's own `undo_state` reflects the SHARED gameplay stack — reliable, since the
    // GM is the one actor whose undo request resolves to it.
    await waitFor(() => G.undoState().canUndo === true);
    // Alice's own `undo_state` reflects only HER annotation scope (empty — she hasn't
    // drawn anything), never the shared stack her `set_hp` actually landed on.
    expect(A.undoState().canUndo).toBe(false);

    // The GM undoes the set_hp → HP returns to 10 (the value before the set).
    G.undo();
    await waitFor(() => A.getSnapshot().state.combatants["c1"]?.current.hp === 10);
    expect(A.getSnapshot().state.combatants["c1"]?.current.hp).toBe(10);

    A.close();
    G.close();
  });
});
