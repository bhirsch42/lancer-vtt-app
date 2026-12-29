/**
 * `npc-features-fielded-roster` Phase 15.1 — Impale's pick and drag, built as the engine resolves
 * them (developer ruling Q5; drag endpoint Open fork F4).
 *
 * RAW (Core p.297): "[rules text omitted]
 *
 * ."
 *
 * A REAL Cataphract off the purchased v3 fixture (carrying `Trampling`, the marker its Trample
 * trait grants at turn start, so its line passes through occupied spaces) and REAL PC Everests
 * spawned through `spawnMech` off the core compendium, driven through a real `EncounterRoom`. The
 * overlay entry is a TEST-LOCAL literal; the shipped `npcf_impale_cataphract` is re-authored in
 * 15.2:
 *
 *   move_self_toward_target { dist 8, toward chosen, upTo }
 *   → choose_from_area { prompt "impale_target", in: disk 1 at site, character, passed_through }
 *     → force_save hull, +1 Difficulty
 *       → on fail: Grappled on both (each partnered to the other), place_adjacent target → self
 *
 * Save dice: a d20 then the one Difficulty d6. An Everest (Size 1) flown by a Hull 2 pilot saves at +2 against the
 * Cataphract's Save Target 12: [5, 6] fails (5 + 2 - 6 = 1), [15, 1] passes (16).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, freshActivation, squareCell, type Combatant, type PilotData } from "@lancer-vtt/domain";
import { moveTowardPromptId, placeAdjacentPromptId, scriptedDiceSource, SEED_OVERLAY, spawnMech, spawnNpc, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, unwrap, WS_ENCOUNTER_PATH, type EncounterClientMessage, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import { runEncounterDrive, type DriveEvent, type DriveOp } from "../../cli/src/encounter-drive";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  prompts() {
    return this.received.filter((m): m is Extract<EncounterServerMessage, { type: "encounter_prompt" }> => m.type === "encounter_prompt");
  }
  lastPrompt() {
    return this.prompts().at(-1);
  }
  /** The broadcast carrying the primary resolution (a later spatial-recompute entry carries none). */
  resolution() {
    const hit = [...this.received].reverse().find((m) => m.type === "encounter_change" && m.resolution !== undefined) as
      | Extract<EncounterServerMessage, { type: "encounter_change" }>
      | undefined;
    return hit?.resolution;
  }
}

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const IMPALE_ID = "npcf_impale_cataphract";
const ACTION = `${IMPALE_ID}:0`;
const PICK = "impale_target";
const UNTIL_REMOVED = { kind: "until_removed" } as const;

/** The clause 15.2 authors, as a test-local literal. */
const IMPALE: OverlayEntry = {
  id: IMPALE_ID,
  effects: [
    {
      kind: "action",
      activation: "full",
      effect: [
        { op: "move_self_toward_target", dist: 8, toward: "chosen", upTo: true },
        {
          op: "choose_from_area",
          prompt: PICK,
          in: { shape: "disk", size: 1, origin: "site", select: "character", passed_through: true },
          as: "target",
          effect: [
            {
              op: "force_save",
              stat: "hull",
              actor: "target",
              cause: "impale",
              accuracy: -1,
              on_fail: [
                { op: "add_status", status: "Grappled", target: "target", partner: "self", until: UNTIL_REMOVED },
                { op: "add_status", status: "Grappled", target: "self", partner: "target", until: UNTIL_REMOVED },
                { op: "place_adjacent", target: "target", to: "self" },
              ],
            },
          ],
        },
      ],
    },
  ],
};
const OVERLAY = { ...SEED_OVERLAY, [IMPALE_ID]: IMPALE };

function realCataphract(at: { x: number; y: number }): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cls) throw new Error("npcc_cataphract not in the v3 fixture");
  const r = spawnNpc({ combatantId: "boss", npcClass: cls, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(r.error);
  expect(r.value.base.affordances?.map((a) => a.key)).toContain(ACTION);
  expect(r.value.base.saveTarget).toBe(12);
  return { ...r.value, name: "Prince", pos: squareCell(at.x, at.y), statuses: [{ name: "Trampling", expiry: UNTIL_REMOVED }] };
}

const PILOT: PilotData = {
  id: "p1", callsign: "Anvil", name: "R. Kade", level: 2,
  mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
  skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {},
  mechs: [{
    id: "m1", name: "Everest", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0,
    loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }] }],
  }],
  owner: "gm",
};

function realEverest(id: string, at: { x: number; y: number }): Combatant {
  const mech = unwrap(spawnMech({ combatantId: id, pilotData: PILOT, mechIdx: 0, compendium: loadCoreCompendium() }));
  expect(mech.base.size).toBe(1);
  return { ...mech, name: id, pos: squareCell(at.x, at.y) };
}

/** An NPC on the Cataphract's own side — RAW's "a character" lets the GM pick an ally too. */
function allyGrunt(at: { x: number; y: number }): Combatant {
  return {
    id: "grunt", kind: "npc", name: "grunt", pos: squareCell(at.x, at.y),
    base: { maxHp: 1, maxHeat: 0, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "npc", weapons: [] },
    current: { hp: 1, heat: 0 }, statuses: [],
  };
}

