/**
 * REMOVE-SLOT KICKS THE LIVE SOCKET (`session-setup-join-failures` Phase 2.5). Ported from
 * `cli/scripts/remove-slot-kick.sh`.
 *
 * `lvtt game remove-slot` must not just mutate durable state: the room must kick any live socket
 * still bound to the removed slot (`GameRoom.evictOrphanedConnections()`). A second client logs
 * in as bob over REST and holds `/ws/game` open; the positive witness is on bob's own socket: it
 * receives `game_kicked { reason: "removed" }` and its transport closes. The CLI's exit 0 is not
 * evidence of either.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;
beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});
afterEach(async () => {
  await world.down();
});

async function waitUntil(pred: () => boolean, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) return false;
    await Bun.sleep(20);
  }
  return true;
}

async function slotIds(): Promise<string[]> {
  const slots = expectOk(await gm("game", "ls", "--json")).json!.slots as { id: string }[];
  return slots.map((s) => s.id);
}

test("remove-slot sends game_kicked{reason:removed} to bob's live socket and closes it", async () => {
  expectOk(await gm("game", "define-slot", "--name", "Bob", "--slot-id", "bob"));
  expect(await slotIds()).toContain("bob");

  // A second client as bob: REST login for a token, then hold /ws/game open.
  const httpUrl = world.server.replace(/^ws:/, "http:");
  const loginRes = await fetch(`${httpUrl}/api/game/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slotId: "bob" }),
  });
  expect(loginRes.ok, `bob: login failed: ${loginRes.ok ? "" : await loginRes.clone().text()}`).toBe(true);
  const { token } = (await loginRes.json()) as { token: string };

  const ws = new WebSocket(`${world.server}/ws/game`);
  let welcomed = false;
  let kickedReason = null as string | null;
  let closed = false;
  ws.onopen = () => ws.send(JSON.stringify({ type: "game_hello", token }));
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.type === "game_welcome") welcomed = true;
    if (m.type === "game_kicked") kickedReason = m.reason;
  };
  ws.onclose = () => {
    closed = true;
  };

  try {
    // Bob is live and bound before the verb runs.
    expect(await waitUntil(() => welcomed, 3000), "bob never received game_welcome").toBe(true);

    expectOk(await gm("game", "remove-slot", "--slot", "bob"));

    // The positive witness, on bob's own socket.
    expect(await waitUntil(() => kickedReason !== null, 4000), "bob never received game_kicked").toBe(true);
    expect(await waitUntil(() => closed, 2000), "bob's socket never closed").toBe(true);
    expect(kickedReason).toBe("removed");

    // And the durable half: the slot is gone.
    expect(await slotIds()).not.toContain("bob");
  } finally {
    if (!closed) ws.close();
  }
});
