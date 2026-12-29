/**
 * `connection-grace` 2.4, the held-move half: a socket that joins while a declared move is held at
 * a checkpoint (an Overwatch offer) is re-sent the table-wide "X's move awaits a reaction" notice,
 * so a mover or bystander whose link blinked sees why the board is waiting instead of a frozen
 * board. The offer itself goes back only to its recipients (the watcher's controllers and the GM).
 *
 * In-process: the room is driven directly and the joining sockets record their frames. The fixture
 * is `encounterDriveCheckpoint.integration.test.ts`'s mover/watcher pair on the production
 * checkpoint consumers.
 */
import { describe, expect, test } from "bun:test";
import { decode } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { Cell, Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { RoomSocket } from "./commandRoom";

const MOVER = "mover";
const WATCHER = "watcher";

function mech(id: string, pos: Cell, opts: { allegiance: "pc" | "npc"; owner?: string; armed?: boolean }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: opts.allegiance,
      ...(opts.armed ? { weapons: [{ id: "mw_watcher_plain", name: "Watcher Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, ap: false, overkill: false, reliable: 0 }] } : {}),
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: opts.owner ?? null,
  };
}

class RecordingSocket implements RoomSocket {
  readonly frames: { type: string; combatantId?: string | null; prompt?: { promptId: string; intent: Record<string, unknown> } }[] = [];
  send(data: string): void {
    this.frames.push(decode(data));
  }
}

const slot = (id: string, role: "gm" | "player") => ({ id, name: id, role, viewState: { activeBanner: null } });

describe("connection-grace 2.4 — a held move's notice is re-sent on join", () => {
  test("a joiner gets the paused notice while the move is held, the offer only if a recipient, and nothing once it resolves", async () => {
    const store = InMemoryWorldStore.fixture({
      session: {
        state: {
          schemaVersion: 1,
          id: "g",
          name: "Move Hold Reoffer",
          passwordHash: null,
          tableScene: { kind: "narrative" },
          savedRulings: {},
          backdrop: null,
          slots: { gm: slot("gm", "gm"), alice: slot("alice", "player"), carol: slot("carol", "player") },
        },
      },
    });
    const world = await WorldRooms.boot(store, { hostKey: "gm", compendium: loadCoreCompendium(), diceFor: () => scriptedDiceSource([50, 50, 50, 50]) });
    const room = world.resolveEncounter("enc-hold");
    const gm = room.join({ send: () => {} }, "gm");
    await room.handle(gm, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gm, combatant: mech(MOVER, { grid: "square", x: 0, y: 0 }, { allegiance: "pc", owner: "alice" }) } });
    await room.handle(gm, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gm, combatant: mech(WATCHER, { grid: "square", x: 1, y: 0 }, { allegiance: "npc", armed: true }) } });
    await room.handle(gm, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gm, combatantId: MOVER } });
    await room.handle(gm, { type: "encounter_intent", intent: { type: "request_move", combatantId: MOVER, to: { grid: "square", x: 3, y: 0 } } });

    // A bystander joins while the move is held: the notice, and no offer (not a recipient).
    const carol = new RecordingSocket();
    room.join(carol, "carol");
    expect(carol.frames.filter((f) => f.type === "encounter_move_paused_event").map((f) => f.combatantId)).toEqual([MOVER]);
    expect(carol.frames.some((f) => f.type === "encounter_prompt")).toBe(false);

    // A GM joins: the notice and the offer (the GM backstops an NPC watcher's decision).
    const gm2 = new RecordingSocket();
    room.join(gm2, "gm");
    const offer = gm2.frames.find((f) => f.type === "encounter_prompt");
    expect(offer?.prompt?.promptId.startsWith("move_checkpoint:")).toBe(true);
    expect(gm2.frames.some((f) => f.type === "encounter_move_paused_event")).toBe(true);

    // Declined: the move completes, and a later joiner is re-sent neither notice nor offer.
    const { promptId, intent } = offer!.prompt!;
    await room.handle(gm, { type: "encounter_intent", intent: { ...intent, choices: { [promptId]: "decline" } } as never });
    expect(room.state.combatants[MOVER]!.pos).toEqual({ grid: "square", x: 3, y: 0 });
    const late = new RecordingSocket();
    room.join(late, "carol");
    expect(late.frames.some((f) => f.type === "encounter_move_paused_event" || f.type === "encounter_prompt")).toBe(false);
  });
});
