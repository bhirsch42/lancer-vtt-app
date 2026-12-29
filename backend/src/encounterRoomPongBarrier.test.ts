/**
 * `EncounterRoom`'s `pong` is a barrier: it answers only once every dispatch the room received
 * before the `ping` has been applied, persisted and broadcast (`EncounterRoom.inflight`). The
 * one-shot CLI settles on it (`cli/src/encounter-session.ts`), because an intent carries no
 * watermark and a quiet window cannot tell the previous invocation's trailing frame from its own
 * answer. The CLI half is pinned in `cli/src/encounterSettle.test.ts`.
 */
import { expect, test } from "bun:test";
import { emptyEncounter } from "@lancer-vtt/domain";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

const ID = "pong-barrier";
const INITIAL = emptyEncounter(ID, "before");

function roomWithGatedWrite(): { room: EncounterRoom; frames: string[]; socket: RoomSocket; release: () => void } {
  const write = Promise.withResolvers<void>();
  const room = new EncounterRoom({
    encounterId: ID,
    initial: INITIAL,
    persist: { snapshot: () => write.promise, appendLog: async () => {} },
  });
  const frames: string[] = [];
  const socket: RoomSocket = { send: (data) => frames.push(decode<EncounterServerMessage>(data).type) };
  room.join(socket, "gm");
  frames.length = 0;
  return { room, frames, socket, release: () => write.resolve() };
}

test("a ping behind an unfinished dispatch pongs only after that dispatch's change is broadcast", async () => {
  const { room, frames, socket, release } = roomWithGatedWrite();
  const command = room.handle("gm", { type: "encounter_command", command: { type: "rename_encounter", actorId: "gm", name: "after" }, seq: 1 }, socket);
  const ping = room.handle("gm", { type: "ping", t: 1 }, socket);
  await Bun.sleep(5);
  expect(frames, "the snapshot write is still pending").not.toContain("encounter_change");
  expect(frames, "pong jumped the in-flight dispatch").not.toContain("pong");

  release();
  await command;
  await ping;
  expect(frames).toContain("encounter_change");
  expect(frames.indexOf("pong")).toBeGreaterThan(frames.indexOf("encounter_change"));
});

test("a ping with nothing in flight pongs at once", () => {
  const { room, frames, socket } = roomWithGatedWrite();
  const out = room.handle("gm", { type: "ping", t: 1 }, socket);
  expect(out).toBeUndefined();
  expect(frames).toEqual(["pong"]);
});
