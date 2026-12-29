/**
 * Pins the write-safety claim the retained board depends on: EVERY command-issuing path on
 * {@link RemoteEncounterController} rejects/no-ops before that specific controller instance has
 * welcomed, independent of any UI-level `disabled`/`toolsDisabled` prop. `useRoomController` keeps
 * `CombatApp` mounted across a reconnect, and a reconnect swaps in a FRESH, unwelcomed controller
 * (see `useRoomController.ts`'s connect effect) — so every write affordance the user can still see
 * and click during that window routes through one of these methods. If any were unguarded, a stale
 * click during a drop would either throw or silently corrupt local state.
 *
 * `dispatch`/`undo`/`redo` come from the shared `RemoteController` base (safe by construction —
 * `who === undefined` / `this.you === null` — but pinned here against the real encounter subclass);
 * `sendIntent`/`dispatchMove`/`sendPing`/`sendCursor`/`sendMovePreview`/`answerPrompt`/
 * `answerPromptDirection` are the encounter-specific fire-and-forget intents `CombatApp.tsx` calls
 * directly.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { decode, type EncounterClientMessage, type EncounterWelcomeMessage, type Participant } from "@lancer-vtt/shared";
import { RemoteEncounterController, type EncounterConnection } from "./remoteEncounterController";

function mech(id: string, name: string, maxHp = 10): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: maxHp, heat: 0 },
    statuses: [],
  };
}

/** A fake connection that records everything sent (decoded) and never opens a real socket. */
function fakeConn(): { conn: EncounterConnection; sent: EncounterClientMessage[] } {
  const sent: EncounterClientMessage[] = [];
  return {
    sent,
    conn: {
      send: (data) => sent.push(decode<EncounterClientMessage>(data)),
      close: () => {},
      token: "test-token",
    },
  };
}

const YOU: Participant = { id: "actor-1", name: "Tester" };

function welcome(state: EncounterState, encounterId = "enc-1"): EncounterWelcomeMessage {
  return { type: "encounter_welcome", protocol: 1, you: YOU, encounterId, state, packs: [{ id: "core", version: "1" }] };
}

/** A seeded encounter with one mech, so `sendIntent`-shaped calls target a real id. */
function seededState(): EncounterState {
  const s = emptyEncounter("enc-1", "Fight");
  return { ...s, combatants: { atk: mech("atk", "Attacker") } };
}

describe("RemoteEncounterController — every write path rejects before THIS instance has welcomed (Phase 1.3)", () => {
  test("dispatch returns err(notConnectedError), never sends, never applies", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    expect(c.connected).toBe(false);

    const result = c.dispatch({ type: "add_combatant", actorId: "atk", combatant: mech("x", "X") });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("encounter room not connected");
    expect(sent).toEqual([]); // nothing reached the wire
  });

  test("sendIntent is a false no-op — never reaches the wire", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);

    expect(c.sendIntent({ type: "request_attack", attacker: "atk", target: { kind: "unit", id: "foe" }, accuracy: 1 })).toBe(false);
    expect(sent).toEqual([]);
  });

  test("dispatchMove returns err, never sends", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn, seededState());

    const result = c.dispatchMove("atk", squareCell(1, 1));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("encounter room not connected");
    expect(sent).toEqual([]);
  });

  test("sendPing / sendCursor / sendMovePreview are all false no-ops — never reach the wire", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);

    expect(c.sendPing({ x: 0, y: 0 })).toBe(false); // world px, not a `Cell` — sendPing/sendCursor take raw points
    expect(c.sendCursor({ x: 0, y: 0 })).toBe(false);
    expect(c.sendMovePreview({ cells: ["0,0"] })).toBe(false);
    expect(sent).toEqual([]);
  });

  test("answerPrompt / answerPromptDirection are false no-ops with no held prompt (the pre-welcome shape)", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);

    expect(c.answerPrompt("some-option")).toBe(false);
    expect(c.answerPromptDirection(squareCell(0, 0))).toBe(false);
    expect(sent).toEqual([]);
  });

  test("undo / redo are false no-ops — never reach the wire", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);

    expect(c.undo()).toBe(false);
    expect(c.redo()).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("RemoteEncounterController — the exact reconnect shape: a FRESH controller stays write-safe even though a PRIOR instance was fully connected (Phase 1.3)", () => {
  // `useRoomController`'s retention keeps the caller's surface mounted, still rendering write
  // affordances (buttons, keyboard shortcuts) through a drop, backed by `encounter.controller` —
  // which, the moment the reconnect effect fires, is a BRAND NEW controller instance, not the old
  // connected one. Simulate exactly that: weld one controller to `connected`, then build a second,
  // fresh instance (mirroring `useRoomController`'s `factory()` call on reconnect) and prove every
  // write path on the fresh one still rejects — a stale click reaching
  // `encounter.dispatch`/`sendIntent`/etc. during the gap between a drop and the new welcome must
  // be safe by construction, not by luck.
  test("dispatch/sendIntent/undo/redo on the FRESH post-reconnect controller all reject, independent of the old instance's state", () => {
    const first = fakeConn();
    const old = new RemoteEncounterController("enc-1", first.conn, seededState());
    old.handle(welcome(seededState()));
    expect(old.connected).toBe(true);
    // The OLD, now-stale instance still reports available undo if the server had pushed one —
    // simulate that so this test can't accidentally pass just because nothing was ever undoable.
    old.handle({ type: "undo_state", canUndo: true, canRedo: false, undoLabel: "Move", redoLabel: null } as never);
    expect(old.undoState().canUndo).toBe(true);

    // The reconnect swap: a SECOND, independent controller instance for the SAME room — exactly
    // what `useRoomController`'s connect effect builds on every reconnect (never the same object).
    const fresh = fakeConn();
    const c = new RemoteEncounterController("enc-1", fresh.conn);
    expect(c.connected).toBe(false);
    expect(c.actorId).toBeNull();
    // The fresh instance's OWN undo/redo availability starts EMPTY — it has never received an
    // `undo_state` push, regardless of what the old (now-superseded) instance last reported. This
    // is what makes `CombatApp.tsx`'s `doUndo`'s `if (!undoState.canUndo) return;` guard safe even
    // though the reassignment that makes `doUndo` reachable no longer depends on the loading gate.
    expect(c.undoState().canUndo).toBe(false);

    const dispatchResult = c.dispatch({ type: "add_combatant", actorId: "atk", combatant: mech("y", "Y") });
    expect(dispatchResult.ok).toBe(false);
    expect(c.sendIntent({ type: "request_attack", attacker: "atk", target: { kind: "unit", id: "foe" }, accuracy: 1 })).toBe(false);
    expect(c.undo()).toBe(false);
    expect(c.redo()).toBe(false);
    expect(fresh.sent).toEqual([]); // nothing from any of the above reached the fresh socket
  });
});
