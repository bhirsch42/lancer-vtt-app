/**
 * Real-time multiplayer acceptance, end to end over real websockets: **two clients in
 * one shared roster room; one edits a mech, the other watches it re-stat live;
 * per-actor undo verified across both.** No browser, and no shortcuts in the
 * round-trip:
 *
 *   - it starts the **real Bun backend server** (`backend/src/index.ts`'s default
 *     export) on an ephemeral port — the actual `/ws/roster` handler, the actual
 *     `RosterRoom`, the server-side `applyRoster` with a server-loaded `Compendium`
 *     injected as ctx (the compendium is loaded locally, never on the wire);
 *   - it connects **two real `WebSocket` clients**, each driven by the real
 *     `RemoteRosterController` the app itself wires in — optimistic local apply +
 *     LWW server reconcile;
 *   - it asserts the **wire carries only the raw command/delta and the raw state,
 *     never computed stats**: client B recomputes its mech's HP
 *     locally via `@lancer-vtt/rules` `compute` from the raw state it reconciled
 *     to. When A sets hull and equips a weapon, B's *computed* HP changes — B
 *     "re-stats live" from A's raw edit, exactly as a second screen would.
 *
 * Cross-client per-actor undo is then verified against the real
 * server stacks: A's undo reverses A's edit and leaves B's intact; and a stale
 * inverse (one another actor's intervening edit invalidated) is rejected as a
 * no-op, not rebased.
 *
 * The fixtures (Everest frame id, the Heavy machine gun into the Heavy mount, the
 * HP = 10 + grit + hull*2 arithmetic) match the CLI's roster tests, so the same
 * known-good build is what travels the wire here.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../game/restLogin";
import { WS_GAME_PATH, WS_ROSTER_PATH, decode, encode, type GameServerMessage } from "@lancer-vtt/shared";
import { compute } from "@lancer-vtt/rules";
import { mechScope, type RosterCommand } from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { RemoteRosterController, type RosterConnection } from "./remoteRosterController";
// The real server object ({ port, fetch, websocket }) — we re-serve it on an
// ephemeral port so the test owns the lifecycle and never collides with :3001.
// Isolate this file's default world folder before booting the real server (mandatory-world-dir).
import "../../../../backend/src/testWorldEnv";
import backend, { activeGameRoom } from "../../../../backend/src/index";

const EVEREST = "mf_standard_pattern_i_everest";
const HMG = "mw_heavy_machine_gun";

// One shared compendium for the *clients* to compute against. The server loads
// its own (inside RosterRoom) — they're the same core packs, which is exactly
// the determinism the pack-advertise handshake guarantees.
const compendium = loadCoreCompendium();

/**
 * Authenticate over `/ws/game` as a named player slot and capture its reclaim token
 * Identity is server-authoritative: a
 * roster socket must present a verified token, so each test client first logs in to a
 * distinct slot to obtain one. The slot is pre-seeded on the singleton game room
 * (`seedSlot`) before this runs; the slot-pick (no room password) mints + returns the
 * slot's token. The verified slot id IS the actor id the roster socket binds to.
 */
async function loginSlot(gameUrl: string, slotId: string): Promise<string> {
  // Two-step (rest-login-handshake): REST-login for the slot's token; the ws is token-only.
  return loginForToken({ slotId }, gameUrl);
}

/**
 * Define a **GM** slot on the game room so it can be logged into for a token. Seeded as GM
 * (not player) because the server now always boots a world folder (mandatory-world-dir), so
 * the ownership gate is live, and this test deliberately has two distinct actors
 * **cross-edit the same pilot** (B edits / deletes a pilot A created) to exercise per-actor
 * undo isolation + stale-inverse rejection — semantics orthogonal to ownership. Two GM
 * actors keep that cross-edit legitimate (GM ⇒ anything) while preserving the distinct
 * verified identities the undo stacks key on. The ownership *wall* itself is proven
 * separately in `backend/src/ownershipGate.integration.test.ts`.
 *
 * NOTE the slot ids here are **unique to this suite** (`roster-a` / `roster-b`), not the
 * `alice`/`bob` other frontend suites seed as players: the real `activeGameRoom` is a single
 * module singleton shared across every real-ws test file in the process, so reusing those
 * ids (with a different role) would clash with a sibling suite's role expectation.
 */
async function seedSlot(slotId: string): Promise<void> {
  if (activeGameRoom.state.slots[slotId] !== undefined) return;
  await activeGameRoom.applyGameCommand(
    { type: "define_slot", actorId: slotId, slotId, name: slotId, role: "gm" },
    slotId,
  );
}

