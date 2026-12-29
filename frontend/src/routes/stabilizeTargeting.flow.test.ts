/**
 * Stabilize chooser-flow test — the headless correctness evidence for
 * COMBAT.app's mech FULL SUPPORT action (Stabilize): arm Stabilize, pick a primary (Cool | Patch) + an
 * optional secondary up front, STABILIZE, and resolve over the **real backend** (`/ws/encounter` +
 * `EncounterRoom` + `resolveStabilize`). It drives the SAME operation the `StabilizeChooser` performs —
 * `buildStabilizeIntent(actor, { primary, secondary?, secondaryStatus? })` → `sendIntent` (the host's
 * `fireStabilize`) — since the in-panel pick has no CDP driver here. The browser VISUAL pass is the e2e
 * (`frontend/e2e/stabilize-hud.e2e.ts`); this proves the route wiring + the gameplay-tier wall.
 *
 * The headline flows:
 *   1. Two clients join; A adds a self-maintenance mech (real heat track, carrying Exposed + Burn + a
 *      clearable condition, with a seeded Repair Cap), placed on the grid.
 *   2. The chooser packs a `request_stabilize { primary, secondary?, secondaryStatus? }` and sends it.
 *   3. BOTH clients reconcile to the chosen authoritative outcome (Cool: heat→0 + Exposed gone; Patch:
 *      repair_cap −1 + HP to full; a secondary: Burn cleared / the named condition removed).
 *   4. The Patch-at-0-repairs gate is an honest wall: a Patch with no repairs is rejected (`illegal`)
 *      and applies nothing — and the COMBAT.app affordance disables the Patch radio for the same reason.
 *
 * Stabilize is **deterministic** (no dice), so there is no hit-or-crit trap; the cross-client propagation
 * trap DOES apply — every synchronous state read is gated on THAT client's own authoritative snapshot
 * (`waitFor` poll), never a bare read before propagation. Each test uses a distinct `encounterId` (the
 * registry is a module-level singleton). The exact Stabilize resolution math (each primary/secondary step,
 * the at-0 reject, one-undo) is pinned in `packages/rules/src/encounter/stabilize.test.ts`; here the
 * assertions are structural over real ws.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";

import { WS_ENCOUNTER_PATH, WS_GAME_PATH, encode, decode, type GameServerMessage } from "@lancer-vtt/shared";
import type { Combatant } from "@lancer-vtt/domain";
import { REPAIR_CAP_RESOURCE, squareCell } from "@lancer-vtt/domain";
import { openEncounterConnection, type EncounterConnStatus } from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
import { buildStabilizeIntent } from "../lib/encounter/attackIntent";
// Isolate this file's default world folder before booting the real server.
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";
import { latchRejection } from "./flowRejection";

/**
 * A self-maintenance mech — heat-tracked (`maxHeat`), seeded below full HP and hot, carrying Exposed +
 * Burn + a clearable condition (Jammed), with a Repair Cap of `repairs`. The chosen Stabilize primary /
 * secondary reads off exactly these fields.
 */
function mech({ id, name, repairs = 2 }: { id: string; name: string; repairs?: number }): Combatant {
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
    current: { hp: 12, heat: 5, burn: 3, resources: { [REPAIR_CAP_RESOURCE]: repairs } },
    statuses: [
      { name: "Exposed", expiry: { kind: "until_removed" } },
      { name: "Jammed", expiry: { kind: "until_removed" } },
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

describe("COMBAT.app Stabilize — pick a primary + secondary, resolve the self-maintenance outcome, gate Patch-at-0 (real ws)", () => {
  test("Cool clears all heat AND removes Exposed — both clients reconcile to it", async () => {
    const A = await connectClient("stab-flow-cool");
    const B = await connectClient("stab-flow-cool", playerToken);
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]) && placed(B, ["M"]));

    A.sendIntent(buildStabilizeIntent("M", { primary: "cool" }));

    await waitFor(() => A.latestResolution !== null && B.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("stabilize");

    // Both clients reconcile to heat 0 + Exposed gone — await each before asserting (the resolution
    // arriving and the state snap applying are not the same tick).
    await waitFor(() => unit(A, "M").current.heat === 0 && unit(B, "M").current.heat === 0);
    expect(unit(A, "M").current.heat).toBe(0);
    expect(unit(A, "M").statuses.some((s) => s.name === "Exposed")).toBe(false);
    // Cool touches neither HP nor the Repair Cap.
    expect(unit(A, "M").current.hp).toBe(12);
    expect(unit(A, "M").current.resources?.[REPAIR_CAP_RESOURCE]).toBe(2);

    A.close();
    B.close();
  });

  test("Patch spends one repair and restores all HP — both clients reconcile to it", async () => {
    const A = await connectClient("stab-flow-patch");
    const B = await connectClient("stab-flow-patch", playerToken);
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest", repairs: 2 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]) && placed(B, ["M"]));

    A.sendIntent(buildStabilizeIntent("M", { primary: "patch" }));

    await waitFor(() => A.latestResolution !== null && B.latestResolution !== null);

    // HP → full (20) and the Repair Cap decrements 2 → 1, on BOTH clients.
    await waitFor(() => unit(A, "M").current.hp === 20 && unit(B, "M").current.hp === 20);
    expect(unit(A, "M").current.hp).toBe(20);
    expect(unit(A, "M").current.resources?.[REPAIR_CAP_RESOURCE]).toBe(1);
    // Patch leaves heat alone.
    expect(unit(A, "M").current.heat).toBe(5);

    A.close();
    B.close();
  });

  test("a secondary applies alongside the primary: Cool + clear Burn zeroes Burn too", async () => {
    const A = await connectClient("stab-flow-secondary");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]));

    A.sendIntent(buildStabilizeIntent("M", { primary: "cool", secondary: "clear_burn" }));

    await waitFor(() => A.latestResolution !== null);
    await waitFor(() => (unit(A, "M").current.burn ?? 0) === 0 && unit(A, "M").current.heat === 0);
    expect(unit(A, "M").current.burn ?? 0).toBe(0);

    A.close();
  });

  test("the clear-condition secondary removes the named condition (Jammed) while Cool runs", async () => {
    const A = await connectClient("stab-flow-condition");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]));

    A.sendIntent(buildStabilizeIntent("M", { primary: "cool", secondary: "clear_condition", secondaryStatus: "Jammed" }));

    await waitFor(() => A.latestResolution !== null);
    await waitFor(() => !unit(A, "M").statuses.some((s) => s.name === "Jammed"));
    expect(unit(A, "M").statuses.some((s) => s.name === "Jammed")).toBe(false);

    A.close();
  });

  test("the Patch-at-0-repairs gate is an honest wall: a Patch with no repairs is rejected (illegal), nothing applied", async () => {
    const A = await connectClient("stab-flow-norepairs");
    const B = await connectClient("stab-flow-norepairs", playerToken); // real-broadcast gate (see ramTargeting's Size test)
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest", repairs: 0 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]) && placed(B, ["M"]));

    const rejected = latchRejection(A);
    A.sendIntent(buildStabilizeIntent("M", { primary: "patch" }));

    await waitFor(() => rejected() !== null);
    expect(rejected()!.category).toBe("illegal");
    // No HP heal slipped through — the wall held (still 12, the seeded value).
    expect(unit(A, "M").current.hp).toBe(12);
    expect(unit(A, "M").current.resources?.[REPAIR_CAP_RESOURCE]).toBe(0);

    A.close();
    B.close();
  });
});
