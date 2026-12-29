/**
 * Regression guard for the undo-state ↔ React re-render bug the browser driver
 * surfaced (browser-driver project).
 *
 * The React adapter (`useRoomController` → `useSyncExternalStore`) re-renders only
 * when `controller.getSnapshot()` returns a NEW reference. Undo availability
 * (`undo_/undoState()`) lives OUTSIDE that snapshot object, so an `undo_state`
 * message (which the room sends as a *separate* frame after a `*_change`) used to
 * fire only a bare `notify()` — the snapshot reference was unchanged, React bailed,
 * and the Undo/Redo buttons never reflected the new availability. In the browser the
 * edit-view "Undo" button stayed disabled after a real allocation.
 *
 * The fix: handling `undo_state` republishes a fresh snapshot. This test pins it —
 * an `undo_state` message must (a) update `undoState()` AND (b) hand back a new
 * `getSnapshot()` reference so the external store re-renders.
 */
import { describe, expect, test } from "bun:test";
import { encode } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { emptyRoster } from "@lancer-vtt/domain";
import { RemoteRosterController, type RosterConnection } from "./remoteRosterController";

function fakeConn(): RosterConnection {
  return { send: () => {}, close: () => {}, token: "tok" };
}

const welcome = encode({
  type: "roster_welcome",
  protocol: 1,
  you: { id: "pilot-1", name: "Pilot One" },
  state: emptyRoster(),
  packs: [],
});

const undoState = (canUndo: boolean) =>
  encode({ type: "undo_state", canUndo, canRedo: false, undoLabel: canUndo ? "set_mech_skill" : null, redoLabel: null });

describe("undo_state re-renders the external store (regression)", () => {
  test("an undo_state message updates undoState AND swaps the snapshot reference", () => {
    const controller = new RemoteRosterController(loadCoreCompendium(), fakeConn());
    controller.onMessage(welcome);

    // Before: nothing to undo, and a stable snapshot reference between idle reads.
    expect(controller.undoState().canUndo).toBe(false);
    const snapBefore = controller.getSnapshot();
    expect(controller.getSnapshot()).toBe(snapBefore); // stable when nothing changed

    // A subscriber must be notified when undo-state arrives.
    let notified = 0;
    controller.subscribe(() => notified++);

    controller.onMessage(undoState(true));

    // (a) the availability updated…
    expect(controller.undoState().canUndo).toBe(true);
    // (b) …AND the snapshot reference changed, so useSyncExternalStore re-renders.
    expect(controller.getSnapshot()).not.toBe(snapBefore);
    expect(notified).toBeGreaterThan(0);
  });
});
