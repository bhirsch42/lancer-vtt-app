/**
 * Ram targeting-flow test — the headless correctness evidence
 * for COMBAT.app's mech MELEE Quick action (Ram): arm Ram, pick a Size/adjacency-legal target + the
 * optional push, FIRE, and resolve over the **real backend** (`/ws/encounter` + `EncounterRoom` + the
 * server-side attack spine with the `act_ram` overlay). It drives the SAME operations the `RamChooser`
 * performs — `buildAttackIntent(attacker, {kind:"unit",id}, { weapon:"act_ram", choices:{ram_push} })`
 * → `sendIntent` (the host's `fireRam`) — since the in-panel pick has no CDP driver here. The browser
 * VISUAL pass is the e2e (`frontend/e2e/ram-hud.e2e.ts`); this proves the route wiring + the two gates.
 *
 * The headline flows:
 *   1. Two clients join; A adds an attacker + an adjacent same-Size target, places them in range.
 *   2. The chooser packs a `request_attack { weapon:"act_ram", choices:{ram_push} }` and sends it.
 *   3. BOTH clients see ONE resolution that lands **Prone** on the target (no weapon-damage step);
 *      with the push opted in, a 1-space `forced_move` directly away from the attacker.
 *   4. The two server gates are honest walls: an **oversize** target (Size > attacker) is rejected
 *      (`illegal`), a **non-adjacent** target is rejected (`range`), and neither applies Prone — and
 *      the COMBAT.app affordance (`ramTargetReason`) reports the SAME "why not" the chooser disables on.
 *
 * Dice are the server's real source; targets carry `evasion: 0` so every Ram lands (the deterministic
 * leg). Each test uses a distinct `encounterId` (the registry is a module-level singleton). The exact
 * Ram resolution math (Prone-no-save, push geometry, vs-Evasion) is pinned in
 * `packages/rules/src/encounter/resolve.ram.test.ts`; here the assertions are structural over real ws.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";

import { WS_ENCOUNTER_PATH, WS_GAME_PATH, encode, decode, type GameServerMessage } from "@lancer-vtt/shared";
import type { Combatant } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import { openEncounterConnection, type EncounterConnStatus } from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
import { buildAttackIntent } from "../lib/encounter/attackIntent";
import { ramTargetReason } from "../lib/encounter/combatInspector";
// Isolate this file's default world folder before booting the real server.
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";
import { latchRejection } from "./flowRejection";

/** A mech with NO frozen weapon — Ram is the synthetic `act_ram`, resolved server-side regardless of loadout. */
function mech({ id, name, size = 1, evasion = 8 }: { id: string; name: string; size?: number; evasion?: number }): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion,
      edef: 8,
      speed: 4,
      size,
      attackBonus: 6,
      saveTarget: 13,
      weapons: [],
      allegiance: "pc",
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** Build the `request_attack` the RamChooser's `fireRam` sends (the exact host path). */
function ramIntent(attacker: string, targetId: string, push: boolean) {
  return buildAttackIntent(attacker, { kind: "unit", id: targetId }, { weapon: "act_ram", choices: { ram_push: push ? "push" : "no_push" } });
}

async function connectClient(encounterId: string, token: string = gmToken): Promise<RemoteEncounterController> {
  const statuses: EncounterConnStatus[] = [];
  const { controller } = openEncounterConnection(encounterId, { url, token }, (s) => statuses.push(s));
  await waitFor(() => controller.connected);
  return controller;
}

async function gameLogin(gameUrl: string, hello: { hostKey?: string; slotId?: string }): Promise<string> {
  return loginForToken(hello, gameUrl);
}

