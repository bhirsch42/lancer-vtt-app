/**
 * Scoped `roster undo`/`redo` under real network latency. A hermetic fake `/ws/roster`
 * answers the undo {@link ANSWER_DELAY_MS} after it arrives, which is what a remote,
 * persisted server does (round trip plus a durable write before the broadcast). The
 * settle window (`LVTT_WS_SETTLE_MS=15` from the test preload) is far shorter, so a
 * driver that starts its quiet timer at send, or settles on the join burst's unscoped
 * `undo_state`, reports a real undo as "nothing to undo". Sibling of
 * `encounterSettle.test.ts`.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  GAME_LOGIN_PATH,
  PROTOCOL_VERSION,
  decode,
  encode,
  type RosterClientMessage,
} from "@lancer-vtt/shared";
import type { Compendium } from "@lancer-vtt/compendium";
import { WsRosterDriver } from "./roster-driver";

const ANSWER_DELAY_MS = 250;
const SCOPE = "mech:M";
const STATE = { pilots: {} };

/** How the fake answers the next undo: it reverted something, or there was nothing to undo. */
let mode: "reverted" | "nothing" = "reverted";

let server: ReturnType<typeof Bun.serve>;
let url: string;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      if (new URL(req.url).pathname === GAME_LOGIN_PATH) {
        return Response.json({ token: "tok", slotId: "gm-slot", role: "gm" });
      }
      if (srv.upgrade(req, { data: {} })) return undefined;
      return new Response("expected a websocket upgrade", { status: 400 });
    },
    websocket: {
      message(ws, raw) {
        const msg = decode<RosterClientMessage>(String(raw));
        const undoState = (scope: string, canUndo: boolean) =>
          encode({ type: "undo_state", scope, canUndo, canRedo: !canUndo, undoLabel: null, redoLabel: null });
        if (msg.type === "roster_hello") {
          // The real join burst: the welcome, then the unscoped undo state.
          ws.send(
            encode({ type: "roster_welcome", protocol: PROTOCOL_VERSION, you: { id: "gm-slot", name: "GM" }, state: STATE, packs: [] }),
          );
          ws.send(undoState("", false));
        } else if (msg.type === "roster_undo") {
          setTimeout(() => {
            if (mode === "reverted") {
              ws.send(encode({ type: "roster_change", state: STATE, events: [{ type: "mech_renamed" }], watermark: 0 }));
            }
            ws.send(undoState(msg.scope ?? "", false));
          }, ANSWER_DELAY_MS);
        }
      },
    },
  });
  url = `ws://localhost:${server.port}`;
});

afterAll(() => server.stop(true));

async function connect(): Promise<WsRosterDriver> {
  return WsRosterDriver.connect({ serverUrl: url, credential: { hostKey: "k" }, compendium: {} as Compendium });
}

test("a real scoped undo answered slowly is reported as applied, not as nothing to undo", async () => {
  mode = "reverted";
  const driver = await connect();
  // Only the verdict is pinned here: the scoped undo_state sent right after the
  // roster_change does not reliably reach an in-process client before the socket settles.
  expect(await driver.undo(SCOPE)).toEqual({ noop: false });
});

test("a slow scoped no-op answer (undo_state only) is still reported as nothing to undo", async () => {
  mode = "nothing";
  const driver = await connect();
  expect(await driver.undo(SCOPE)).toEqual({ noop: true });
  expect(driver.undoState()).toMatchObject({ scope: SCOPE });
});

test("the join burst's unscoped undo_state does not answer an unscoped undo", async () => {
  mode = "reverted";
  const driver = await connect();
  expect(await driver.undo("")).toEqual({ noop: false });
});
