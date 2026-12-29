/**
 * Combat targeting-flow test — the headless correctness evidence for COMBAT.app's
 * Skirmish/Activate action bar + click-a-token-to-target flow, since the on-canvas click
 * has no CDP driver here. It drives the SAME operations COMBAT.app's `InspectorActionBar`
 * performs, end to end over the **real backend** (the actual `/ws/encounter` handler +
 * `EncounterRoom` + server-side `resolve`/`applyEncounter`), through the **real browser
 * code path** (`openEncounterConnection`) — exactly as `encounter.flow.test.ts` does for
 * the tracker. The intent builders are the surface-agnostic `attackIntent.ts` ones the
 * inspector mounts.
 *
 * The headline flow mirrors COMBAT.app's action bar:
 *   1. Two clients join the same room; A adds two combatants and places them
 *      (`move_token` — the canvas cell-click handler) so both have a `pos` anchor.
 *   2. A selects its mech, the action bar builds a `request_attack` from the up-front
 *      weapon/accuracy declaration (`buildAttackIntent`) and `sendIntent`s it when an
 *      enemy token is clicked.
 *   3. BOTH clients see the resolution on their `latestResolution` feed (the transient
 *      result-card witness, step 1) and the updated HP; A undoes it cleanly (step 5).
 *   4. An activation raising an undeclared `choose` returns a prompt to the acting
 *      client only (step 4); answering re-submits with the choice and completes.
 *   5. A pre-declared activation resolves in one round-trip with no prompt (step 3).
 *
 * Dice are the server's real (random) source here, so the resolution assertions are
 * **structural** (the recorded step ops are present, HP/heat/charge change in the right
 * direction) rather than exact-value — the deterministic exact-value proofs live in
 * `backend/src/promptRoundtrip.integration.test.ts` with a `scriptedDiceSource`. This
 * test's job is the *route wiring*: that COMBAT.app's targeting + intent building + the
 * transient-card + prompt surface all travel the real room.
 *
 * Each test uses a distinct `encounterId` (the `EncounterRegistry` is a module-level
 * singleton — a shared id leaks state across tests).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";

import { WS_ENCOUNTER_PATH, WS_GAME_PATH, encode, decode, type GameServerMessage } from "@lancer-vtt/shared";
import type { Combatant } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import {
  openEncounterConnection,
  type EncounterConnStatus,
} from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
import { buildActivateIntent, buildAttackIntent } from "../lib/encounter/attackIntent";
// Isolate this file's default world folder before booting the real server.
// This flow's `ms_expanded_compartment` activation lives in the core-rulebook pack, not in any
// baked-in seed overlay — `testWorldEnv` seeds the shipped pack into the throwaway world
// unconditionally (see its own doc comment).
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";

/**
 * A mech with one frozen weapon — the map's skirmish source. `evasion: 0` is a
 * deliberate test rig: `d20 (≥1) + attackBonus 4 ≥ 5 > evasion 0` is an unconditional
 * hit regardless of the server's real dice, so the hit → HP-loss → undo leg is
 * deterministic without injecting a scripted dice source (exact-value damage math is
 * pinned separately in `backend/src/promptRoundtrip.integration.test.ts`).
 */
type MechArgs = {
  id: string;
  name: string;
  hp?: number;
  evasion?: number;
};

function mech(args: MechArgs): Combatant {
  const { id, name, hp = 20, evasion = 8 } = args;
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: hp,
      maxHeat: 6,
      armor: 0,
      evasion,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 4,
      saveTarget: 13,
      allegiance: "pc",
      weapons: [
        { id: "mw_rifle", name: "Rifle", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 },
      ],
    },
    current: { hp, heat: 0 },
    statuses: [],
  };
}

/**
 * The Expanded Compartment carrier — this file's `choose` transport fixture. Genuinely
 * equips the system: the carrier-ownership wall (`isActivateActionLegal`) refuses a
 * non-carrier's `request_activate` before the `choose` transport under test is reached (no
 * compendium `actions[]` — possession is `equippedSystems`).
 *
 * **Why this entry and not `ms_custom_paint_job`, which this file used to carry.** The prompt
 * legs below assert that answering the prompt produces a *broadcast* resolution, and
 * `refereeIntent` skips the broadcast entirely when an activation resolves to zero steps. Custom
 * Paint Job's `use` branch is a d6 that only emits a step on a 6, and this file deliberately runs
 * on the server's REAL random dice, so it could no longer supply a deterministic resolution once
 * `track-damage-event-family` D1 dropped its `add_resource` atom (the atom that used to make every
 * branch emit a step). Expanded Compartment's `hand_over` branch emits two `add_status` steps
 * unconditionally — no dice, no resources — so the transport under test stays the subject.
 */
function compartment(id: string, hp = 20): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: hp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, allegiance: "pc",
      equippedSystems: [{ id: "ms_expanded_compartment", instanceId: "system:0", name: "Expanded Compartment" }],
    },
    current: { hp, heat: 0 },
    statuses: [],
  };
}

/**
 * Open an encounter connection bound to a verified slot. Hello-gated: the reclaim `token`
 * is folded into `encounter_join` and the server binds
 * the socket to that token's slot — its `actorId`. `token` defaults to the GM's; a second
 * client in the same room passes a distinct (player-slot) token so it gets its OWN socket
 * entry + undo stack (two clients sharing one token would collapse onto one slot).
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
 * slot on the first host-key hello. The encounter socket presents this token in its hello
 * so the server binds it to that slot (the slot id is the `actorId`).
 */
