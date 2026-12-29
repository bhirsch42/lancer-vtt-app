/**
 * Grapple targeting-flow test — the headless correctness evidence for COMBAT.app's mech MELEE
 * Quick action (Grapple): arm Grapple, pick an
 * adjacency-legal target, FIRE, and resolve over the **real backend** (`/ws/encounter` +
 * `EncounterRoom` + the server-side attack spine with the `act_grapple` overlay), then drive the
 * two follow-up affordances (Break / Release) a Grappled unit's panel exposes. It drives the SAME
 * operations the COMBAT.app wiring performs — `buildAttackIntent(attacker, {kind:"unit",id},
 * {weapon:"act_grapple"})` (initiation), `buildGrappleBreakIntent`/`buildGrappleReleaseIntent`
 * (the follow-ups) — since the in-panel/board-click pick has no CDP driver here. There is no
 * browser e2e for this yet; this proves the route wiring + the one gate (adjacency — Grapple
 * carries no Size rule, unlike Ram).
 *
 * The headline flows:
 *   1. Two clients join; A adds an attacker + an adjacent target, places them in range.
 *   2. The chooser packs a `request_attack { weapon:"act_grapple" }` (no `choices` — Grapple
 *      pre-declares nothing) and sends it; BOTH clients see ONE resolution that mutually binds
 *      both parties (Grappled, partner-stamped both ways, + real Engaged on both) — no weapon
 *      damage — and the COMBAT.app affordance (`grappleTargetReason`) reported it legal first.
 *   3. A NON-ADJACENT target is rejected (`range`) and the affordance mirror reports the same
 *      "why not" the chooser would disable on — Grapple has no Size gate, so that's the only wall.
 *   4. The Break/Release follow-up pair (`grappleMarker`-gated buttons in `MechInspectorBody`):
 *      the defender's contested-HULL break can lose (persists) or win (clears both); the
 *      attacker's release clears both unconditionally and free; the defender's release attempt
 *      is rejected (only the attacker may release).
 *   5. Broken adjacency (a real PLAY move) auto-clears Grappled on both via the post-move
 *      recomputer — the honest release valve for the deferred drag subsystem.
 *
 * Determinism: the initiation's to-hit is guaranteed via `evasion: 0` (mirrors Ram's flow test).
 * The break's contested-HULL outcome is guaranteed by a lopsided `base.hull` skew (no dice
 * scripting needed) — a bonus differential > the d20's 1–20 spread makes the roll irrelevant,
 * exactly like `evasion: 0` does for the to-hit. The exact resolution math (mutual bind shape, no
 * Size gate, no weapon damage) is pinned in `packages/rules/src/encounter/resolve.grapple.test.ts`;
 * here the assertions are structural over real ws, the Ram flow test's own methodology.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";

import { WS_ENCOUNTER_PATH, WS_GAME_PATH, encode, decode, type GameServerMessage } from "@lancer-vtt/shared";
import type { Combatant } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import { openEncounterConnection, type EncounterConnStatus } from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
import { buildAttackIntent, buildGrappleBreakIntent, buildGrappleReleaseIntent } from "../lib/encounter/attackIntent";
import { grappleTargetReason } from "../lib/encounter/combatInspector";
// Isolate this file's default world folder before booting the real server.
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";
import { latchRejection } from "./flowRejection";

/** A mech with NO frozen weapon — Grapple is the synthetic `act_grapple`, resolved server-side regardless of loadout. */
function mech({ id, name, size = 1, evasion = 8, hull }: { id: string; name: string; size?: number; evasion?: number; hull?: number }): Combatant {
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
      ...(hull !== undefined ? { hull } : {}),
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** Build the `request_attack` the GrappleChooser's `fireAt` sends (the exact host path — no `choices`). */
function grappleIntent(attacker: string, targetId: string) {
  return buildAttackIntent(attacker, { kind: "unit", id: targetId }, { weapon: "act_grapple" });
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
 * Every combatant in `ids` is **placed** in `ctrl`'s OWN authoritative snapshot. Load-bearing
 * against flakes: always gate a synchronous read of a client's state on THAT client reaching the
 * needed state — never on a sibling client's propagation.
 */
function placed(ctrl: RemoteEncounterController, ids: string[]): boolean {
  const s = ctrl.getSnapshot().state;
  return ids.every((id) => !!s.combatants[id]?.pos);
}

/** `ctrl`'s own snapshot shows `combatantId` carrying the `Grappled` status. */
function isGrappled(ctrl: RemoteEncounterController, combatantId: string): boolean {
  return !!ctrl.getSnapshot().state.combatants[combatantId]?.statuses.some((s) => s.name === "Grappled");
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

describe("COMBAT.app Grapple — arm a melee target, mutually bind on a hit, gate adjacency only (real ws)", () => {
  test("a Grapple binds both: Grappled (mutually partner-stamped) + real Engaged, no weapon damage — both clients see it", async () => {
    const A = await connectClient("grapple-flow-bind");
    const B = await connectClient("grapple-flow-bind", playerToken);
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "atk", name: "Anchor" }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "def", name: "Target", evasion: 0 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "atk", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "def", to: squareCell(1, 0) }); // adjacent (Chebyshev 1)
    await waitFor(() => placed(A, ["atk", "def"]) && placed(B, ["atk", "def"]));

    // The affordance mirror: def is a legal Grapple target (adjacent — no Size rule to check, unlike Ram).
    const sA = A.getSnapshot().state;
    expect(grappleTargetReason(sA, sA.combatants["atk"]!, sA.combatants["def"]!)).toBeNull();

    A.sendIntent(grappleIntent("atk", "def"));

    await waitFor(() => A.latestResolution !== null && B.latestResolution !== null);
    const res = A.latestResolution!;
    expect(res.kind).toBe("attack");
    // Four status_add steps (Grappled + Engaged on each party), NO damage step (positional/status).
    expect(res.steps.filter((s) => s.op === "status_add").length).toBe(4);
    expect(res.steps.some((s) => s.op === "damage")).toBe(false);
    const toHit = res.steps.find((s) => s.op === "to_hit");
    expect(toHit?.op).toBe("to_hit");
    if (toHit?.op === "to_hit") expect(toHit.vs).toBe("evasion");

    await waitFor(() => isGrappled(A, "atk") && isGrappled(A, "def") && isGrappled(B, "atk") && isGrappled(B, "def"));
    const atkStatus = A.getSnapshot().state.combatants["atk"]!.statuses.find((s) => s.name === "Grappled");
    const defStatus = A.getSnapshot().state.combatants["def"]!.statuses.find((s) => s.name === "Grappled");
    expect(atkStatus?.partner).toBe("def");
    expect(defStatus?.partner).toBe("atk");
    expect(A.getSnapshot().state.combatants["atk"]!.statuses.some((s) => s.name === "Engaged")).toBe(true);
    expect(A.getSnapshot().state.combatants["def"]!.statuses.some((s) => s.name === "Engaged")).toBe(true);

    A.close();
    B.close();
  });

  test("the adjacency gate is an honest wall: a NON-ADJACENT target is rejected (range), no Grappled applied — Grapple has no Size gate to also check", async () => {
    const A = await connectClient("grapple-flow-range");
    const B = await connectClient("grapple-flow-range", playerToken); // real-broadcast gate (mirrors Ram's flow test)
    const actor = A.actorId!;
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "atk", name: "Anchor" }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "def", name: "Target", evasion: 0 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "atk", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "def", to: squareCell(3, 0) }); // 3 cells away > threat 1
    await waitFor(() => placed(A, ["atk", "def"]) && placed(B, ["atk", "def"]));

    const s = A.getSnapshot().state;
    expect(grappleTargetReason(s, s.combatants["atk"]!, s.combatants["def"]!)).toBe("not_adjacent");

    const rejected = latchRejection(A);
    A.sendIntent(grappleIntent("atk", "def"));

    await waitFor(() => rejected() !== null);
    expect(rejected()!.category).toBe("range");
    expect(A.getSnapshot().state.combatants["def"]!.statuses.some((st) => st.name === "Grappled")).toBe(false);

    A.close();
    B.close();
  });
});

