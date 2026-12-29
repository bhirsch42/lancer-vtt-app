/**
 * C3-UI — the join-wiring round-trip, end to end over a real websocket.
 *
 * The headline multiplayer round-trip is already proven by
 * `remoteRoster.integration.test.ts` (two `RemoteRosterController`s). This test
 * pins the **other half**: that the webapp's Shared-mode *join wiring* — the
 * exact `WebSocket`-wrapping connection factory the `useRemoteRoster` hook runs
 * in the browser (`openRosterConnection`) — connects to the real `/ws/roster`
 * room, gets a server-assigned actor id, and that a dispatch through that seam
 * round-trips and re-stats.
 *
 * No browser/jsdom is available here, so a full hook render isn't feasible (the
 * frontend test suite is headless throughout). The strongest feasible proof is
 * to drive `openRosterConnection` — which is what the hook calls, not a
 * reimplementation — against the actual backend re-served on an ephemeral port.
 * What this verifies: the connection opens, the welcome handshake seeds the
 * controller (`connected` + a non-null `actorId`), and a `create_pilot` +
 * `set_mech_skill` dispatched through the returned controller round-trips to the
 * server and back, with stats recomputed locally from the reconciled raw state
 * (HP = frame.hp + grit + hull*2 — no computed stats on the wire).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../game/restLogin";
import { WS_GAME_PATH, WS_ROSTER_PATH, decode, encode, type GameServerMessage } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  openRosterConnection,
  type RosterConnStatus,
} from "./useRemoteRoster";
import type { RemoteRosterController } from "./remoteRosterController";
// Isolate this file's default world folder before booting the real server (mandatory-world-dir).
import "../../../../backend/src/testWorldEnv";
import backend, { activeGameRoom } from "../../../../backend/src/index";

const EVEREST = "mf_standard_pattern_i_everest";
const compendium = loadCoreCompendium();

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/**
 * Authenticate over `/ws/game` as a named player slot, capturing its reclaim token — the
 * roster room is hello-gated, so the join wiring must present a verified token. The slot is pre-seeded on the singleton game
 * room; the slot-pick mints + returns its token (the verified slot id IS the actor id).
 */
async function loginSlot(slotId: string): Promise<string> {
  // Two-step: REST-login for the slot's token; the ws is token-only.
  return loginForToken({ slotId }, gameUrl);
}

/** Define a player slot on the singleton game room so it can be logged into for a token. */
async function seedSlot(slotId: string): Promise<void> {
  if (activeGameRoom.state.slots[slotId] !== undefined) return;
  await activeGameRoom.applyGameCommand(
    { type: "define_slot", actorId: slotId, slotId, name: slotId, role: "player" },
    slotId,
  );
}

/** Open via the hook's own factory (presenting a verified token) and settle on the welcome. */
async function join(url: string, token: string): Promise<{
  controller: RemoteRosterController;
  close: () => void;
  statuses: RosterConnStatus[];
}> {
  const statuses: RosterConnStatus[] = [];
  const { controller, close } = openRosterConnection(compendium, { url, token }, (s) =>
    statuses.push(s),
  );
  await waitFor(() => controller.connected);
  return { controller, close, statuses };
}

let server: ReturnType<typeof Bun.serve>;
let url: string;
let gameUrl: string;

beforeAll(async () => {
  const b = backend as {
    fetch: (req: Request, server: unknown) => Response | Promise<Response>;
    websocket: unknown;
  };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<
    typeof Bun.serve
  >[0]);
  url = `ws://localhost:${server.port}${WS_ROSTER_PATH}`;
  gameUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;
  // Seed distinct player slots so each join binds to its own verified slot id
  // (the two-join test asserts distinct actor ids).
  await seedSlot("ui-alice");
  await seedSlot("ui-bob");
});

afterAll(() => {
  server.stop(true);
});

describe("C3-UI — the browser join wiring (openRosterConnection) over real ws", () => {
  test("connects, gets an actor id, and a dispatch round-trips + re-stats", async () => {
    const token = await loginSlot("ui-alice");
    const { controller, close } = await join(url, token);

    // The welcome handshake seeded the controller: connected + a server actor id.
    expect(controller.connected).toBe(true);
    expect(controller.actorId).not.toBeNull();

    // Build a pilot + mech through the join seam (the same controller the UI
    // dispatches into). Use the actor's own id, distinct ids so the module-level
    // room singleton doesn't collide across tests.
    const pilotId = `ui-${controller.actorId}`;
    const mechId = `${pilotId}-m`;
    const loadoutId = `${pilotId}-l`;
    expect(
      controller.dispatch({
        type: "create_pilot",
        actorId: controller.actorId!,
        pilotId,
        callsign: "UIReaper",
        name: "Join",
        owner: controller.actorId,
      }),
    ).toEqual({ ok: true, value: undefined });
    controller.dispatch({ type: "set_level", actorId: controller.actorId!, pilotId, level: 2 });
    controller.dispatch({
      type: "create_mech",
      actorId: controller.actorId!,
      pilotId,
      mechId,
      loadoutId,
      name: "Steve",
    });
    controller.dispatch({
      type: "select_frame",
      actorId: controller.actorId!,
      pilotId,
      mechId,
      frameId: EVEREST,
    });

    // Round-trips to the server and back — the controller reconciles to the
    // authoritative raw state and recomputes stats locally.
    await waitFor(
      () => controller.getSnapshot().state.pilots[pilotId]?.mechs[0]?.frameId === EVEREST,
    );
    // Everest hp 10 + grit 1 (level 2) + hull*2 (0) = 11.
    expect(controller.computePilot(pilotId)?.mechs[0]?.stats.hp).toBe(11);

    // Set hull 2 → HP re-stats to 15 once the server reconciles the raw delta.
    controller.dispatch({
      type: "set_mech_skill",
      actorId: controller.actorId!,
      pilotId,
      skill: "hull",
      value: 2,
    });
    await waitFor(() => controller.computePilot(pilotId)?.mechs[0]?.stats.hp === 15);
    expect(controller.computePilot(pilotId)?.mechs[0]?.stats.hp).toBe(15);

    close();
  });

  test("a second join gets a distinct actor id and sees the first client's pilots", async () => {
    const [tokA, tokB] = await Promise.all([loginSlot("ui-alice"), loginSlot("ui-bob")]);
    const a = await join(url, tokA);
    const b = await join(url, tokB);

    expect(a.controller.actorId).not.toBe(b.controller.actorId);

    // A creates a pilot; B (already joined to the same single room) reconciles to it.
    const pilotId = `shared-${a.controller.actorId}`;
    a.controller.dispatch({
      type: "create_pilot",
      actorId: a.controller.actorId!,
      pilotId,
      callsign: "Shared",
      name: "",
      owner: a.controller.actorId,
    });
    await waitFor(() => b.controller.getSnapshot().state.pilots[pilotId] !== undefined);
    expect(b.controller.getSnapshot().state.pilots[pilotId]).toBeDefined();

    a.close();
    b.close();
  });
});