/**
 * A `RemoteRosterController` driven by a real `WebSocket` to the live server.
 * Resolves once the `roster_welcome` handshake has seeded it (so `actorId` is
 * the verified slot id and the controller is `connected`). The token is the
 * `/ws/game` reclaim token the controller presents in `roster_hello`.
 */
async function connectClient(url: string, token: string): Promise<RemoteRosterController> {
  const ws = new WebSocket(url);
  const conn: RosterConnection = {
    send: (data) => ws.send(data),
    close: () => ws.close(),
    token,
  };
  const controller = new RemoteRosterController(compendium, conn);
  ws.addEventListener("message", (ev) => controller.onMessage(String(ev.data)));
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => {
      // The roster room is hello-gated: send `roster_hello { token }`.
      controller.sendJoin();
      resolve();
    });
    ws.addEventListener("error", () => reject(new Error("ws error")));
  });
  // Wait for the welcome handshake to seed the controller.
  await waitFor(() => controller.connected);
  return controller;
}

/** Poll a predicate until true (or time out) — the ws is async, so we settle on it. */
async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** HP a client computes for a pilot's single mech, or undefined if not built yet. */
function mechHp(c: RemoteRosterController, pilotId: string): number | undefined {
  return c.computePilot(pilotId)?.mechs[0]?.stats.hp;
}

let server: ReturnType<typeof Bun.serve>;
let url: string;
let gameUrl: string;

beforeAll(async () => {
  // Re-serve the real backend on an ephemeral port (port 0). Same `fetch` + ws
  // handlers as production — the actual /ws/roster room is what we drive. We pass
  // the backend's own `fetch`/`websocket` through and only override the port, so
  // there is no second copy of the routing logic here.
  const b = backend as { fetch: (req: Request, server: unknown) => Response | Promise<Response>; websocket: unknown };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  url = `ws://localhost:${server.port}${WS_ROSTER_PATH}`;
  gameUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;
  // Identity is server-authoritative: seed two distinct GM slots on the
  // singleton game room so each test client can log in for its own verified token + slot id
  // (the headline proof needs two DISTINCT actor ids, both able to edit the shared roster —
  // see `seedSlot`). Suite-unique ids so they don't clash with sibling suites' player slots.
  await seedSlot("roster-a");
  await seedSlot("roster-b");
});

afterAll(() => {
  server.stop(true);
});

