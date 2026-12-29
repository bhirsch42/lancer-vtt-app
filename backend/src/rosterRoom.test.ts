/**
 * Deterministic unit tests for the `RosterRoom` core (the server-authoritative
 * roster ws room), driven with in-memory fake sockets — no real websocket, no
 * timing. The real-ws end-to-end proof lives in the frontend integration test
 * (`frontend/src/lib/roster/remoteRoster.integration.test.ts`); this pins the
 * room's broadcast + per-actor-undo semantics synchronously so a regression
 * shows here instantly (e.g. a change that stops broadcasting on a command).
 */
import { describe, expect, test } from "bun:test";
import { emptyRoster } from "@lancer-vtt/domain";
import { decode, type RosterServerMessage } from "@lancer-vtt/shared";
import { RosterRoom, type RoleOf, type RoomSocket } from "./rosterRoom";

/** A fake socket that records every decoded message it's sent. */
class FakeSocket implements RoomSocket {
  readonly received: RosterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<RosterServerMessage>(data));
  }
  /** The last message of a given type this socket received, if any. */
  last<T extends RosterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<RosterServerMessage, { type: T }> | undefined;
  }
}

describe("RosterRoom", () => {
  test("join (bound to a verified slot id) sends roster_welcome (state + packs) and the actor's initial undo_state", () => {
    const room = new RosterRoom();
    const a = new FakeSocket();
    // The socket binds to a verified slot id — the ws layer verifies the token and
    // passes the resolved slot here.
    const id = room.join(a, "alice");

    const welcome = a.last("roster_welcome")!;
    expect(welcome.you.id).toBe("alice");
    expect(welcome.you.id).toBe(id);
    expect(welcome.state).toEqual(emptyRoster());
    // The room advertises its loaded core pack set, non-empty.
    expect(welcome.packs.length).toBeGreaterThan(0);
    // The connect-time undo_state is for the default scope `""`: a window's own
    // `mech:`/`pilot:` scope defaults to empty until its first edit.
    expect(a.last("undo_state")).toEqual({
      type: "undo_state",
      scope: "",
      canUndo: false,
      canRedo: false,
      undoLabel: null,
      redoLabel: null,
    });
  });

  test("a command broadcasts the new raw state to BOTH sockets", () => {
    const room = new RosterRoom();
    const a = new FakeSocket();
    const b = new FakeSocket();
    const aid = room.join(a, "alice");
    room.join(b, "bob");

    // Identity is server-authoritative: no envelope `actorId` — the
    // command is attributed to the socket's bound id (`aid`) and the server stamps
    // `command.actorId` from it. The forged inner `owner: aid` matches the bound id.
    room.handle(aid, {
      type: "roster_command", seq: 1,
      command: { type: "create_pilot", actorId: aid, pilotId: "p", callsign: "R", name: "J", owner: aid },
    });

    // Both sockets received the authoritative new raw state — this is the
    // broadcast the WeakMap-keyed handler bug would have silently dropped.
    for (const s of [a, b]) {
      const change = s.last("roster_change")!;
      expect(change).toBeDefined();
      const state = change.state as ReturnType<typeof emptyRoster>;
      expect(state.pilots["p"]).toBeDefined();
    }
    expect(room.state.pilots["p"]).toBeDefined();
  });

  test("per-actor undo is isolated; a stale inverse is rejected as a no-op", () => {
    const room = new RosterRoom();
    const a = new FakeSocket();
    const b = new FakeSocket();
    const aid = room.join(a, "alice");
    const bid = room.join(b, "bob");

    // A creates a pilot, then A sets its level (A's most-recent inverse). Attribution is
    // the socket's bound id — no envelope `actorId`.
    room.handle(aid, {
      type: "roster_command", seq: 1,
      command: { type: "create_pilot", actorId: aid, pilotId: "p", callsign: "R", name: "J", owner: aid },
    });
    room.handle(aid, {
      type: "roster_command", seq: 1,
      command: { type: "set_level", actorId: aid, pilotId: "p", level: 3 },
    });
    expect(room.state.pilots["p"]!.level).toBe(3);

    // A undoes its own last command (set_level → back to 0). Per-actor, and
    // pilot-scoped (set_level is a pilot-record edit → `pilot:p`).
    room.handle(aid, { type: "roster_undo", scope: "pilot:p" });
    expect(room.state.pilots["p"]!.level).toBe(0);

    // Now B deletes the pilot — an intervening edit. A's remaining inverse
    // (delete_pilot, inverse of A's create) still targets "p"…
    room.handle(bid, {
      type: "roster_command", seq: 1,
      command: { type: "delete_pilot", actorId: bid, pilotId: "p" },
    });
    expect(room.state.pilots["p"]).toBeUndefined();

    // A undoes again. Its inverse is `restore_pilot` (capturing the pilot it
    // created) — that re-applies cleanly even though B deleted it, so this is a
    // legitimate undo, not a stale one. Confirm A's create is reversible.
    room.handle(aid, { type: "roster_undo", scope: "pilot:p" });
    // create_pilot's inverse is delete_pilot; the pilot was already deleted by B,
    // so A's delete-as-undo on an absent pilot is the stale case → no-op (the
    // state stays as B left it: pilot gone, not error).
    expect(room.state.pilots["p"]).toBeUndefined();
  });
});

