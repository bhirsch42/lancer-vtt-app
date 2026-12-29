/**
 * Self-Destruct flow test — the headless correctness evidence for COMBAT.app's mech
 * reactor-meltdown Quick action: arm the
 * `SelfDestructChooser`'s chosen `at` turn, fire, and resolve over the **real backend**
 * (`/ws/encounter` + `EncounterRoom` + `refereeSelfAction` → `selfDestructSteps` /
 * `resolveMeltdownTick` / `meltdownDue` / `resolveMeltdownBlast`). It drives the SAME
 * operation the action bar performs — `buildSelfDestructIntent(actor, { at })` →
 * `sendIntent` (the chooser's `fireSelfDestruct` handler) — since a real row click/radio
 * pick has no CDP driver here. The browser VISUAL pass is the e2e; this proves the route
 * wiring + the authoritative countdown/detonation state change on both clients.
 *
 * The thing under test is NOT "does the engine meltdown a mech" — that is pinned in
 * `packages/rules/src/encounter/meltdown.test.ts` and `backend/src/encounterRoom.test.ts`'s
 * "Self-Destruct" suite — but "does the BROWSER's builder reach the server and produce the
 * authoritative countdown/detonation".
 *
 * The headline flows:
 *   1. Arming at `at: 1` through the real builder lands `meltdown_countdown === 1` on
 *      BOTH clients — while the encounter is still IDLE (`checkBudget` is inert until the
 *      first turn begins, `packages/rules/src/encounter/economy.ts:434` — this is what
 *      lets a real `request_self_destruct` land with no `activate_unit` at all, still the
 *      real browser builder path, never a GM status stamp).
 *   2. **The RAW-exact timing** (`meltdown.ts`): a countdown armed at 1 TICKS
 *      to 0 on the carrier's own `activate_unit` (turn START) but does NOT detonate yet —
 *      that same turn's `end_turn` (turn END) is what fires the blast. The carrier's own
 *      fate here is fully dice-free regardless of neighbors: always Destroyed +
 *      `"Vaporized"`, countdown cleared to 0, and — the RAW p.81 "the wreck is
 *      annihilated" amendment — NO `<id>:wreck` object ever spawned (`wreckConversion.ts`'s
 *      `"unplace"`-kind conversion). No neighbor is seeded in this test, so
 *      `resolveMeltdownBlast` draws zero dice (`hits === 0`) — the whole cycle is
 *      deterministic without a scripted dice source (no sibling flow test wires
 *      `LVTT_DICE`/`scriptedDiceSource` through the shared in-process `backend` module —
 *      doing so here would be a process-wide side effect on every other flow test file
 *      sharing this `bun test` run, since the env is read once at that module's first
 *      import — so the neighbor-damage half is intentionally left unasserted here rather
 *      than tolerating a random outcome; it's covered exactly in
 *      `backend/src/encounterRoom.test.ts`'s scripted-dice "Self-Destruct" suite).
 *   3. Re-issuing Self-Destruct RE-ARMS (overwrites the countdown), never stacks.
 *   4. `checkSelfDestructLegality`'s only wall — `at`'s 1..3 range — is an honest one: the
 *      client builder's type (`SelfDestructDeclaration.at: 1 | 2 | 3`) makes an
 *      out-of-range `at` unreachable through the real builder, so this drives the
 *      byte-identical wire frame down a RAW socket instead (bypassing the type wall,
 *      proving the AUTHORITY's own gate), paired with a positive control (`at: 3` down the
 *      same socket) so the rejection isn't just proof the frame itself was malformed.
 *   5. GM undo round-trips the arm — the countdown returns to its pre-arm value (`prev`).
 *
 * Self-Destruct's ARM is **deterministic** (no dice); the cross-client propagation trap
 * DOES apply — every synchronous state read is gated on THAT client's own authoritative
 * snapshot (`waitFor` poll), never a bare read before propagation. Each test uses a
 * distinct `encounterId` (the registry is a module-level singleton). Fewer than 10 live
 * sockets total in this file (well under the originating-socket-reply-drop threshold the
 * `shutdownBootUpInteractions.flow.test.ts` header documents), so this stays one file.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";

import {
  WS_ENCOUNTER_PATH,
  WS_GAME_PATH,
  encode,
  decode,
  type GameServerMessage,
  type EncounterServerMessage,
  type EncounterCommandRejectedMessage,
  type EncounterIntent,
} from "@lancer-vtt/shared";
import type { Combatant } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import { MELTDOWN_RESOURCE, VAPORIZED_STATUS, wreckIdFor } from "@lancer-vtt/rules";
import { openEncounterConnection, type EncounterConnStatus } from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
import { buildSelfDestructIntent } from "../lib/encounter/attackIntent";
// Isolate this file's default world folder before booting the real server.
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";

/** A plain mech — Self-Destruct needs no seeded heat/statuses, only a placed carrier. */
function mech({ id, name }: { id: string; name: string }): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 6,
      saveTarget: 13,
      weapons: [],
      allegiance: "pc",
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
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

