/**
 * Shut Down / Boot Up flow test — the headless correctness evidence for COMBAT.app's mech
 * reactor pair: click SHUT DOWN on the QUICK column, click
 * BOOT UP on the FULL column, and resolve over the **real backend** (`/ws/encounter` + `EncounterRoom`
 * + `refereeSelfAction` → `shutDownSteps`/`bootUpSteps`). It drives the SAME operation the action bar
 * performs — `buildShutDownIntent(actor)` / `buildBootUpIntent(actor)` → `sendIntent` (the mech
 * inspector's `shutDown`/`bootUp` handlers) — since a real row click has no CDP driver here. The
 * browser VISUAL pass is the e2e (`frontend/e2e/shutdown-bootup-hud.e2e.ts`); this proves the route
 * wiring + the authoritative state change on both clients.
 *
 * The thing under test is NOT "does the engine shut a mech down" — that is pinned in
 * `packages/rules/src/encounter/shutdown.test.ts` — but "does the BROWSER's builder reach the server
 * and produce the authoritative state change". The failure mode this guards: a `status: "live"` row
 * in `MECH_ACTIONS` that nothing routes renders as an enabled button whose click falls through the
 * action bar's `onTake` ternary chain to its `: onSkirmish` default, so clicking SHUT DOWN arms a
 * single-weapon attack instead.
 *
 * The headline flows:
 *   1. Two clients join; A adds a hot mech carrying Exposed + a tech-caused status + a NON-tech-caused
 *      one, placed on the grid.
 *   2. `request_shutdown` lands the composite `Shut Down` status — and, in the same resolution, clears
 *      all heat, clears Exposed, and ends the TECH-caused status while the non-tech one SURVIVES
 *      (the engine keys on the `cause === "tech"` stamp, never the name — RAW p.71/72). That
 *      survivor assertion is the single most likely thing to surprise a table, so it is pinned here
 *      rather than left to an eyeball.
 *   3. `request_boot_up` clears `Shut Down` — the whole action (RAW p.72).
 *   4. The full cycle runs in ONE encounter: shut down, then boot up, then the mech is powered again.
 *   5. `checkBootUpLegality` is an honest wall: Boot Up on a mech that isn't Shut Down is rejected
 *      (`illegal`) and applies nothing.
 *
 * Both actions are **deterministic** (no dice), so there is no hit-or-crit trap; the cross-client
 * propagation trap DOES apply — every synchronous state read is gated on THAT client's own
 * authoritative snapshot (`waitFor` poll), never a bare read before propagation. Each test uses a
 * distinct `encounterId` (the registry is a module-level singleton).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";

import { WS_ENCOUNTER_PATH, WS_GAME_PATH, encode, decode, type GameServerMessage } from "@lancer-vtt/shared";
import type { Combatant, StatusInstance } from "@lancer-vtt/domain";
import { SHUT_DOWN_STATUS, squareCell } from "@lancer-vtt/domain";
import { openEncounterConnection, type EncounterConnStatus } from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
import { buildBootUpIntent, buildShutDownIntent } from "../lib/encounter/attackIntent";
// Isolate this file's default world folder before booting the real server (mandatory-world-dir).
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";
import { latchRejection } from "./flowRejection";

/**
 * A mech seeded HOT and Exposed, carrying two statuses that Shut Down must treat DIFFERENTLY: a
 * tech-caused one (`cause: "tech"` — ends on shutdown) and an identically-shaped one with no cause
 * stamp (survives). `statuses` is overridable so a test can seed a mech that is already Shut Down.
 */
