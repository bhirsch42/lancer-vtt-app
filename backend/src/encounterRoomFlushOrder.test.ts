/**
 * A write-through encounter room broadcasts and persists in apply order, even when a store write
 * is slow.
 *
 * `handle` is not serialized (`index.ts` fires each message as its own floating promise), so two
 * commands sent back to back each open a flush while the other's writes are in flight. Before the
 * flushes were chained, a slow first write let the second command's `encounter_change` go out
 * first and the first command's land last. On a real socket that late frame arrived after the
 * next intent's `encounter_command_rejected` and cleared the client's transient `rejection`, which
 * is how the real-ws honest-wall flow tests (`shutdownBootUp`, `ramTargeting`) flaked under load.
 * It also let the two read-modify-write log appends run out of order.
 *
 * The slow write is a gate this test holds open, so the ordering is deterministic.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type Combatant } from "@lancer-vtt/domain";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type EncounterPersist, type RoomSocket } from "./encounterRoom";

function mech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** The combatant ids one change frame's reducer events name. */
function addedIds(msg: Extract<EncounterServerMessage, { type: "encounter_change" }>): string[] {
  return (msg.events as { combatantId?: string }[]).flatMap((e) => (e.combatantId === undefined ? [] : [e.combatantId]));
}

describe("EncounterRoom write-through flush ordering", () => {
  test("a slow first log write holds the second command's broadcast and append behind it", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // Each append is numbered by call order and recorded when it completes.
    const appended: number[] = [];
    let appends = 0;
    const persist: EncounterPersist = {
      snapshot: async () => {},
      appendLog: async () => {
        const n = appends++;
        // Only the FIRST append is slow; every later one resolves at once.
        if (n === 0) await gate;
        appended.push(n);
      },
    };
    const room = new EncounterRoom({ encounterId: "flush-order", persist });
    const frames: EncounterServerMessage[] = [];
    const socket: RoomSocket = { send: (data) => frames.push(decode<EncounterServerMessage>(data)) };
    const gm = room.join(socket, "gm");

    const first = room.handle(gm, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gm, combatant: mech("X") } });
    const second = room.handle(gm, { type: "encounter_command", seq: 2, command: { type: "add_combatant", actorId: gm, combatant: mech("Y") } });
    // Let the unslowed second flush run as far as it can before the first write finishes.
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));
    release();
    await Promise.all([first, second]);

    const changes = frames.filter((m): m is Extract<EncounterServerMessage, { type: "encounter_change" }> => m.type === "encounter_change");
    expect(changes.map(addedIds)).toEqual([["X"], ["Y"]]);
    expect(appended).toEqual([0, 1]);
  });

  test("a failed write rejects its own flush but does not wedge later ones", async () => {
    let appends = 0;
    const persist: EncounterPersist = {
      snapshot: async () => {},
      appendLog: async () => {
        if (appends++ === 0) throw new Error("disk full");
      },
    };
    const room = new EncounterRoom({ encounterId: "flush-recover", persist });
    const frames: EncounterServerMessage[] = [];
    const gm = room.join({ send: (data) => frames.push(decode<EncounterServerMessage>(data)) }, "gm");

    const first = room.handle(gm, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gm, combatant: mech("X") } });
    await expect(Promise.resolve(first)).rejects.toThrow("disk full");
    await room.handle(gm, { type: "encounter_command", seq: 2, command: { type: "add_combatant", actorId: gm, combatant: mech("Y") } });

    const changes = frames.filter((m): m is Extract<EncounterServerMessage, { type: "encounter_change" }> => m.type === "encounter_change");
    expect(changes.map(addedIds)).toEqual([["Y"]]);
  });
});

describe("EncounterRoom hook walks hold later commands until their composite undo is pushed", () => {
  test("a plain command sent during a hooked walk's pending writes lands above the walk on the undo stack", async () => {
    // Any async store makes the walk's `flushThen` async, which opens the window: the walk's
    // primary applies at once, its composite undo is pushed only after the writes land.
    const persist: EncounterPersist = { snapshot: async () => {}, appendLog: async () => {} };
    const room = new EncounterRoom({ encounterId: "walk-undo-order", persist });
    const gm = room.join({ send: () => {} }, "gm");
    await room.handle(gm, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gm, combatant: mech("T") } });

    // Neither is awaited before the other is sent, as with two ws frames arriving back to back.
    const walk = room.handle(gm, { type: "encounter_command", seq: 2, command: { type: "place_token", actorId: gm, combatantId: "T", to: squareCell(3, 0) } });
    const plain = room.handle(gm, { type: "encounter_command", seq: 3, command: { type: "set_hp", actorId: gm, combatantId: "T", hp: 4 } });
    await Promise.all([walk, plain]);
    expect(room.state.combatants.T?.current.hp).toBe(4);

    // One undo takes back the LAST command applied (the set_hp), not the earlier placement.
    await room.handle(gm, { type: "encounter_undo" });
    expect(room.state.combatants.T?.current.hp).toBe(10);
    expect(room.state.combatants.T?.pos).toEqual(squareCell(3, 0));
  });
});