/** Every combatant in `ids` is **placed** in `ctrl`'s OWN authoritative snapshot (gate reads on this, not a sibling). */
function placed(ctrl: RemoteEncounterController, ids: string[]): boolean {
  const s = ctrl.getSnapshot().state;
  return ids.every((id) => !!s.combatants[id]?.pos);
}

/** Read `ctrl`'s own reconciled view of a combatant. */
function unit(ctrl: RemoteEncounterController, id: string): Combatant {
  return ctrl.getSnapshot().state.combatants[id]!;
}

/** `ctrl`'s own view of `id`'s meltdown countdown — `undefined` when never armed. */
function countdownOf(ctrl: RemoteEncounterController, id: string): number | undefined {
  return unit(ctrl, id).current.resources?.[MELTDOWN_RESOURCE];
}

/** Does `ctrl`'s own view of `id` carry `status`? */
function has(ctrl: RemoteEncounterController, id: string, status: string): boolean {
  return unit(ctrl, id).statuses.some((s) => s.name === status);
}

/**
 * A **raw** encounter socket — a hand-driven ws client that speaks the wire directly,
 * deliberately BYPASSING {@link RemoteEncounterController}'s optimistic local reducer AND
 * `buildSelfDestructIntent`'s `1 | 2 | 3`-typed declaration. This is the only way to reach
 * `checkSelfDestructLegality`'s out-of-range-`at` wall at all: the real builder's type
 * makes an illegal `at` unrepresentable, so proving the AUTHORITY (not just the client
 * type-checker) rejects it needs a hand-encoded `encounter_intent` frame.
 */
type RawSocket = {
  /** Send one raw `encounter_intent`. */
  intent(i: EncounterIntent): void;
  /** Every `encounter_command_rejected` this socket has been relayed, oldest first. */
  rejections: EncounterCommandRejectedMessage[];
  close(): void;
};

async function rawSocket(encounterId: string, token: string = gmToken): Promise<RawSocket> {
  const ws = new WebSocket(url);
  const rejections: EncounterCommandRejectedMessage[] = [];
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => ws.send(encode({ type: "encounter_join", encounterId, token })));
    ws.addEventListener("message", (ev) => {
      const msg = decode<EncounterServerMessage>(String(ev.data));
      if (msg.type === "encounter_welcome") resolve();
      else if (msg.type === "encounter_command_rejected") rejections.push(msg);
      else if (msg.type === "encounter_reject") reject(new Error(`encounter_reject: ${msg.reason}`));
    });
    ws.addEventListener("error", () => reject(new Error("raw encounter ws error")));
  });
  return {
    intent: (i) => ws.send(encode({ type: "encounter_intent", intent: i })),
    rejections,
    close: () => ws.close(),
  };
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