async function defineSlot(gameUrl: string, slotId: string): Promise<void> {
  const token = await loginForToken({ hostKey: "gm" }, gameUrl);
  const ws = new WebSocket(gameUrl);
  let defined = false;
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => ws.send(encode({ type: "game_hello", token })));
    ws.addEventListener("message", (ev) => {
      const msg = decode<GameServerMessage>(String(ev.data));
      if (msg.type === "game_welcome") {
        ws.send(encode({ type: "game_command", actorId: msg.slotId, command: { type: "define_slot", actorId: msg.slotId, slotId, name: slotId, role: "player" } }));
      } else if (msg.type === "game_change") {
        const slots = (msg.state as { slots?: Record<string, unknown> }).slots ?? {};
        if (slots[slotId] !== undefined) { defined = true; resolve(); }
      } else if (msg.type === "game_reject") {
        reject(new Error(`game_reject: ${msg.reason}`));
      }
    });
    ws.addEventListener("error", () => reject(new Error("game ws error")));
  });
  ws.close();
  if (!defined) throw new Error(`slot ${slotId} not defined`);
}

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/**
 * Every combatant in `ids` is **placed** in `ctrl`'s OWN authoritative snapshot. Load-bearing against
 * flakes: `RemoteEncounterController` snaps to the server's LWW broadcasts, so a client can momentarily
 * reflect an *intermediate* broadcast (combatants added but not yet moved) even after the OTHER client has
 * caught up. Always gate a synchronous read of a client's state on THAT client reaching the needed state —
 * never on a sibling client's propagation.
 */
function placed(ctrl: RemoteEncounterController, ids: string[]): boolean {
  const s = ctrl.getSnapshot().state;
  return ids.every((id) => !!s.combatants[id]?.pos);
}

/** `ctrl`'s own snapshot shows `combatantId` carrying the `Prone` status (the reconciled resolution state). */
function isProne(ctrl: RemoteEncounterController, combatantId: string): boolean {
  return !!ctrl.getSnapshot().state.combatants[combatantId]?.statuses.some((s) => s.name === "Prone");
}

let server: ReturnType<typeof Bun.serve>;
let url: string;
let gmToken: string;
let playerToken: string;

beforeAll(async () => {
  const b = backend as {
    fetch: (req: Request, server: unknown) => Response | Promise<Response>;
    websocket: unknown;
  };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  url = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
  const gameUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;
  gmToken = await gameLogin(gameUrl, { hostKey: "gm" });
  await defineSlot(gameUrl, "p1");
  playerToken = await gameLogin(gameUrl, { slotId: "p1" });
});

afterAll(() => {
  server.stop(true);
});

