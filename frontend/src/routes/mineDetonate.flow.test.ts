/**
 * DETONATE-control flow test — the headless correctness evidence for the mine inspector's
 * DETONATE button: it drives the SAME
 * builder the button calls (`buildDetonateMineIntent(deployerId, mineId)` →
 * `encounter.sendIntent`, `MineDetonateControl` in `../lib/encounter/CombatWindows.tsx`)
 * over the **real backend**, since a real button click has no CDP driver here (the browser
 * VISUAL pass — clicking the actual rendered button — is `frontend/e2e/deployables.e2e.ts`'s
 * job).
 *
 * **What is new here, and what is deliberately NOT re-proven.** `checkMineDetonateLegality`'s
 * deployer-only ownership wall, `resolveMineDetonation`'s AP/save/object numbers, and the
 * whole gear-grant → deploy → arm → proximity-negative story are already pinned
 * (`packages/rules/src/encounter/mine.test.ts`, `backend/src/encounterRoom.test.ts`,
 * `packs/core-rulebook/entries/pilot-gear/thermite-charge.test.ts`, and
 * `cli/proofs/thermite-mine.test.ts`). This file's own job is the ONE
 * seam those don't cover: does the BROWSER's new intent builder, fired the way the inspector
 * button fires it (`actor` = the mine's `deployedBy` COMBATANT, not the clicking viewer's own
 * slot), reach the server and land a real detonation — and does the wire-reachable path still
 * honor the ownership wall when a non-deployer combatant is named. The fixture hand-seeds a
 * mine combatant directly (`add_combatant`, mirroring `selfDestruct.flow.test.ts`'s bare
 * `mech()` literal) rather than routing through pilot-gear grant + deploy — that reach is
 * already proven elsewhere, and re-deriving it here would just be slower cover of the same
 * ground.
 *
 * **Fully dice-free by construction** (mirrors `selfDestruct.flow.test.ts`'s own choice): the
 * seeded mine authors no `saveAxis`, so `resolveMineDetonation` auto-hits the character target
 * for its flat `damage` with no roll at all — the post-detonation HP is exactly computable,
 * no scripted `LVTT_DICE` needed (which would be a process-wide side effect on every other
 * flow test sharing this `bun test` run, since the env is read once at that module's first
 * import — the same reason `selfDestruct.flow.test.ts` avoids it).
 *
 * **Concealment**: mirrors `spawnMine`'s real default (`concealed: true`) on the seeded
 * mine, then proves a THIRD client — a player who is neither the deployer nor the GM — never
 * receives the mine in its own `state.combatants` at all. That is the fog-of-war projection
 * (`visibleTo`, `packages/domain/src/encounter/projection.ts`) doing the work — and it's the
 * fact that makes `MineDetonateControl` safe to render
 * unconditionally once `canControl` is true: a viewer this control could leak to never gets far
 * enough to have the mine in reach at all.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";

import { WS_ENCOUNTER_PATH, WS_GAME_PATH, encode, decode, unwrap, type GameServerMessage } from "@lancer-vtt/shared";
import type { Combatant } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import { spawnMine } from "@lancer-vtt/rules";
import { openEncounterConnection, type EncounterConnStatus } from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
import { buildDetonateMineIntent } from "../lib/encounter/attackIntent";
// Isolate this file's default world folder before booting the real server.
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";
import { latchRejection } from "./flowRejection";

/** A bare mech combatant — the deployer/bystander/target don't need any pilot-gear machinery, only an id `controllerSlotId` can own. */
function mech({ id, name, controllerSlotId, hp = 10 }: { id: string; name: string; controllerSlotId: string | null; hp?: number }): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: hp,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      saveTarget: 10,
      weapons: [],
      allegiance: controllerSlotId != null ? "pc" : "npc",
    },
    current: { hp },
    statuses: [],
    controllerSlotId,
  };
}

/**
 * A real thermite-shaped mine, via the REAL `spawnMine` (the production construction site,
 * `@lancer-vtt/rules`) rather than a hand-rolled literal — every base/mineProfile field this
 * test doesn't care about is guaranteed structurally correct instead of guessed. Remote-only
 * trigger, flat AP energy damage, no `saveAxis` (auto-hit — see the file header on why this
 * keeps the whole flow dice-free) — `spawnMine` always sets `concealed: true`, exercised
 * by the concealment test below rather than re-asserted here.
 */