describe("COMBAT.app Self-Destruct — the browser's builder arms + detonates the reactor meltdown over the real server (real ws)", () => {
  test("arming at `at: 1` through the real builder lands meltdown_countdown === 1 — both clients reconcile to it, while still idle", async () => {
    const A = await connectClient("selfdestruct-flow-arm");
    const B = await connectClient("selfdestruct-flow-arm", playerToken);
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]) && placed(B, ["M"]));
    // Never activated — `checkBudget` is inert until the first turn begins, so this real
    // `request_self_destruct` lands with no `activate_unit` at all (the real browser
    // builder path, not a GM status stamp).
    expect(A.getSnapshot().state.activation.turn.phase).toBe("idle");

    A.sendIntent(buildSelfDestructIntent("M", { at: 1 }));

    await waitFor(() => A.latestResolution !== null && B.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("self_destruct");

    await waitFor(() => countdownOf(A, "M") === 1 && countdownOf(B, "M") === 1);
    expect(countdownOf(A, "M")).toBe(1);
    expect(countdownOf(B, "M")).toBe(1);
    expect(A.rejection).toBeNull();

    A.close();
    B.close();
  });

  test("the RAW-exact timing cycle: countdown ticks 1→0 at activate_unit (NOT detonated yet), then DETONATES at end_turn — Destroyed + Vaporized, countdown cleared, no wreck spawned", async () => {
    const A = await connectClient("selfdestruct-flow-timing");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]));

    A.sendIntent(buildSelfDestructIntent("M", { at: 1 }));
    await waitFor(() => countdownOf(A, "M") === 1);

    // Turn START: the countdown ticks 1 → 0 — but the carrier is NOT destroyed yet. This is
    // the half-turn most likely to catch a broken timing (detonating here would be a whole
    // turn too early).
    //
    // Settle on the tick itself, not on the watermark. The room broadcasts `activate_unit` first
    // (that frame carries our watermark) and the start-of-turn hook chain, the tick among it, in a
    // later frame (`applyHookedPlanTail`). Gating on the watermark read the state between the two,
    // which under load showed the countdown still at 1. If the tick never lands, the wait times out.
    // The not-Destroyed read below is a spot check: no client frame marks the end of the hook
    // chain, so an early blast queued after the tick could still be in flight. The engine-level
    // proof that the tick does not detonate is `encounterRoom.test.ts`'s A5 meltdown suite.
    A.dispatch({ type: "activate_unit", actorId: actor, combatantId: "M" });
    await waitFor(() => A.getSnapshot().state.activation.turn.phase === "acting" && A.watermark >= A.lastSeq && countdownOf(A, "M") !== 1);
    expect(countdownOf(A, "M")).toBe(0);
    expect(has(A, "M", "Destroyed")).toBe(false);

    // THAT SAME turn's END: the detonation-due check fires — the blast. The carrier's own
    // fate is fully dice-free (no neighbor seeded, so `resolveMeltdownBlast` draws zero
    // dice): always Destroyed + Vaporized, countdown cleared to 0, no wreck.
    A.dispatch({ type: "end_turn", actorId: actor, combatantId: "M" });
    // The blast, the Vaporized mark and the unplace are hook-chain entries that may arrive in
    // separate frames, so wait for the last of them (the unplace) as well as the destroy.
    await waitFor(() => has(A, "M", "Destroyed") && unit(A, "M").pos === null);

    expect(has(A, "M", "Destroyed")).toBe(true);
    expect(has(A, "M", VAPORIZED_STATUS)).toBe(true);
    expect(countdownOf(A, "M")).toBe(0);
    // RAW p.81 "the wreck is annihilated" — a Vaporized carrier unplaces WITHOUT spawning
    // a wreck object (`wreckConversion.ts`'s `"unplace"`-kind conversion), unlike an
    // ordinary destroy. `M` itself stays in the roster (unplaced), but no `M:wreck` exists.
    expect(A.getSnapshot().state.combatants[wreckIdFor("M")]).toBeUndefined();
    expect(unit(A, "M").pos).toBeNull();

    A.close();
  });

  test("re-issuing Self-Destruct RE-ARMS the countdown — overwrites, never stacks (at: 1 then at: 3 → 3, not 4)", async () => {
    const A = await connectClient("selfdestruct-flow-rearm");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]));

    A.sendIntent(buildSelfDestructIntent("M", { at: 1 }));
    await waitFor(() => countdownOf(A, "M") === 1);

    A.sendIntent(buildSelfDestructIntent("M", { at: 3 }));
    await waitFor(() => countdownOf(A, "M") === 3);
    expect(countdownOf(A, "M")).toBe(3); // overwritten, not 1 + 3

    A.close();
  });

  test("checkSelfDestructLegality is an honest wall: `at: 4` down a RAW socket is rejected (illegal) — paired with a positive control `at: 3` on the same socket", async () => {
    const A = await connectClient("selfdestruct-flow-legality"); // places M for the raw socket to arm
    const actor = A.actorId!;
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]));

    const raw = await rawSocket("selfdestruct-flow-legality");
    raw.intent({ type: "request_self_destruct", actor: "M", countdown: 4 });
    await waitFor(() => raw.rejections.length === 1);
    expect(raw.rejections[0]!.category).toBe("illegal");
    expect(raw.rejections[0]!.reason).toContain("--at");
    // Nothing slipped through — the wall held (never armed).
    expect(countdownOf(A, "M")).toBeUndefined();

    // POSITIVE CONTROL, same mechanism, same socket: the byte-identical frame shape with a
    // legal `at: 3` is accepted — without this, "at: 4 was rejected" would be
    // indistinguishable from a socket the server ignores outright.
    raw.intent({ type: "request_self_destruct", actor: "M", countdown: 3 });
    await waitFor(() => countdownOf(A, "M") === 3);
    expect(raw.rejections).toHaveLength(1); // no second rejection from the legal frame

    raw.close();
    A.close();
  });

  test("GM UNDO round-trips the arm — the countdown returns to its pre-arm value", async () => {
    const A = await connectClient("selfdestruct-flow-undo");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    // `placed()` reads the OPTIMISTIC view, true the instant `dispatch` returns — not
    // enough here. This test undoes off the server's per-actor stack, so the setup
    // commands must be **acked** (their undo entries pushed) before the resolution goes
    // out, or the resolution's own undo entry can land under theirs and `undo()` reverts
    // the wrong command (`move_token`'s deploy, not the arm).
    await waitFor(() => placed(A, ["M"]) && A.watermark >= A.lastSeq && A.undoState().canUndo);

    A.sendIntent(buildSelfDestructIntent("M", { at: 1 }));
    await waitFor(() => countdownOf(A, "M") === 1);

    await waitFor(() => A.undoState().canUndo === true);
    A.undo();
    await waitFor(() => (countdownOf(A, "M") ?? 0) === 0);
    expect(countdownOf(A, "M") ?? 0).toBe(0);

    A.close();
  });
});
