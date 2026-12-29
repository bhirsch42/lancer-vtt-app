import { describe, expect, test } from "bun:test";
import type { Command, PresenceState } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { PresenceHistory } from "./history";

const seed = (): PresenceState => ({
  participants: [
    { id: "1", name: "Pilot-1" },
    { id: "2", name: "Pilot-2" },
  ],
});

const rename = (actorId: string, name: string): Command => ({
  type: "set_name",
  actorId,
  name,
});

// The actor *issuing* the command. In these tests we keep it equal to the
// renamed participant's id (a participant renaming itself), but the issuing
// actor is what undo is keyed by — see the per-actor isolation suite below.
const GM = "gm";

describe("PresenceHistory: undo/redo", () => {
  test("undo restores the prior state; redo re-applies", () => {
    const h = new PresenceHistory(seed());
    h.applyCommand(rename("1", "Sherman"), GM);
    expect(h.state.participants[0]!.name).toBe("Sherman");

    h.undo(GM);
    expect(h.state.participants[0]!.name).toBe("Pilot-1");

    h.redo(GM);
    expect(h.state.participants[0]!.name).toBe("Sherman");
  });

  test("undo/redo broadcast the same presence events as a forward command", () => {
    const h = new PresenceHistory(seed());
    const fwd = unwrap(h.applyCommand(rename("1", "Sherman"), GM));
    expect(fwd).toEqual([
      { type: "presence", participants: h.state.participants },
    ]);

    const undoEvents = unwrap(h.undo(GM));
    expect(undoEvents).toEqual([
      { type: "presence", participants: h.state.participants },
    ]);
    expect(h.state.participants[0]!.name).toBe("Pilot-1");

    const redoEvents = unwrap(h.redo(GM));
    expect(redoEvents).toEqual([
      { type: "presence", participants: h.state.participants },
    ]);
    expect(h.state.participants[0]!.name).toBe("Sherman");
  });

  test("undo of a batch reverts all children as one unit", () => {
    const h = new PresenceHistory(seed());
    const batch: Command = {
      type: "batch",
      commands: [rename("1", "Alpha"), rename("2", "Bravo")],
    };
    h.applyCommand(batch, GM);
    expect(h.state.participants).toEqual([
      { id: "1", name: "Alpha" },
      { id: "2", name: "Bravo" },
    ]);

    h.undo(GM);
    expect(h.state.participants).toEqual([
      { id: "1", name: "Pilot-1" },
      { id: "2", name: "Pilot-2" },
    ]);

    h.redo(GM);
    expect(h.state.participants).toEqual([
      { id: "1", name: "Alpha" },
      { id: "2", name: "Bravo" },
    ]);
  });

  test("a no-op undo/redo (empty stack) returns no events and changes nothing", () => {
    const h = new PresenceHistory(seed());
    expect(unwrap(h.undo(GM))).toEqual([]);
    expect(unwrap(h.redo(GM))).toEqual([]);
    expect(h.state).toEqual(seed());
  });

  test("a new command after an undo discards the redo future", () => {
    const h = new PresenceHistory(seed());
    h.applyCommand(rename("1", "Sherman"), GM);
    h.undo(GM);
    expect(h.undoState(GM).canRedo).toBe(true);

    h.applyCommand(rename("2", "Lee"), GM); // branches off → clears redo
    expect(h.undoState(GM).canRedo).toBe(false);
    expect(unwrap(h.redo(GM))).toEqual([]);
    expect(h.state.participants).toEqual([
      { id: "1", name: "Pilot-1" },
      { id: "2", name: "Lee" },
    ]);
  });
});

describe("PresenceHistory: availability flags", () => {
  test("a fresh session can neither undo nor redo", () => {
    const h = new PresenceHistory(seed());
    expect(h.undoState(GM)).toEqual({
      canUndo: false,
      canRedo: false,
      undoLabel: null,
      redoLabel: null,
    });
  });

  test("flags and labels flip across stack boundaries", () => {
    const h = new PresenceHistory(seed());

    h.applyCommand(rename("1", "Sherman"), GM);
    expect(h.undoState(GM)).toEqual({
      canUndo: true,
      canRedo: false,
      undoLabel: "set_name",
      redoLabel: null,
    });

    h.undo(GM);
    expect(h.undoState(GM)).toEqual({
      canUndo: false,
      canRedo: true,
      undoLabel: null,
      redoLabel: "set_name",
    });

    h.redo(GM);
    expect(h.undoState(GM)).toEqual({
      canUndo: true,
      canRedo: false,
      undoLabel: "set_name",
      redoLabel: null,
    });
  });

  test("a rejected command leaves state and history untouched", () => {
    const h = new PresenceHistory(seed());
    expect(() => unwrap(h.applyCommand(rename("999", "Nobody"), GM))).toThrow();
    expect(h.state).toEqual(seed());
    expect(h.undoState(GM).canUndo).toBe(false);
  });
});

describe("PresenceHistory: per-actor undo isolation", () => {
  const A = "actor-A";
  const B = "actor-B";

  test("an actor's undo touches only its own last command", () => {
    const h = new PresenceHistory(seed());
    h.applyCommand(rename("1", "Sherman"), A);
    h.applyCommand(rename("2", "Lee"), B);

    h.undo(A);
    expect(h.state.participants).toEqual([
      { id: "1", name: "Pilot-1" }, // A's edit reversed
      { id: "2", name: "Lee" }, // B's edit untouched
    ]);

    expect(h.undoState(A).canUndo).toBe(false);
    expect(h.undoState(B).canUndo).toBe(true);
    expect(h.undoState(B).undoLabel).toBe("set_name");
  });

  test("each actor's redo future is independent of the other's commands", () => {
    const h = new PresenceHistory(seed());
    h.applyCommand(rename("1", "Sherman"), A);
    h.undo(A);

    // B issuing a fresh command must NOT clear A's redo future.
    h.applyCommand(rename("2", "Lee"), B);
    expect(h.undoState(A).canRedo).toBe(true);

    h.redo(A);
    expect(h.state.participants[0]!.name).toBe("Sherman");
  });

  test("a stale inverse (invalidated by an intervening edit) is rejected as a no-op, not rebased", () => {
    const h = new PresenceHistory(seed());
    h.applyCommand(rename("1", "Sherman"), A);
    // B then renames the SAME participant 1 → "Patton" (last-write-wins).
    h.applyCommand(rename("1", "Patton"), B);

    // A's stored inverse would restore participant 1 to "Pilot-1" — but A's
    // edit was overwritten by B. The inverse still *applies* here (set_name to
    // any extant participant succeeds), so to force a true invalidation we
    // target an actor whose participant has since left. Simulate that by
    // dropping participant 1 from state (a leave), then A undoes.
    h.state = {
      participants: h.state.participants.filter((p) => p.id !== "1"),
    };

    // A's inverse targets the now-departed participant 1 → reducer throws →
    // rejected as a no-op (not rebased). State and B's stack are untouched.
    const before = h.state;
    expect(unwrap(h.undo(A))).toEqual([]);
    expect(h.state).toEqual(before);
    // The stale inverse was discarded: A has nothing left to undo.
    expect(h.undoState(A).canUndo).toBe(false);
  });
});
