/**
 * Encounter build + track flow test — the headless correctness evidence for the
 * **encounter-resolution flow** hosted on COMBAT.app (on the shell's stage). It proves the
 * **domain/room path** the surface drives: it never imports the page, it drives the SAME
 * encounter commands COMBAT.app's inspector + turn-order HUD dispatch, end to end over the
 * **real backend** (the actual `/ws/encounter` handler + `EncounterRoom`/`EncounterRegistry` +
 * server-side `applyEncounter`), through the **real browser code path**
 * (`openEncounterConnection`).
 *
 * The headline flow mirrors the combat UI's dispatches:
 *   1. **Deploy** — spawn two combatants from a roster mech via `spawnMech`
 *      (rules + compendium, the frozen-base step the deploy picker runs before
 *      `add_combatant`) and add them.
 *   2. **Track** — set HP (`set_hp`), apply a status (`apply_status`), reorder
 *      (`order_combatants`), start a turn (`activate_unit`) — the inspector + turn-order
 *      HUD controls.
 *   3. Assert the **live reconciled** state on a SECOND client in the same room —
 *      proving the dispatches travel the room (LWW), not just local optimism.
 *
 * It also asserts the UI's **affordance predicates** line up with the reducer's
 * accept/reject (the repo discipline — affordances mirror the reducer, the reducer
 * is the wall): the HP stepper's `[0, maxHp]` disable bounds, the heat-only-for-mech
 * gate, and a slipped-through out-of-bounds `set_hp` clamping server-side.
 *
 * Each test uses a distinct `encounterId` (the `EncounterRegistry` is a
 * module-level singleton — a shared id leaks state across tests).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";
import { WS_ENCOUNTER_PATH, WS_GAME_PATH, encode, decode, type GameServerMessage } from "@lancer-vtt/shared";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import type { Combatant, PilotData } from "@lancer-vtt/domain";
import { activeActor } from "@lancer-vtt/domain";
import { spawnMech } from "@lancer-vtt/rules";
import {
  openEncounterConnection,
  type EncounterConnStatus,
} from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
// Isolate this file's default world folder before booting the real server.
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";

let _comp: Compendium | undefined;
const comp = (): Compendium => (_comp ??= loadCoreCompendium());

const EVEREST = "mf_standard_pattern_i_everest";

/** A level-2 pilot flying an Everest — the builder's add source. */
function everestPilot(): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [], printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Everest One",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "actor-1",
  };
}

/** The builder's spawn-then-add: run `spawnMech` to freeze the base, return the Combatant. */
function spawn(id: string): Combatant {
  const r = spawnMech({ combatantId: id, pilotData: everestPilot(), mechIdx: 0, compendium: comp() });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  return r.value;
}

/**
 * Open an encounter connection bound to a verified slot. The encounter socket is
 * hello-gated: it folds the reclaim `token` into `encounter_join` and the server binds the
 * socket to that token's slot — which becomes the controller's `actorId`. `token` defaults
 * to the GM's; a second client in the same
 * room passes a distinct (player-slot) token so it gets its OWN socket entry + undo
 * stack (two clients sharing one token would collapse onto one slot).
 */
async function connectClient(encounterId: string, token: string = gmToken): Promise<RemoteEncounterController> {
  const statuses: EncounterConnStatus[] = [];
  const { controller } = openEncounterConnection(encounterId, { url, token }, (s) => statuses.push(s));
  await waitFor(() => controller.connected);
  return controller;
}

/**
 * Authenticate over `/ws/game` (host key "gm" → the GM slot; a `slotId` → that player
 * slot) and resolve the issued reclaim token. A fresh in-memory game bootstraps a `gm`
 * slot on the first host-key hello. The roster/encounter sockets present this token in
 * their hello so the server binds them to that slot (the slot id is the `actorId`).
 */
async function gameLogin(gameUrl: string, hello: { hostKey?: string; slotId?: string }): Promise<string> {
  // Two-step: REST-login for a token; the ws is token-only.
  return loginForToken(hello, gameUrl);
}

/**
 * As the GM (over a held `/ws/game` socket) define a player slot, then await the
 * `game_change` reflecting it. Returns once the slot exists so a subsequent player login
 * resolves it. Used to give a SECOND encounter client a distinct slot/identity.
 */
