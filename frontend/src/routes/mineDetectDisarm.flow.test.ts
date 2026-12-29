/**
 * Detect Mines / Disarm Mine flow test (`projects/mine-detect-disarm.md` 1.3 and 2.1) — the
 * headless evidence for the command menu's two mine rows: it drives the SAME builders the rows
 * fire (`buildDetectMineIntent` from Detect Mines, `buildDisarmMineIntent` from the Disarm Mine
 * card's DISARM) over the **real backend**, from a PLAYER's client that cannot see the mine until
 * it detects it. The browser click path is `frontend/e2e/mine-detect-disarm.e2e.ts`'s job.
 *
 * The enemy's mine is concealed (`spawnMine`'s real default) and GM-owned, so the fog-of-war
 * projection keeps it out of the player's `state.combatants` — the same redaction that makes the
 * Disarm Mine card (`disarmableMines`, which reads only the viewer's state) unable to offer it.
 *
 * **Dice-free by construction**, as `mineDetonate.flow.test.ts` is: the check is `d20 + Systems` vs
 * DC 10, so a Systems of +20 passes on any face and -20 fails on any face. No `LVTT_DICE`, which
 * would leak into every other flow test in the shard.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";

import { WS_ENCOUNTER_PATH, WS_GAME_PATH, encode, decode, unwrap, type GameServerMessage } from "@lancer-vtt/shared";
import type { Combatant } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import { spawnMine } from "@lancer-vtt/rules";
import { openEncounterConnection, type EncounterConnStatus } from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
import { buildDetectMineIntent, buildDisarmMineIntent } from "../lib/encounter/attackIntent";
import { disarmableMines } from "../lib/encounter/combatWindows/choosers";
// Isolate this file's default world folder before booting the real server.
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";

/** The player's mech ("P", p1's) — `systems` decides the check on any d20 (see the header). */
function scout(systems: number, pos = squareCell(0, 0)): Combatant {
  return {
    id: "P",
    kind: "mech",
    name: "Scout",
    base: { maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, sensors: 5, systems, weapons: [], allegiance: "pc" },
    current: { hp: 20 },
    statuses: [],
    controllerSlotId: "p1",
    pos,
  };
}