describe("COMBAT.app Ram — arm a melee target, resolve Prone (+ optional push), gate Size & adjacency (real ws)", () => {
  test("a Ram (no push) lands Prone on the adjacent target — both clients see it, no weapon damage", async () => {
    const A = await connectClient("ram-flow-prone");
    const B = await connectClient("ram-flow-prone", playerToken);
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "A", name: "Striker" }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "B", name: "Target", evasion: 0 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "A", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "B", to: squareCell(1, 0) }); // adjacent (Chebyshev 1)
    // Gate on A's OWN snapshot (we read it synchronously next) AND B's (the "both clients see it" claim).
    await waitFor(() => placed(A, ["A", "B"]) && placed(B, ["A", "B"]));

    // The affordance mirror: B is a legal Ram target (adjacent + same Size).
    const sA = A.getSnapshot().state;
    expect(ramTargetReason(sA, sA.combatants["A"]!, sA.combatants["B"]!)).toBeNull();

    A.sendIntent(ramIntent("A", "B", false));

    await waitFor(() => A.latestResolution !== null && B.latestResolution !== null);
    const res = A.latestResolution!;
    // The Prone apply is present; NO `damage` step (Ram is positional/status, not weapon damage).
    expect(res.steps.some((s) => s.op === "status_add")).toBe(true);
    expect(res.steps.some((s) => s.op === "damage")).toBe(false);
    expect(res.steps.some((s) => s.op === "forced_move")).toBe(false); // no push opted in
    // The to-hit was vs Evasion (a melee attack) and it LANDED. The dice are the server's real source,
    // so with evasion 0 the roll never misses (total = d20 + bonus 6 ≥ 0 always) but it is `hit` OR `crit`
    // (crit = total ≥ 20, ~a third of d20s) — both land Prone and emit no weapon damage, so accept either.
    // Asserting exactly `"hit"` races the d20 (~1/3 crit); the landing is what matters.
    const toHit = res.steps.find((s) => s.op === "to_hit");
    expect(toHit?.op).toBe("to_hit");
    if (toHit?.op === "to_hit") {
      expect(toHit.vs).toBe("evasion");
      expect(["hit", "crit"]).toContain(toHit.result);
    }
    // Both clients reconcile to Prone on the target — await it on EACH client before asserting (the
    // resolution arriving on a socket and the state snap applying are not the same tick; gate the read).
    await waitFor(() => isProne(A, "B") && isProne(B, "B"));
    expect(isProne(A, "B")).toBe(true);

    A.close();
    B.close();
  });

  test("a Ram with the push opted in adds a 1-space forced_move directly away from the attacker", async () => {
    const A = await connectClient("ram-flow-push");
    const actor = A.actorId!;
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "A", name: "Striker" }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "B", name: "Target", evasion: 0 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "A", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "B", to: squareCell(1, 0) });
    await waitFor(() => placed(A, ["A", "B"]));

    A.sendIntent(ramIntent("A", "B", true));

    await waitFor(() => A.latestResolution !== null);
    const res = A.latestResolution!;
    const move = res.steps.find((s) => s.op === "forced_move");
    expect(move).toBeDefined();
    expect(move).toMatchObject({ op: "forced_move", target: "B", distance: 1 });
    // B was one cell east of A → the 1-space push lands it one further cell east (away from A).
    await waitFor(() => {
      const pos = A.getSnapshot().state.combatants["B"]!.pos as { x: number; y: number } | null;
      return !!pos && pos.x === 2 && pos.y === 0;
    });

    A.close();
  });

  test("the Size gate is an honest wall: an OVERSIZE target is rejected (illegal), no Prone applied", async () => {
    const A = await connectClient("ram-flow-size");
    // A 2nd client gates on REAL server broadcasts (not A's optimistic apply). It does NOT stop a
    // trailing `encounter_change` clearing `A.rejection` (a broadcast carries live state, so B can see
    // the whole setup before the later broadcasts go out); `latchRejection` below covers that.
    const B = await connectClient("ram-flow-size", playerToken);
    const actor = A.actorId!;
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "A", name: "Striker", size: 1 }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "B", name: "Goliath", size: 2, evasion: 0 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "A", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "B", to: squareCell(1, 0) }); // adjacent but larger
    // Gate on A (whose state we read synchronously next) AND B (the real-broadcast gate, see below).
    await waitFor(() => placed(A, ["A", "B"]) && placed(B, ["A", "B"]));

    // The affordance mirror reports the Size reason BEFORE firing (the chooser disables this option).
    const s = A.getSnapshot().state;
    expect(ramTargetReason(s, s.combatants["A"]!, s.combatants["B"]!)).toBe("too_large");

    const rejected = latchRejection(A);
    A.sendIntent(ramIntent("A", "B", false));

    await waitFor(() => rejected() !== null);
    expect(rejected()!.category).toBe("illegal");
    // No Prone slipped through — the wall held.
    expect(A.getSnapshot().state.combatants["B"]!.statuses.some((st) => st.name === "Prone")).toBe(false);

    A.close();
    B.close();
  });

  test("the adjacency gate is an honest wall: a NON-ADJACENT target is rejected (range), no Prone applied", async () => {
    const A = await connectClient("ram-flow-range");
    const B = await connectClient("ram-flow-range", playerToken); // real-broadcast gate (see the Size test)
    const actor = A.actorId!;
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "A", name: "Striker" }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "B", name: "Target", evasion: 0 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "A", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "B", to: squareCell(3, 0) }); // 3 cells away > threat 1
    // Gate on A (read synchronously next) AND B (the real-broadcast gate); B's only move is to (3,0), so
    // `placed` (pos exists) == at (3,0) for both.
    await waitFor(() => placed(A, ["A", "B"]) && placed(B, ["A", "B"]));

    // The affordance mirror reports the adjacency reason BEFORE firing.
    const s = A.getSnapshot().state;
    expect(ramTargetReason(s, s.combatants["A"]!, s.combatants["B"]!)).toBe("not_adjacent");

    const rejected = latchRejection(A);
    A.sendIntent(ramIntent("A", "B", false));

    await waitFor(() => rejected() !== null);
    expect(rejected()!.category).toBe("range");
    expect(A.getSnapshot().state.combatants["B"]!.statuses.some((st) => st.name === "Prone")).toBe(false);

    A.close();
    B.close();
  });
});