describe("C3 — two clients, one shared roster room (real ws)", () => {
  test("B watches A's mech re-stat live; per-actor undo is cross-client", async () => {
    const [tokA, tokB] = await Promise.all([loginSlot(gameUrl, "roster-a"), loginSlot(gameUrl, "roster-b")]);
    const A = await connectClient(url, tokA);
    const B = await connectClient(url, tokB);

    // Distinct verified slot ids — each socket bound to its own logged-in slot.
    expect(A.actorId).not.toBeNull();
    expect(B.actorId).not.toBeNull();
    expect(A.actorId).not.toBe(B.actorId);

    // ── A builds a pilot + mech and picks the Everest frame ───────────────────
    const pilotId = "p1";
    const mechId = "m1";
    const loadoutId = "l1";
    const build: RosterCommand[] = [
      { type: "create_pilot", actorId: A.actorId!, pilotId, callsign: "Reaper", name: "Jane", owner: A.actorId },
      { type: "set_level", actorId: A.actorId!, pilotId, level: 2 },
      { type: "create_mech", actorId: A.actorId!, pilotId, mechId, loadoutId, name: "Steve" },
      { type: "select_frame", actorId: A.actorId!, pilotId, mechId, frameId: EVEREST },
    ];
    for (const cmd of build) expect(A.dispatch(cmd)).toEqual({ ok: true, value: undefined });

    // B reconciles to A's build over the wire (LWW snap), and sees the pilot.
    await waitFor(() => B.getSnapshot().state.pilots[pilotId] !== undefined);
    // Everest base hp 10 + grit 1 (level 2) + hull*2 (0) = 11, computed by B
    // LOCALLY from the raw state — no computed stats crossed the wire.
    expect(mechHp(B, pilotId)).toBe(11);

    // ── A sets hull 2 → B re-stats live (HP += hull*2 = +4 → 15) ───────────────
    expect(
      A.dispatch({ type: "set_mech_skill", actorId: A.actorId!, pilotId, skill: "hull", value: 2 }),
    ).toEqual({ ok: true, value: undefined });
    // A is optimistic — its own HP jumps immediately.
    expect(mechHp(A, pilotId)).toBe(15);
    // B has no local edit; it only knows the new HP because it reconciled to A's
    // raw delta and recomputed. This is "the other watches it re-stat live".
    await waitFor(() => mechHp(B, pilotId) === 15);
    expect(mechHp(B, pilotId)).toBe(15);

    // ── A equips a Heavy weapon into the Everest's Heavy mount (idx 2) ─────────
    expect(
      A.dispatch({
        type: "equip_weapon",
        actorId: A.actorId!,
        pilotId,
        mechId,
        loadoutId,
        mountIdx: 2,
        slotIdx: 0,
        weaponId: HMG,
      }),
    ).toEqual({ ok: true, value: undefined });
    await waitFor(() =>
      B.getSnapshot().state.pilots[pilotId]!.mechs[0]!.loadouts[0]!.mounts[2]!.slots[0]!.weaponId === HMG,
    );
    // HMG carries no stat bonus, so HP holds at 15 — B sees the equipped weapon
    // in its reconciled raw loadout regardless.
    expect(mechHp(B, pilotId)).toBe(15);

    // ── Cross-client per-actor undo: B makes its OWN edit, then A undoes A's ────
    // B raises sys to 1 (a B-owned edit on the same pilot). This is the
    // "intervening edit" — it changes the state out from under A's stacks.
    expect(
      B.dispatch({ type: "set_mech_skill", actorId: B.actorId!, pilotId, skill: "sys", value: 1 }),
    ).toEqual({ ok: true, value: undefined });
    await waitFor(
      () => A.getSnapshot().state.pilots[pilotId]!.mechSkills.sys === 1,
    );

    // A undoes ITS last command (the equip_weapon — the most recent A edit; B's
    // sys edit sits on B's stack, not A's). Per-actor undo: A's undo reverses A's
    // equip and leaves B's sys edit intact. The equip is a mech build edit, so A names
    // the mech scope (roster-scoped-undo) — its UNDO walks back only this mech.
    expect(A.undo(mechScope(mechId))).toBe(true);
    await waitFor(
      () =>
        A.getSnapshot().state.pilots[pilotId]!.mechs[0]!.loadouts[0]!.mounts[2]!.slots[0]!
          .weaponId === null,
    );
    const afterUndo = A.getSnapshot().state.pilots[pilotId]!.mechs[0]!;
    // A's equip was undone…
    expect(afterUndo.loadouts[0]!.mounts[2]!.slots[0]!.weaponId).toBeNull();
    // …but B's intervening sys edit survives (per-actor isolation).
    expect(A.getSnapshot().state.pilots[pilotId]!.mechSkills.sys).toBe(1);
    // …and B sees the same reconciled truth.
    await waitFor(
      () =>
        B.getSnapshot().state.pilots[pilotId]!.mechs[0]!.loadouts[0]!.mounts[2]!.slots[0]!
          .weaponId === null,
    );
    expect(B.getSnapshot().state.pilots[pilotId]!.mechSkills.sys).toBe(1);

    A.close();
    B.close();
  });

  test("a stale inverse is rejected as a no-op, not rebased", async () => {
    const [tokA, tokB] = await Promise.all([loginSlot(gameUrl, "roster-a"), loginSlot(gameUrl, "roster-b")]);
    const A = await connectClient(url, tokA);
    const B = await connectClient(url, tokB);

    // A creates a fresh pilot and sets hull 1. A's most-recent inverse is "set
    // hull back to 0", which targets this pilot.
    const pilotId = "stale-p";
    expect(
      A.dispatch({ type: "create_pilot", actorId: A.actorId!, pilotId, callsign: "Edge", name: "Case", owner: A.actorId }),
    ).toEqual({ ok: true, value: undefined });
    expect(
      A.dispatch({ type: "set_mech_skill", actorId: A.actorId!, pilotId, skill: "hull", value: 1 }),
    ).toEqual({ ok: true, value: undefined });
    // B reconciles to the created pilot so its delete lands on the same state.
    await waitFor(() => B.getSnapshot().state.pilots[pilotId] !== undefined);

    // B deletes the whole pilot — an intervening edit that invalidates A's
    // set_mech_skill inverse (its target pilot no longer exists).
    expect(
      B.dispatch({ type: "delete_pilot", actorId: B.actorId!, pilotId }),
    ).toEqual({ ok: true, value: undefined });
    await waitFor(() => A.getSnapshot().state.pilots[pilotId] === undefined);

    // A undoes — its inverse (set hull back to 0) no longer applies cleanly
    // because the pilot is gone. The server's RosterHistory rejects it as a
    // no-op (CommandError → []), broadcasts nothing: the pilot stays deleted,
    // NOT rebased/resurrected.
    A.undo();
    // Give the round-trip a beat; assert the state did NOT change (pilot stays gone).
    await new Promise((r) => setTimeout(r, 50));
    expect(A.getSnapshot().state.pilots[pilotId]).toBeUndefined();
    expect(B.getSnapshot().state.pilots[pilotId]).toBeUndefined();

    A.close();
    B.close();
  });
});