/** The enemy's placed mine: concealed, GM-owned, a flat 3 kinetic Burst 1 with no save (auto-hit, dice-free). */
function enemyMine(id: string, x: number): Combatant {
  const mine = unwrap(spawnMine({ combatantId: id, name: "Bouncer", burstRadius: 1, damage: 3, damageType: "kinetic", controllerSlotId: null }));
  return { ...mine, pos: squareCell(x, 0) };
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

/** Seed one encounter: p1's scout and one enemy mine; wait until the player's client has its own scout (the positive witness). */
async function arena(encounterId: string, args: { systems: number; mineAt: number }) {
  const gm = await connectClient(encounterId, gmToken);
  const p1 = await connectClient(encounterId, p1Token);
  const gmActor = gm.actorId!;
  gm.dispatch({ type: "add_combatant", actorId: gmActor, combatant: scout(args.systems) });
  gm.dispatch({ type: "add_combatant", actorId: gmActor, combatant: enemyMine("M", args.mineAt) });
  await waitFor(() => !!gm.getSnapshot().state.combatants["M"] && !!p1.getSnapshot().state.combatants["P"]);
  // The mine is hidden from the player, so the Disarm Mine card has nothing to offer.
  expect(p1.getSnapshot().state.combatants["M"]).toBeUndefined();
  expect(disarmableMines(p1.getSnapshot().state, "P")).toEqual([]);
  return { gm, p1 };
}

describe("Detect Mines — the menu row's intent over the real backend", () => {
  test("a pass reveals the enemy's hidden mine on the player's own board", async () => {
    const { gm, p1 } = await arena("mine-detect-flow-pass", { systems: 20, mineAt: 3 });
    p1.sendIntent(buildDetectMineIntent("P"));
    await waitFor(() => !!p1.getSnapshot().state.combatants["M"]);
    expect(p1.getSnapshot().state.combatants["M"]!.concealed).not.toBe(true);
    expect(gm.getSnapshot().state.combatants["M"]!.concealed).not.toBe(true);
    const res = p1.resolutions.at(-1)!;
    expect(res.kind).toBe("detect_mine");
    expect(res.steps.find((s) => s.op === "save")).toMatchObject({ result: "pass" });
    expect(p1.rejection).toBeNull();
    gm.close();
    p1.close();
  });

  test("a fail reveals nothing, and its resolution is the bare check whether or not a mine is in range", async () => {
    const inRange = await arena("mine-detect-flow-fail", { systems: -20, mineAt: 3 });
    inRange.p1.sendIntent(buildDetectMineIntent("P"));
    await waitFor(() => inRange.p1.resolutions.some((r) => r.kind === "detect_mine"));
    expect(inRange.p1.getSnapshot().state.combatants["M"]).toBeUndefined();
    expect(inRange.gm.getSnapshot().state.combatants["M"]!.concealed).toBe(true);
    const failed = inRange.p1.resolutions.find((r) => r.kind === "detect_mine")!;
    expect(failed.steps.map((s) => s.op)).toEqual(["save"]);

    // The control: the mine far outside Sensors 5. The failed sweep's record is shaped the same.
    const outOfRange = await arena("mine-detect-flow-fail-far", { systems: -20, mineAt: 12 });
    outOfRange.p1.sendIntent(buildDetectMineIntent("P"));
    await waitFor(() => outOfRange.p1.resolutions.some((r) => r.kind === "detect_mine"));
    const far = outOfRange.p1.resolutions.find((r) => r.kind === "detect_mine")!;
    expect(far.steps.map((s) => s.op)).toEqual(failed.steps.map((s) => s.op));
    for (const c of [inRange.gm, inRange.p1, outOfRange.gm, outOfRange.p1]) c.close();
  });
});

describe("Disarm Mine — the card's candidate list and DISARM over the real backend", () => {
  test("once detected, an adjacent mine is on the card; a pass removes it cleanly", async () => {
    const { gm, p1 } = await arena("mine-disarm-flow-pass", { systems: 20, mineAt: 1 });
    p1.sendIntent(buildDetectMineIntent("P"));
    await waitFor(() => !!p1.getSnapshot().state.combatants["M"]);
    expect(disarmableMines(p1.getSnapshot().state, "P").map((m) => m.id)).toEqual(["M"]);

    p1.sendIntent(buildDisarmMineIntent("P", "M"));
    await waitFor(() => gm.getSnapshot().state.combatants["M"] === undefined && p1.getSnapshot().state.combatants["M"] === undefined);
    expect(p1.getSnapshot().state.combatants["P"]!.current.hp).toBe(20);
    expect(p1.resolutions.at(-1)!.kind).toBe("disarm_mine");
    gm.close();
    p1.close();
  });

  test("a detected mine two spaces away is not on the card", async () => {
    const { gm, p1 } = await arena("mine-disarm-flow-far", { systems: 20, mineAt: 2 });
    p1.sendIntent(buildDetectMineIntent("P"));
    await waitFor(() => !!p1.getSnapshot().state.combatants["M"]);
    expect(disarmableMines(p1.getSnapshot().state, "P")).toEqual([]);
    gm.close();
    p1.close();
  });

  test("a failed disarm detonates the mine as normal: it is gone, and its burst hits the disarmer", async () => {
    const { gm, p1 } = await arena("mine-disarm-flow-fail", { systems: 20, mineAt: 1 });
    p1.sendIntent(buildDetectMineIntent("P"));
    await waitFor(() => !!p1.getSnapshot().state.combatants["M"]);
    // Drop the scout's Systems so the disarm fails on any face.
    gm.dispatch({ type: "remove_combatant", actorId: gm.actorId!, combatantId: "P" });
    gm.dispatch({ type: "add_combatant", actorId: gm.actorId!, combatant: scout(-20) });
    await waitFor(() => p1.getSnapshot().state.combatants["P"]?.base.systems === -20);

    p1.sendIntent(buildDisarmMineIntent("P", "M"));
    await waitFor(() => gm.getSnapshot().state.combatants["M"] === undefined);
    await waitFor(() => (p1.getSnapshot().state.combatants["P"]?.current.hp ?? -1) === 17);
    expect(p1.getSnapshot().state.combatants["M"]).toBeUndefined();
    expect(p1.getSnapshot().state.combatants["P"]!.current.hp).toBe(17);
    gm.close();
    p1.close();
  });
});
