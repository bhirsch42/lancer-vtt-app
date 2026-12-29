/**
 * `set_environment` flow test — the headless, real-ws proof that the COMBAT.app TERRAIN
 * window's Environment control actually round-trips through the real backend: it drives the SAME
 * `set_environment` command the {@link
 * "../lib/encounter/CombatWindows".EnvironmentSection} control dispatches, over the real
 * `/ws/encounter` handler (`EncounterRoom`/`EncounterRegistry` + server-side `applyEncounter`),
 * exactly as `encounter.flow.test.ts` proves its own commands. Two assertions matter: (1) the
 * GM's set/clear reconciles to a SECOND client in the same room (not just local optimism), and
 * (2) undo round-trips a real value change, not just a set-then-clear pair — the affordance has
 * to be reachable as well as functional, so the whole path is exercised rather than the reducer
 * in isolation.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";
import { WS_ENCOUNTER_PATH, WS_GAME_PATH, encode, decode, type GameServerMessage } from "@lancer-vtt/shared";
import {
  openEncounterConnection,
  type EncounterConnStatus,
} from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
// Isolate this file's default world folder before booting the real server.
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";

async function connectClient(encounterId: string, token: string): Promise<RemoteEncounterController> {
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

describe("set_environment flow (COMBAT.app TERRAIN window's Environment section, real ws)", () => {
  test("a GM's set reconciles to a second client, and undo restores the prior value", async () => {
    const A = await connectClient("p6-env", gmToken);
    const B = await connectClient("p6-env", playerToken);
    const actor = A.actorId!;

    // Fresh encounter starts with no environment.
    expect(A.getSnapshot().state.environment).toBeUndefined();

    // 1. The GM sets it (the control's "Zero-G" chip). B reconciles live, not local optimism.
    expect(A.dispatch({ type: "set_environment", actorId: actor, environment: "zero_g" })).toEqual({ ok: true, value: undefined });
    await waitFor(() => B.getSnapshot().state.environment === "zero_g");

    // 2. The GM changes it (the control's "Underwater" chip).
    A.dispatch({ type: "set_environment", actorId: actor, environment: "underwater" });
    await waitFor(() => B.getSnapshot().state.environment === "underwater");

    // 3. Undo restores the PRIOR value (zero_g), not a bare clear — proving the inverse carries
    // the actual prior state, the same round-trip the reducer unit test proves in isolation.
    expect(A.undo()).toBe(true);
    await waitFor(() => B.getSnapshot().state.environment === "zero_g");

    // 4. The GM clears it (the control's "None" chip).
    A.dispatch({ type: "set_environment", actorId: actor, environment: null });
    await waitFor(() => B.getSnapshot().state.environment === undefined);

    A.close();
    B.close();
  });
});