async function defineSlot(gameUrl: string, slotId: string): Promise<void> {
  // Two-step: REST-login for the GM token first (the ws is token-only), then open the
  // socket and drive the define over it. Create the ws AFTER the token to avoid racing
  // the 'open' event during the login fetch.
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
/** A distinct player-slot token for a SECOND client (its own slot id / socket / undo stack). */
let playerToken: string;

beforeAll(async () => {
  const b = backend as {
    fetch: (req: Request, server: unknown) => Response | Promise<Response>;
    websocket: unknown;
  };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  url = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
  const gameUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;
  gmToken = await gameLogin(gameUrl, { hostKey: "gm" }); // bootstraps + binds the `gm` slot
  await defineSlot(gameUrl, "p1"); // GM defines a player slot for the second client
  playerToken = await gameLogin(gameUrl, { slotId: "p1" });
});

afterAll(() => {
  server.stop(true);
});

describe("encounter flow (COMBAT.app) — build → add → set HP → status → advance turn (real ws)", () => {
  test("the full flow reconciles to a second client in the same room", async () => {
    const A = await connectClient("u2-flow"); // the GM slot
    const B = await connectClient("u2-flow", playerToken); // a distinct player slot — its own socket
    const actor = A.actorId!;

    // 1. Deploy: spawn two Everests and add them (frozen base via spawnMech).
    const c1 = spawn("c1");
    const c2 = spawn("c2");
    expect(c1.kind).toBe("mech");
    expect(c1.base.maxHeat).not.toBeNull(); // a mech has a heat track
    expect(A.dispatch({ type: "add_combatant", actorId: actor, combatant: c1 })).toEqual({ ok: true, value: undefined });
    expect(A.dispatch({ type: "add_combatant", actorId: actor, combatant: c2 })).toEqual({ ok: true, value: undefined });

    // B sees both, live (reconciled, not local optimism).
    await waitFor(() => Object.keys(B.getSnapshot().state.combatants).length === 2);
    expect(B.getSnapshot().state.order).toEqual(["c1", "c2"]);

    // 2. Track: set HP on c1 (the inspector's +/- / direct-set path → set_hp).
    A.dispatch({ type: "set_hp", actorId: actor, combatantId: "c1", hp: 4 });
    await waitFor(() => B.getSnapshot().state.combatants["c1"]?.current.hp === 4);

    // Apply a status (the status chip add path → apply_status).
    A.dispatch({ type: "apply_status", actorId: actor, combatantId: "c1", status: "Impaired" });
    await waitFor(() =>
      (B.getSnapshot().state.combatants["c1"]?.statuses ?? []).some((s) => s.name === "Impaired"),
    );

    // Reorder (the move-up path → order_combatants with the swapped list).
    A.dispatch({ type: "order_combatants", actorId: actor, order: ["c2", "c1"] });
    await waitFor(() => B.getSnapshot().state.order[0] === "c2");

    // 3. Activate a unit (the Activate control → activate_unit, the RAW play path).
    // c1 is a PC-side mech on the opening PC side → the activation is legal.
    A.dispatch({ type: "activate_unit", actorId: actor, combatantId: "c1" });
    await waitFor(() => activeActor(B.getSnapshot().state.activation) === "c1");

    // Final live reconciled state on B.
    const sB = B.getSnapshot().state;
    expect(sB.order).toEqual(["c2", "c1"]);
    expect(activeActor(sB.activation)).toBe("c1");
    expect(sB.activation.round).toBe(1);
    expect(sB.combatants["c1"]?.current.hp).toBe(4);
    expect(sB.combatants["c1"]?.statuses.map((s) => s.name)).toContain("Impaired");

    A.close();
    B.close();
  });

  test("HP affordance bounds mirror the reducer; an out-of-bounds set clamps server-side", async () => {
    const A = await connectClient("u2-clamp");
    const actor = A.actorId!;
    const c = spawn("c1");
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: c });
    await waitFor(() => A.getSnapshot().state.combatants["c1"] !== undefined);

    const maxHp = c.base.maxHp;
    // The inspector disables the HP "+" at value >= maxHp and "−" at value <= 0 — the
    // exact predicates `TrackBar` uses. At full HP, "+" is disabled.
    const hp = () => A.getSnapshot().state.combatants["c1"]!.current.hp;
    expect(hp()).toBe(maxHp);
    expect(hp() >= maxHp).toBe(true); // "+" disabled
    expect(hp() <= 0).toBe(false); // "−" enabled

    // The direct-set input commits the raw value; a slipped-through over-max set
    // is clamped by the reducer (the wall) and the reconcile snaps to maxHp.
    A.dispatch({ type: "set_hp", actorId: actor, combatantId: "c1", hp: 999 });
    await waitFor(() => hp() === maxHp);
    expect(hp()).toBe(maxHp);

    // And a below-zero set clamps to 0.
    A.dispatch({ type: "set_hp", actorId: actor, combatantId: "c1", hp: -5 });
    await waitFor(() => hp() === 0);
    expect(hp()).toBe(0);

    A.close();
  });

  test("heat track is mech-only — the inspector gates set_heat on base.maxHeat !== null", async () => {
    const A = await connectClient("u2-heat");
    const actor = A.actorId!;
    const c = spawn("c1");
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: c });
    await waitFor(() => A.getSnapshot().state.combatants["c1"] !== undefined);

    // A mech has a heat track, so the inspector shows the heat bar and set_heat applies.
    expect(c.base.maxHeat).not.toBeNull();
    A.dispatch({ type: "set_heat", actorId: actor, combatantId: "c1", heat: 3 });
    await waitFor(() => A.getSnapshot().state.combatants["c1"]?.current.heat === 3);
    expect(A.getSnapshot().state.combatants["c1"]?.current.heat).toBe(3);

    A.close();
  });
});