function mine({ id, deployedBy, controllerSlotId }: { id: string; deployedBy: string; controllerSlotId: string | null }): Combatant {
  return unwrap(
    spawnMine({
      combatantId: id,
      name: "Thermite Charge",
      burstRadius: 1,
      damage: 4,
      damageType: "energy",
      ap: true,
      trigger: "remote",
      deployedBy,
      controllerSlotId,
    }),
  );
}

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
let p1Token: string;
let p2Token: string;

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
  await defineSlot(gameUrl, "p2");
  p1Token = await gameLogin(gameUrl, { slotId: "p1" });
  p2Token = await gameLogin(gameUrl, { slotId: "p2" });
});

afterAll(() => {
  server.stop(true);
});

describe("the mine inspector's DETONATE control — the real builder reaches the server (real ws)", () => {
  test("the deployer's own client, firing buildDetonateMineIntent(deployerId, mineId), lands a real detonation: the mine is spent, the target takes the exact auto-hit damage — both clients reconcile", async () => {
    const gm = await connectClient("mine-detonate-flow-fire", gmToken);
    const p1 = await connectClient("mine-detonate-flow-fire", p1Token);
    const gmActor = gm.actorId!;

    gm.dispatch({ type: "add_combatant", actorId: gmActor, combatant: mech({ id: "D", name: "Deployer", controllerSlotId: "p1" }) });
    gm.dispatch({
      type: "add_combatant",
      actorId: gmActor,
      combatant: { ...mine({ id: "M", deployedBy: "D", controllerSlotId: "p1" }), pos: squareCell(1, 0) },
    });
    gm.dispatch({
      type: "add_combatant",
      actorId: gmActor,
      combatant: { ...mech({ id: "T", name: "Target", controllerSlotId: null, hp: 10 }), pos: squareCell(1, 1) },
    });
    await waitFor(() => !!gm.getSnapshot().state.combatants["M"] && !!p1.getSnapshot().state.combatants["M"]);
    // Still idle — `checkBudget` is inert until the first `activate_unit` (same trick
    // `selfDestruct.flow.test.ts` relies on), so no round/turn machinery is needed at all.
    expect(gm.getSnapshot().state.activation.turn.phase).toBe("idle");

    // The DEPLOYER's own client fires the exact intent `MineDetonateControl` dispatches —
    // `actor` is the mine's `deployedBy` combatant ("D"), not p1's own bound slot id.
    p1.sendIntent(buildDetonateMineIntent("D", "M"));

    await waitFor(() => gm.getSnapshot().state.combatants["M"] === undefined && p1.getSnapshot().state.combatants["M"] === undefined);
    expect(gm.getSnapshot().state.combatants["M"]).toBeUndefined();
    expect(p1.getSnapshot().state.combatants["M"]).toBeUndefined();

    await waitFor(() => (gm.getSnapshot().state.combatants["T"]?.current.hp ?? -1) === 6);
    // Exact, not "real-but-inexact": no saveAxis authored ⇒ auto-hit, `ap: true` bypasses the
    // target's 0 armor, flat `damage: 4` ⇒ 10 - 4 = 6, deterministic, no dice drawn at all.
    expect(gm.getSnapshot().state.combatants["T"]!.current.hp).toBe(6);
    expect(p1.getSnapshot().state.combatants["T"]!.current.hp).toBe(6);
    expect(p1.rejection).toBeNull();

    gm.close();
    p1.close();
  });

  test("a non-deployer combatant named as `actor` is rejected — the same wire-reachable ownership wall — paired with a positive control that the mine survives it and still detonates for the real deployer", async () => {
    const gm = await connectClient("mine-detonate-flow-wall", gmToken);
    const p1 = await connectClient("mine-detonate-flow-wall", p1Token);
    const gmActor = gm.actorId!;

    // p1 controls BOTH "D" (the real deployer) and "Y" (a bystander it also controls, but did
    // NOT deploy the mine) — so a detonate attempt naming "Y" passes the ownership PRE-check
    // (`canResolveIntent`'s `controls(source, actorId)` — p1 does control Y) and is refused
    // purely by `checkMineDetonateLegality`'s deployer identity check, isolating the ONE wall
    // this test is actually about.
    gm.dispatch({ type: "add_combatant", actorId: gmActor, combatant: mech({ id: "D", name: "Deployer", controllerSlotId: "p1" }) });
    gm.dispatch({ type: "add_combatant", actorId: gmActor, combatant: mech({ id: "Y", name: "Bystander", controllerSlotId: "p1" }) });
    gm.dispatch({
      type: "add_combatant",
      actorId: gmActor,
      combatant: { ...mine({ id: "M2", deployedBy: "D", controllerSlotId: "p1" }), pos: squareCell(3, 0) },
    });
    await waitFor(() => !!gm.getSnapshot().state.combatants["M2"] && !!p1.getSnapshot().state.combatants["M2"]);

    const rejected = latchRejection(p1);
    p1.sendIntent(buildDetonateMineIntent("Y", "M2"));
    await waitFor(() => rejected() !== null);
    expect(rejected()!.category).toBe("illegal");
    expect(rejected()!.reason).toContain("did not deploy");
    expect(rejected()!.reason).toContain("only the deployer can remotely detonate it");
    // Nothing slipped through — the mine is untouched on both clients.
    expect(gm.getSnapshot().state.combatants["M2"]).toBeDefined();
    expect(p1.getSnapshot().state.combatants["M2"]).toBeDefined();

    // POSITIVE CONTROL, same mechanism, same mine: the byte-identical builder shape naming the
    // REAL deployer ("D") succeeds — without this, "Y was rejected" would be indistinguishable
    // from a socket the server ignores outright.
    p1.sendIntent(buildDetonateMineIntent("D", "M2"));
    await waitFor(() => p1.getSnapshot().state.combatants["M2"] === undefined);
    expect(gm.getSnapshot().state.combatants["M2"]).toBeUndefined();

    gm.close();
    p1.close();
  });

  test("a concealed mine is never even IN a non-owner, non-GM client's own state — the DETONATE control's host can't mount for a viewer who shouldn't see it", async () => {
    const gm = await connectClient("mine-detonate-flow-conceal", gmToken);
    const p1 = await connectClient("mine-detonate-flow-conceal", p1Token); // the deployer's own slot
    const p2 = await connectClient("mine-detonate-flow-conceal", p2Token); // a different player — neither the deployer nor the GM
    const gmActor = gm.actorId!;

    gm.dispatch({ type: "add_combatant", actorId: gmActor, combatant: mech({ id: "D", name: "Deployer", controllerSlotId: "p1" }) });
    gm.dispatch({
      type: "add_combatant",
      actorId: gmActor,
      // `concealed: true` — `mine()`'s own default, mirroring `spawnMine`'s real default.
      combatant: { ...mine({ id: "M3", deployedBy: "D", controllerSlotId: "p1" }), pos: squareCell(5, 0) },
    });
    // Establish the window on a POSITIVE witness first (a hollow negative otherwise — nothing
    // would prove p2's client even reconciled this encounter at all): the GM and the owning
    // player (p1) both see it.
    await waitFor(() => !!gm.getSnapshot().state.combatants["M3"] && !!p1.getSnapshot().state.combatants["M3"]);
    expect(gm.getSnapshot().state.combatants["M3"]).toBeDefined();
    expect(p1.getSnapshot().state.combatants["M3"]).toBeDefined();

    // p2 needs its OWN positive witness to bound the window before the negative read means
    // anything — add a p2-owned marker combatant and wait for IT to land on p2's client.
    gm.dispatch({ type: "add_combatant", actorId: gmActor, combatant: { ...mech({ id: "P2M", name: "p2 marker", controllerSlotId: "p2" }), pos: squareCell(9, 9) } });
    await waitFor(() => !!p2.getSnapshot().state.combatants["P2M"]);

    // NOW the negative read means something: p2's client has reconciled real state past the
    // mine's spawn and still never received it.
    expect(p2.getSnapshot().state.combatants["M3"]).toBeUndefined();

    gm.close();
    p1.close();
    p2.close();
  });
});