describe("COMBAT.app Grapple — Break/Release follow-up affordances (a currently-bound unit's action bar)", () => {
  test("GRAPPLE-BREAK: the defender's contested-HULL Quick action can LOSE (grapple persists) or WIN (clears both) — deterministic via a lopsided base.hull skew, no dice scripting needed", async () => {
    const A = await connectClient("grapple-flow-break");
    const actor = A.actorId!;
    // atk hull 0, def hull 0 initially — irrelevant until skewed per sub-case below.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "atk", name: "Anchor", hull: 100 }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "def", name: "Target", evasion: 0, hull: 0 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "atk", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "def", to: squareCell(1, 0) });
    await waitFor(() => placed(A, ["atk", "def"]));

    A.sendIntent(grappleIntent("atk", "def"));
    await waitFor(() => isGrappled(A, "atk") && isGrappled(A, "def"));

    // def (hull 0) attempts to break free against atk (hull 100) — atk's min total (1+100=101) always
    // beats def's max total (20+0=20), so def LOSES deterministically. No dice scripting needed — the
    // 100-point skew swamps the d20's 1–20 spread, the exact trick `evasion: 0` plays for a to-hit.
    // Break Grapple is a Quick action — def must be acting (the own-turn gate).
    A.dispatch({ type: "activate_unit", actorId: actor, combatantId: "def" });
    A.sendIntent(buildGrappleBreakIntent("def"));
    await waitFor(() => A.latestResolution?.kind === "grapple_break");
    expect(A.latestResolution!.steps.some((s) => s.op === "status_remove")).toBe(false);
    expect(isGrappled(A, "atk")).toBe(true);
    expect(isGrappled(A, "def")).toBe(true);

    A.close();
  });

  test("GRAPPLE-BREAK: a lopsided skew the OTHER way lets the defender WIN — clears Grappled on both", async () => {
    const A = await connectClient("grapple-flow-break-win");
    const actor = A.actorId!;
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "atk", name: "Anchor", hull: 0 }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "def", name: "Target", evasion: 0, hull: 100 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "atk", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "def", to: squareCell(1, 0) });
    await waitFor(() => placed(A, ["atk", "def"]));

    A.sendIntent(grappleIntent("atk", "def"));
    await waitFor(() => isGrappled(A, "atk") && isGrappled(A, "def"));

    // def (hull 100) vs atk (hull 0) — def's min total (101) always beats atk's max (20), so def WINS.
    // Break Grapple is a Quick action — def must be acting (the own-turn gate).
    A.dispatch({ type: "activate_unit", actorId: actor, combatantId: "def" });
    A.sendIntent(buildGrappleBreakIntent("def"));
    await waitFor(() => A.latestResolution?.kind === "grapple_break");
    await waitFor(() => !isGrappled(A, "atk") && !isGrappled(A, "def"));
    expect(isGrappled(A, "atk")).toBe(false);
    expect(isGrappled(A, "def")).toBe(false);

    A.close();
  });

  test("GRAPPLE-RELEASE: the defender is rejected (only the attacker may release); the attacker's release clears both unconditionally, free (no roll)", async () => {
    const A = await connectClient("grapple-flow-release");
    const B = await connectClient("grapple-flow-release", playerToken);
    const actor = A.actorId!;
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "atk", name: "Anchor" }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "def", name: "Target", evasion: 0 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "atk", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "def", to: squareCell(1, 0) });
    await waitFor(() => placed(A, ["atk", "def"]) && placed(B, ["atk", "def"]));

    A.sendIntent(grappleIntent("atk", "def"));
    await waitFor(() => isGrappled(A, "atk") && isGrappled(A, "def") && isGrappled(B, "atk") && isGrappled(B, "def"));

    // The defender attempts to release — rejected (only the attacker may release; the defender must
    // break free via the contested check instead).
    const rejected = latchRejection(A);
    A.sendIntent(buildGrappleReleaseIntent("def"));
    await waitFor(() => rejected() !== null);
    expect(rejected()!.category).toBe("illegal");
    expect(isGrappled(A, "atk")).toBe(true);
    expect(isGrappled(A, "def")).toBe(true);

    // The attacker releases — unconditional, clears both, free (no roll drawn — nothing to assert on
    // dice here, but the resolution kind confirms the free-action path was taken).
    A.sendIntent(buildGrappleReleaseIntent("atk"));
    await waitFor(() => A.latestResolution?.kind === "grapple_release");
    await waitFor(() => !isGrappled(A, "atk") && !isGrappled(A, "def") && !isGrappled(B, "atk") && !isGrappled(B, "def"));
    expect(isGrappled(A, "atk")).toBe(false);
    expect(isGrappled(A, "def")).toBe(false);

    A.close();
    B.close();
  });

  test("WALK-AWAY: broken adjacency (a real PLAY move) auto-clears Grappled on both via the post-move recomputer", async () => {
    const A = await connectClient("grapple-flow-walkaway");
    const actor = A.actorId!;
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "atk", name: "Anchor" }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "def", name: "Target", evasion: 0 }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "atk", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "def", to: squareCell(1, 0) });
    await waitFor(() => placed(A, ["atk", "def"]));

    A.sendIntent(grappleIntent("atk", "def"));
    await waitFor(() => isGrappled(A, "atk") && isGrappled(A, "def"));

    // def activates and walks 4 spaces east (within its Speed 4 budget) — well outside Grapple's
    // threat-1 reach, breaking adjacency. The `grappleRecomputer` (mirrors `engagementRecomputer`)
    // clears Grappled on BOTH parties as the honest release valve for the deferred drag subsystem.
    A.dispatch({ type: "activate_unit", actorId: actor, combatantId: "def" });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "def", to: squareCell(5, 0) });

    await waitFor(() => !isGrappled(A, "atk") && !isGrappled(A, "def"));
    expect(isGrappled(A, "atk")).toBe(false);
    expect(isGrappled(A, "def")).toBe(false);

    A.close();
  });
});