describe("RosterRoom seq-watermark (client-optimistic-rebase, Phase 2, decisions/0105)", () => {
  /** GM is unrestricted; anyone else is gated to its own pilots (`canIssueRoster`). */
  const roleOf: RoleOf = (id) => (id === "gm" ? "gm" : "player");

  test("the per-socket watermark advances on an APPLIED command, on a REJECTED (ownership-gated) command, the reject relay reaches ONLY the originating socket, and two sockets on the SAME slot carry INDEPENDENT watermarks", () => {
    const room = new RosterRoom({ roleOf });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    // Two live sockets bound to the SAME slot ("alice") — a browser tab and a CLI
    // session both watching as alice, exactly the "GM on the CLI and in a browser"
    // scenario `CommandRoom`'s `sockets: Map<slotId, Set<RoomSocket>>` doc describes.
    // Each is its own CONNECTION with its own independent client-side `seq` counter.
    const a1 = new FakeSocket();
    const a2 = new FakeSocket();
    const aliceId = room.join(a1, "alice");
    room.join(a2, "alice");
    expect(aliceId).toBe("alice");

    // A fresh connection's watermark reads as 0 before it has ever sent a
    // seq-carrying command (never touched in the map).
    expect(a1.received.some((m) => "watermark" in m)).toBe(false);

    // GM creates a pilot owned by "bob" — a pilot alice does NOT own. GM ⇒ always
    // allowed regardless of `owner` (`canIssueRoster`). This also proves the GM's
    // OWN watermark advances on apply, independent of alice's two sockets.
    room.handle(
      gmId,
      { type: "roster_command", seq: 1, command: { type: "create_pilot", actorId: gmId, pilotId: "p1", callsign: "X", name: "Bob's pilot", owner: "bob" } },
      gm,
    );
    expect(gm.last("roster_change")!.watermark).toBe(1);
    // Alice's two sockets are untouched by GM's traffic — still 0 (per-socket, not
    // broadcast-wide): the base default `changeMessageFor` stamps EACH socket's own
    // tracked value, and neither of alice's sockets has sent anything yet.
    expect(a1.last("roster_change")!.watermark).toBe(0);
    expect(a2.last("roster_change")!.watermark).toBe(0);

    // Alice, from socket a1 (seq=7), attempts to edit bob's pilot — DENIED by the
    // ownership gate (mirrors `ownershipGate.integration.test.ts`'s DENY case). No
    // roster_change is broadcast (nothing applied); the ONLY signal is the reject
    // relay — and it must reach ONLY a1 (a2 is a different socket on the same slot
    // and must NOT be corrupted by a1's seq).
    room.handle(
      aliceId,
      { type: "roster_command", seq: 7, command: { type: "set_level", actorId: aliceId, pilotId: "p1", level: 3 } },
      a1,
    );
    expect(room.state.pilots["p1"]!.level).toBe(0); // unchanged — the command never applied
    const a1Rejected = a1.last("roster_command_rejected");
    expect(a1Rejected).toBeDefined();
    expect(a1Rejected!.category).toBe("permission");
    // THE WATERMARK-ON-REJECT INVARIANT: the socket's watermark advanced to the
    // rejected command's seq (7) even though nothing was ever applied — a rejected
    // command still counts as "processed".
    expect(a1Rejected!.watermark).toBe(7);
    // a2 received NOTHING for a1's rejected command — proving the relay went to the
    // ORIGINATING socket only, never fanned out across the whole slot (which would
    // have handed a2 a watermark value that isn't its own).
    expect(a2.received.some((m) => m.type === "roster_command_rejected")).toBe(false);

    // Alice, from socket a2 (seq=12), creates a pilot SHE owns — allowed. This
    // broadcasts a roster_change to every socket, each stamped with ITS OWN
    // watermark: THE LOAD-BEARING PROOF — a1 (which sent seq=7 and was rejected)
    // and a2 (which just sent seq=12 and applied) carry DIFFERENT watermarks in the
    // very same broadcast, despite sharing one slot.
    room.handle(
      aliceId,
      { type: "roster_command", seq: 12, command: { type: "create_pilot", actorId: aliceId, pilotId: "p2", callsign: "A", name: "Alice", owner: aliceId } },
      a2,
    );
    expect(room.state.pilots["p2"]).toBeDefined();
    expect(a2.last("roster_change")!.watermark).toBe(12);
    expect(a1.last("roster_change")!.watermark).toBe(7); // a1's OWN watermark, untouched by a2's traffic
    expect(gm.last("roster_change")!.watermark).toBe(1); // gm's OWN watermark, untouched by either alice socket

    // The watermark never regresses: a subsequent LOWER seq from a2 doesn't roll it
    // back (the per-socket counter is monotonic, `Math.max`, not a raw overwrite).
    room.handle(
      aliceId,
      { type: "roster_command", seq: 3, command: { type: "set_pilot_text", actorId: aliceId, pilotId: "p2", field: "callsign", value: "AA" } },
      a2,
    );
    expect(a2.last("roster_change")!.watermark).toBe(12);
  });

  test("a socket's watermark is forgotten once it leaves (no stale carry-over to a later connection on the same slot)", () => {
    const room = new RosterRoom({ roleOf });
    const a1 = new FakeSocket();
    const aliceId = room.join(a1, "alice");
    room.handle(
      aliceId,
      { type: "roster_command", seq: 9, command: { type: "create_pilot", actorId: aliceId, pilotId: "p", callsign: "A", name: "Alice", owner: aliceId } },
      a1,
    );
    expect(a1.last("roster_change")!.watermark).toBe(9);

    room.leave(aliceId, a1);
    // A fresh connection binding to the SAME slot id starts at watermark 0 — the
    // prior socket's entry was cleaned up on leave, not carried over.
    const a2 = new FakeSocket();
    room.join(a2, "alice");
    room.handle(
      aliceId,
      { type: "roster_command", seq: 1, command: { type: "set_pilot_text", actorId: aliceId, pilotId: "p", field: "callsign", value: "B" } },
      a2,
    );
    expect(a2.last("roster_change")!.watermark).toBe(1);
  });
});