function setup(combatants: Combatant[], dice: number[]) {
  const room = new EncounterRoom({ encounterId: "impale", initial: emptyEncounter("impale", "impale", "2d-square"), dice: scriptedDiceSource(dice), overlay: OVERLAY });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  for (const c of combatants) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "boss" } });
  /** Re-submit the last prompt's ECHOED intent with one more answer recorded. */
  const answer = (patch: { toward?: { x: number; y: number }; choice?: [string, string] }) => {
    const echoed = gm.lastPrompt()!.prompt.intent;
    if (echoed.type !== "request_activate") throw new Error(`expected request_activate, got ${echoed.type}`);
    room.handle(gmId, {
      type: "encounter_intent",
      intent: {
        ...echoed,
        ...(patch.toward ? { toward: squareCell(patch.toward.x, patch.toward.y) } : {}),
        ...(patch.choice ? { choices: { ...(echoed.choices ?? {}), [patch.choice[0]]: patch.choice[1] } } : {}),
      },
    });
  };
  room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "boss", action: ACTION } });
  return { room, gm, answer };
}

const statusNames = (room: EncounterRoom, id: string) => room.state.combatants[id]!.statuses.map((s) => s.name);

describe("Impale — pick one character passed through or ended adjacent to, then grapple and drag it", () => {
  /** A diagonal line through Alice at (3,3) and the ally at (5,5), ending at (8,8) beside Bob at (9,8). */
  const diagonal = () => [realCataphract({ x: 0, y: 0 }), realEverest("alice", { x: 3, y: 3 }), allyGrunt({ x: 5, y: 5 }), realEverest("bob", { x: 9, y: 8 })];

  test("the pick prompt offers every character passed through or ended adjacent to (allies included, never the Cataphract), and a failed save grapples a passed-through pick and drags it beside the endpoint", () => {
    const { room, gm, answer } = setup(diagonal(), [5, 6]);
    expect(gm.lastPrompt()!.prompt.answerKind).toBe("direction");

    answer({ toward: { x: 8, y: 8 } });
    const pick = gm.lastPrompt()!.prompt;
    expect(pick.promptId).toBe(PICK);
    expect(pick.answerKind).toBe("combatant");
    expect(pick.who).toBe("boss");
    expect(pick.options).toEqual([
      { id: "alice", label: "alice" },
      { id: "bob", label: "bob" },
      { id: "grunt", label: "grunt" },
    ]);
    expect(room.state.combatants["boss"]!.pos).toEqual(squareCell(0, 0)); // nothing lands until the pick

    answer({ choice: [PICK, "alice"] });
    expect(gm.prompts()).toHaveLength(2); // one nearest space — no placement prompt
    const ops = (gm.resolution()!.steps as { op: string; target?: string; actor?: string }[]).map((s) => `${s.op}:${s.target ?? s.actor ?? ""}`);
    expect(ops).toEqual(["forced_move:boss", "save:alice", "status_add:alice", "status_add:boss", "forced_move:alice", "discharge_set:boss"]);
    expect(room.state.combatants["boss"]!.pos).toEqual(squareCell(8, 8));
    expect(room.state.combatants["alice"]!.pos).toEqual(squareCell(7, 7)); // the one free space nearest (3,3)
    expect(room.state.combatants["alice"]!.statuses).toContainEqual({ name: "Grappled", expiry: UNTIL_REMOVED, source: "boss", partner: "boss" });
    expect(room.state.combatants["boss"]!.statuses).toContainEqual({ name: "Grappled", expiry: UNTIL_REMOVED, source: "boss", partner: "alice" });
    expect(statusNames(room, "bob")).not.toContain("Grappled");
  });

  test("picking the character the Cataphract ended adjacent to grapples it where it stands", () => {
    const { room, gm, answer } = setup(diagonal(), [5, 6]);
    answer({ toward: { x: 8, y: 8 } });
    answer({ choice: [PICK, "bob"] });
    const ops = (gm.resolution()!.steps as { op: string; target?: string; actor?: string }[]).map((s) => `${s.op}:${s.target ?? s.actor ?? ""}`);
    expect(ops).toEqual(["forced_move:boss", "save:bob", "status_add:bob", "status_add:boss", "discharge_set:boss"]);
    expect(room.state.combatants["bob"]!.pos).toEqual(squareCell(9, 8));
    expect(statusNames(room, "bob")).toContain("Grappled");
    expect(room.state.combatants["alice"]!.pos).toEqual(squareCell(3, 3));
  });

  test("a passed save neither grapples nor drags", () => {
    const { room, gm, answer } = setup(diagonal(), [15, 1]);
    answer({ toward: { x: 8, y: 8 } });
    answer({ choice: [PICK, "alice"] });
    const ops = (gm.resolution()!.steps as { op: string }[]).map((s) => s.op);
    expect(ops).toEqual(["forced_move", "save", "discharge_set"]);
    expect(room.state.combatants["alice"]!.pos).toEqual(squareCell(3, 3));
    expect(statusNames(room, "alice")).not.toContain("Grappled");
    expect(statusNames(room, "boss")).not.toContain("Grappled");
  });

  test("a tie for the nearest space prompts the GM, and the answer re-resolves off the SAME save roll", () => {
    // A straight line along the map's edge row through Alice at (3,0) to (8,0), Bob at (9,0):
    // (7,0) and (7,1) both lie 4 from Alice (row -1 is off the map). Only two save dice are
    // scripted, so a re-rolled save would throw.
    const { room, gm, answer } = setup([realCataphract({ x: 0, y: 0 }), realEverest("alice", { x: 3, y: 0 }), realEverest("bob", { x: 9, y: 0 })], [5, 6]);
    answer({ toward: { x: 8, y: 0 } });
    answer({ choice: [PICK, "alice"] });
    const place = gm.lastPrompt()!.prompt;
    expect(place.promptId).toBe(placeAdjacentPromptId("alice"));
    expect(place.answerKind).toBe("cell");
    expect(place.who).toBe("boss");
    expect(place.options.map((o) => [o.id, o.cell])).toEqual([["7,0", squareCell(7, 0)], ["7,1", squareCell(7, 1)]]);
    expect(room.state.combatants["alice"]!.pos).toEqual(squareCell(3, 0));

    answer({ choice: [placeAdjacentPromptId("alice"), "7,1"] });
    const save = (gm.resolution()!.steps as { op: string; d20?: number }[]).find((s) => s.op === "save");
    expect(save?.d20).toBe(5);
    expect(room.state.combatants["boss"]!.pos).toEqual(squareCell(8, 0));
    expect(room.state.combatants["alice"]!.pos).toEqual(squareCell(7, 1));
    expect(statusNames(room, "alice")).toContain("Grappled");
  });
});