function mech({ id, name, statuses }: { id: string; name: string; statuses?: StatusInstance[] }): Combatant {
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
    current: { hp: 20, heat: 5 },
    statuses: statuses ?? [
      { name: "Exposed", expiry: { kind: "until_removed" } },
      // Tech-caused (a Lock On landed by an Invade) — Shut Down ends this one.
      { name: "Lock On", expiry: { kind: "until_removed" }, cause: "tech" },
      // Structure-caused (a Glancing Blow's Impaired) — Shut Down leaves this one alone.
      { name: "Impaired", expiry: { kind: "until_removed" } },
    ],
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

/** Does `ctrl`'s own view of `id` carry `status`? */
function has(ctrl: RemoteEncounterController, id: string, status: string): boolean {
  return unit(ctrl, id).statuses.some((s) => s.name === status);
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

describe("COMBAT.app Shut Down / Boot Up — the browser's builders reach the server and change authoritative state (real ws)", () => {
  test("SHUT DOWN lands the Shut Down status, clears all heat AND Exposed — both clients reconcile to it", async () => {
    const A = await connectClient("shutdown-flow-down");
    const B = await connectClient("shutdown-flow-down", playerToken);
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]) && placed(B, ["M"]));

    A.sendIntent(buildShutDownIntent("M"));

    await waitFor(() => A.latestResolution !== null && B.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("shutdown");

    // Both clients reconcile to the status landing — await each before asserting (the resolution
    // arriving and the state snap applying are not the same tick).
    await waitFor(() => has(A, "M", SHUT_DOWN_STATUS) && has(B, "M", SHUT_DOWN_STATUS));
    expect(has(A, "M", SHUT_DOWN_STATUS)).toBe(true);
    // Shut Down folds in Stabilize's Cool primitive: all heat gone, Exposed gone.
    expect(unit(A, "M").current.heat).toBe(0);
    expect(has(A, "M", "Exposed")).toBe(false);
  });

  test("SHUT DOWN ends the TECH-caused status and leaves the non-tech one standing (cause, not name)", async () => {
    const A = await connectClient("shutdown-flow-cause");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]));

    A.sendIntent(buildShutDownIntent("M"));
    await waitFor(() => has(A, "M", SHUT_DOWN_STATUS));

    expect(has(A, "M", "Lock On")).toBe(false); // tech-caused ⇒ ended
    expect(has(A, "M", "Impaired")).toBe(true); // structure-caused ⇒ survives, correctly
  });

  test("BOOT UP clears Shut Down — the whole action (RAW p.72) — on a mech seeded shut down", async () => {
    const A = await connectClient("shutdown-flow-up");
    const B = await connectClient("shutdown-flow-up", playerToken);
    const actor = A.actorId!;

    A.dispatch({
      type: "add_combatant",
      actorId: actor,
      combatant: mech({ id: "M", name: "Everest", statuses: [{ name: SHUT_DOWN_STATUS, expiry: { kind: "until_removed" } }] }),
    });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]) && placed(B, ["M"]));

    A.sendIntent(buildBootUpIntent("M"));

    await waitFor(() => A.latestResolution !== null && B.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("boot_up");

    await waitFor(() => !has(A, "M", SHUT_DOWN_STATUS) && !has(B, "M", SHUT_DOWN_STATUS));
    expect(has(A, "M", SHUT_DOWN_STATUS)).toBe(false);
  });

  test("the full cycle in ONE encounter: SHUT DOWN then BOOT UP leaves the mech powered again", async () => {
    const A = await connectClient("shutdown-flow-cycle");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]));

    A.sendIntent(buildShutDownIntent("M"));
    await waitFor(() => has(A, "M", SHUT_DOWN_STATUS));

    A.sendIntent(buildBootUpIntent("M"));
    await waitFor(() => !has(A, "M", SHUT_DOWN_STATUS));

    expect(has(A, "M", SHUT_DOWN_STATUS)).toBe(false);
    // The Shut Down half's effects are NOT undone by Boot Up — heat stays cleared, Exposed stays gone.
    expect(unit(A, "M").current.heat).toBe(0);
    expect(has(A, "M", "Exposed")).toBe(false);
  });

  test("the Boot-Up precondition is an honest wall: Boot Up on a powered mech is rejected (illegal), nothing applied", async () => {
    const A = await connectClient("shutdown-flow-notdown");
    const B = await connectClient("shutdown-flow-notdown", playerToken); // real-broadcast gate (see ramTargeting's Size test)
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]) && placed(B, ["M"]));

    const rejected = latchRejection(A);
    A.sendIntent(buildBootUpIntent("M"));

    await waitFor(() => rejected() !== null);
    expect(rejected()!.category).toBe("illegal");
    // Nothing slipped through — the seeded state is untouched (still hot, still Exposed).
    expect(unit(A, "M").current.heat).toBe(5);
    expect(has(A, "M", "Exposed")).toBe(true);
  });
});