async function gameLogin(gameUrl: string, hello: { hostKey?: string; slotId?: string }): Promise<string> {
  // Two-step: REST-login for a token; the ws is token-only.
  return loginForToken(hello, gameUrl);
}

/**
 * As the GM (over a held `/ws/game` socket) define a player slot, then await the
 * `game_change` reflecting it — so a subsequent player login resolves it. Gives a SECOND
 * encounter client a distinct slot/identity.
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

describe("COMBAT.app targeting — select friendly mech, target an enemy token, resolve (real ws)", () => {
  test("the full skirmish flow: place → target → resolve → both clients see the card → undo", async () => {
    const A = await connectClient("map-skirmish"); // the GM slot
    const B = await connectClient("map-skirmish", playerToken); // a distinct player slot
    const actor = A.actorId!;

    // 1. Add two combatants and PLACE them on the map (the route's cell-click → move_token).
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "A", name: "Striker" }) });
    // Target evasion 0 → the to-hit always lands (deterministic hit/undo leg, see mech()).
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "B", name: "Target", hp: 20, evasion: 0 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "A", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "B", to: squareCell(2, 0) });
    await waitFor(() => {
      const s = B.getSnapshot().state;
      return !!s.combatants["A"]?.pos && !!s.combatants["B"]?.pos;
    });
    // Both placed — the map projects them to tokens; B is an "enemy token" A can click.
    const targetHp0 = B.getSnapshot().state.combatants["B"]!.current.hp;

    // 2. A selects its mech, picks the Rifle + +1 accuracy, and clicks B's token.
    //    The route builds the intent from the up-front declaration (step 3) and sends it.
    const intent = buildAttackIntent("A", { kind: "unit", id: "B" }, { weapon: "mw_rifle", accuracy: 1 });
    expect(intent).toMatchObject({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_rifle", accuracy: 1 });
    A.sendIntent(intent);

    // 3. Both clients receive the resolution on their feed (the transient result-card
    //    witness — pure render off the broadcast, step 1).
    await waitFor(() => A.latestResolution !== null && B.latestResolution !== null);
    const resA = A.latestResolution!;
    const resB = B.latestResolution!;
    expect(resA.kind).toBe("attack");
    expect(resB.kind).toBe("attack");
    const ops = resA.steps.map((s) => s.op);
    expect(ops).toContain("to_hit"); // an attack always records its to-hit
    expect(ops).toContain("hp_delta"); // evasion 0 → the hit always lands
    // The recorded steps are identical on both clients (one authoritative resolution).
    expect(resB.steps.map((s) => s.op)).toEqual(ops);

    // The hit lands HP loss; both clients reconcile to the same authoritative HP.
    await waitFor(() => B.getSnapshot().state.combatants["B"]!.current.hp < targetHp0);
    expect(B.getSnapshot().state.combatants["B"]!.current.hp).toBeLessThan(targetHp0);
    expect(A.getSnapshot().state.combatants["B"]!.current.hp).toBe(
      B.getSnapshot().state.combatants["B"]!.current.hp,
    );

    // 5. Undo: the whole resolution is ONE undoable command off A's stack.
    await waitFor(() => A.undoState().canUndo === true);
    A.undo();
    await waitFor(() => A.getSnapshot().state.combatants["B"]!.current.hp === targetHp0);
    expect(A.getSnapshot().state.combatants["B"]!.current.hp).toBe(targetHp0);

    A.close();
    B.close();
  });

  test("an activation with an undeclared `choose` prompts the acting client only; answering completes", async () => {
    const A = await connectClient("map-prompt"); // the GM slot
    const B = await connectClient("map-prompt", playerToken); // a distinct player slot
    const actor = A.actorId!;
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: compartment("A", 8) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "A", to: squareCell(0, 0) });
    await waitFor(() => B.getSnapshot().state.combatants["A"]?.pos !== undefined);

    // The map "Self-activate" with no pre-declared choice → an undeclared `choose`.
    A.sendIntent(buildActivateIntent("A", "ms_expanded_compartment"));

    // The prompt lands on the acting client only (step 4).
    await waitFor(() => A.prompt !== null);
    expect(A.prompt).not.toBeNull();
    expect(A.prompt!.promptId).toBe("ms_expanded_compartment");
    expect(A.prompt!.options.map((o) => o.id)).toEqual(["hand_over", "take_back"]);
    expect(B.prompt).toBeNull(); // B never saw it

    // Answering re-submits the intent with the choice recorded → resolves + broadcasts.
    A.answerPrompt("hand_over");
    await waitFor(() => A.prompt === null && B.latestResolution !== null);
    const res = B.latestResolution!;
    expect(res.kind).toBe("action");
    // The 'hand_over' branch stamps the passenger-control penalties — both clients agree.
    // (`status_add` is the STEP op; `add_status` is the authored atom that produces it.)
    expect(res.steps.map((s) => s.op)).toContain("status_add");

    A.close();
    B.close();
  });

  test("a pre-declared activation resolves in one round-trip — no prompt", async () => {
    const A = await connectClient("map-predeclared");
    const actor = A.actorId!;
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: compartment("A", 8) });
    await waitFor(() => A.getSnapshot().state.combatants["A"] !== undefined);

    // The choice is recorded up front (the step-3 declaration) → no modal.
    A.sendIntent(
      buildActivateIntent("A", "ms_expanded_compartment", { choices: { ms_expanded_compartment: "hand_over" } }),
    );
    await waitFor(() => A.latestResolution !== null);
    expect(A.prompt).toBeNull(); // never prompted
    expect(A.latestResolution!.kind).toBe("action");

    A.close();
  });
});