describe("Impale over `lvtt encounter drive` — the direction answer then the pick answer", () => {
  test("intent → direction prompt → answer toward → combatant prompt → answer optionId → resolved", async () => {
    const room = new EncounterRoom({ encounterId: "impale-drive", initial: emptyEncounter("impale-drive", "impale-drive", "2d-square"), dice: scriptedDiceSource([5, 6]), overlay: OVERLAY });
    const seed = room.join({ send: () => {} }, "gm");
    for (const c of [realCataphract({ x: 0, y: 0 }), realEverest("alice", { x: 3, y: 3 }), realEverest("bob", { x: 9, y: 8 })]) {
      room.handle(seed, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: seed, combatant: c } });
    }
    room.handle(seed, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: seed, activation: freshActivation("npc") } });
    room.handle(seed, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: seed, combatantId: "boss" } });
    room.leave(seed);

    // A bare ws route onto this one room: the drive's `encounter_join` binds to the GM slot.
    const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
    const app = new Hono();
    app.get(
      WS_ENCOUNTER_PATH,
      upgradeWebSocket(() => {
        let id: string | undefined;
        let socket: RoomSocket | undefined;
        return {
          onMessage(evt, ws) {
            const msg = decode<EncounterClientMessage>(String(evt.data));
            if (msg.type === "encounter_join") {
              socket = { send: (d) => ws.send(d) };
              id = room.join(socket, "gm");
              return;
            }
            if (id !== undefined) void Promise.resolve(room.handle(id, msg, socket)).catch(() => {});
          },
          onClose() {
            if (id !== undefined) room.leave(id, socket);
          },
        };
      }),
    );
    const server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
    try {
      const events: DriveEvent[] = [];
      async function* ops(): AsyncGenerator<string> {
        yield JSON.stringify({ op: "intent", id: "impale", intent: { type: "request_activate", actor: "boss", action: ACTION } } satisfies DriveOp);
        yield JSON.stringify({ op: "answer", id: "aim", promptId: moveTowardPromptId("boss"), toward: squareCell(8, 8) } satisfies DriveOp);
        yield JSON.stringify({ op: "answer", id: "pick", promptId: PICK, optionId: "alice" } satisfies DriveOp);
      }
      await runEncounterDrive({ url: `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`, encounterId: "impale-drive", token: "t", actorId: "gm", ops: ops(), emit: (e) => events.push(e) });

      const byId = (id: string) => events.find((e) => "id" in e && e.id === id);
      const aimPrompt = byId("impale");
      expect(aimPrompt?.event).toBe("prompt");
      if (aimPrompt?.event !== "prompt") throw new Error("no direction prompt");
      expect(aimPrompt.prompt.answerKind).toBe("direction");
      const pickPrompt = byId("aim");
      if (pickPrompt?.event !== "prompt") throw new Error(`the direction answer did not raise the pick: ${JSON.stringify(pickPrompt)}`);
      expect(pickPrompt.prompt.answerKind).toBe("combatant");
      expect(pickPrompt.prompt.options.map((o) => o.id)).toEqual(["alice", "bob"]);
      expect(byId("pick")?.event).toBe("resolved");
      expect(room.state.combatants["boss"]!.pos).toEqual(squareCell(8, 8));
      expect(room.state.combatants["alice"]!.pos).toEqual(squareCell(7, 7));
      expect(statusNames(room, "alice")).toContain("Grappled");
    } finally {
      server.stop(true);
    }
  });
});
