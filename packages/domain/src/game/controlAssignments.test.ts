/**
 * The pure half of the slot-removal orphan sweep.
 *
 * These cover the transform only (what a removal captures, and what it writes). The
 * proof that a real removal actually reaches them — through `GameRoom`, its injected
 * control-assignment I/O, and the encounter rooms — is the driver-tier integration test
 * `backend/src/slotRemovalOrphanSweep.integration.test.ts`; the sweep cannot be proven
 * here, because `GameState` holds no combatants at all.
 */
import { describe, expect, test } from "bun:test";
import type { Combatant, EncounterState } from "../encounter/types";
import { emptyEncounter } from "../encounter/migrate";
import { captureControlAssignments, sweptControlAssignments, assignmentsByEncounter } from "./controlAssignments";
import { applyGame } from "./reducer";
import type { GameState, Slot } from "./types";

function unit(id: string, controllerSlotId: string | null, coControllerSlotIds?: string[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1,
      attackBonus: 0, allegiance: "pc", weapons: [],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
    controllerSlotId,
    ...(coControllerSlotIds === undefined ? {} : { coControllerSlotIds }),
  };
}

/** The same unit with a visibility grant on it (`decisions/0179`) — a wrapper rather than a
 * fourth parameter, which the repo's `max-params-3` lint gate rejects. */
function seenBy(c: Combatant, visibilityGrantSlotIds: string[]): Combatant {
  return { ...c, visibilityGrantSlotIds };
}

function stateWith(...combatants: Combatant[]): EncounterState {
  return {
    ...emptyEncounter("e", "Test", "2d-square"),
    combatants: Object.fromEntries(combatants.map((c) => [c.id, c])),
  };
}

describe("captureControlAssignments", () => {
  test("catches a slot in ANY of the three fields — owner of record, co-list, view list", () => {
    // Both grant halves in ONE test, deliberately (the discipline Phase B set for the
    // scalar-vs-co-list pair, now extended to the view list by `decisions/0179`): a sweep
    // that handles only two of the three fields passes a test that only exercises two.
    const state = stateWith(
      unit("owned", "alice"),
      unit("codriven", "bob", ["alice", "carol"]),
      seenBy(unit("viewed", "bob", ["carol"]), ["alice"]),
      seenBy(unit("unrelated", "bob", ["carol"]), ["dave"]),
      unit("gm-owned", null),
    );
    expect(captureControlAssignments("enc", state, "alice")).toEqual([
      { encounterId: "enc", combatantId: "owned", controllerSlotId: "alice", coControllerSlotIds: [], visibilityGrantSlotIds: [] },
      { encounterId: "enc", combatantId: "codriven", controllerSlotId: "bob", coControllerSlotIds: ["alice", "carol"], visibilityGrantSlotIds: [] },
      { encounterId: "enc", combatantId: "viewed", controllerSlotId: "bob", coControllerSlotIds: ["carol"], visibilityGrantSlotIds: ["alice"] },
    ]);
  });

  test("canonicalizes a never-set controller to null and never-set grant lists to []", () => {
    // `unit("codriven", …)` below has no `coControllerSlotIds` key at all, and the
    // captured payload has to be a TOTAL description of the prior value (a restore
    // writes it back wholesale), not a patch that leaves absent fields ambiguous.
    const state = stateWith(unit("codriven", null, ["alice"]), unit("owned", "alice"));
    const captured = captureControlAssignments("enc", state, "alice");
    expect(captured.find((a) => a.combatantId === "owned")).toEqual({
      encounterId: "enc",
      combatantId: "owned",
      controllerSlotId: "alice",
      coControllerSlotIds: [],
      visibilityGrantSlotIds: [],
    });
    expect(captured.find((a) => a.combatantId === "codriven")?.controllerSlotId).toBeNull();
  });

  test("a slot that controls nothing captures nothing", () => {
    expect(
      captureControlAssignments("enc", stateWith(seenBy(unit("owned", "bob", ["carol"]), ["dave"])), "alice"),
    ).toEqual([]);
  });
});

describe("sweptControlAssignments", () => {
  test("nulls the scalar owner and FILTERS both grant lists — two shapes, three fields", () => {
    const captured = [
      { encounterId: "enc", combatantId: "owned", controllerSlotId: "alice", coControllerSlotIds: [], visibilityGrantSlotIds: [] },
      { encounterId: "enc", combatantId: "codriven", controllerSlotId: "bob", coControllerSlotIds: ["alice", "carol"], visibilityGrantSlotIds: ["alice", "dave"] },
    ];
    expect(sweptControlAssignments(captured, "alice")).toEqual([
      { encounterId: "enc", combatantId: "owned", controllerSlotId: null, coControllerSlotIds: [], visibilityGrantSlotIds: [] },
      { encounterId: "enc", combatantId: "codriven", controllerSlotId: "bob", coControllerSlotIds: ["carol"], visibilityGrantSlotIds: ["dave"] },
    ]);
  });

  test("leaves another slot's ownership and the surviving co-drivers alone", () => {
    // The load-bearing negative: a sweep is scoped to the removed slot, not a blanket
    // clear of every unit it happened to be listed on beside someone else.
    const swept = sweptControlAssignments(
      [{ encounterId: "enc", combatantId: "c", controllerSlotId: "bob", coControllerSlotIds: ["alice", "carol"], visibilityGrantSlotIds: ["alice", "carol"] }],
      "alice",
    );
    expect(swept[0]!.controllerSlotId).toBe("bob");
    expect(swept[0]!.coControllerSlotIds).toEqual(["carol"]);
    expect(swept[0]!.visibilityGrantSlotIds).toEqual(["carol"]);
  });

  test("does not mutate the captured payload it derives from (the inverse still holds it)", () => {
    const captured = [
      { encounterId: "enc", combatantId: "c", controllerSlotId: "alice", coControllerSlotIds: ["alice", "bob"], visibilityGrantSlotIds: ["alice", "bob"] },
    ];
    sweptControlAssignments(captured, "alice");
    expect(captured[0]!.controllerSlotId).toBe("alice");
    expect(captured[0]!.coControllerSlotIds).toEqual(["alice", "bob"]);
    expect(captured[0]!.visibilityGrantSlotIds).toEqual(["alice", "bob"]);
  });
});

describe("assignmentsByEncounter", () => {
  test("groups by room, preserving order within each", () => {
    const grouped = assignmentsByEncounter([
      { encounterId: "a", combatantId: "1", controllerSlotId: null, coControllerSlotIds: [], visibilityGrantSlotIds: [] },
      { encounterId: "b", combatantId: "2", controllerSlotId: null, coControllerSlotIds: [], visibilityGrantSlotIds: [] },
      { encounterId: "a", combatantId: "3", controllerSlotId: null, coControllerSlotIds: [], visibilityGrantSlotIds: [] },
    ]);
    expect([...grouped.keys()]).toEqual(["a", "b"]);
    expect(grouped.get("a")!.map((a) => a.combatantId)).toEqual(["1", "3"]);
  });
});

// ── the intent boundary ──────────────────────────────────────────────────────────

const slot = (id: string, role: "gm" | "player"): Slot => ({
  id,
  name: id,
  role,
  viewState: { activeBanner: null },
});

const gameWith = (...slots: Slot[]): GameState => ({
  schemaVersion: 1,
  id: "g",
  name: "G",
  passwordHash: null,
  tableScene: { kind: "narrative" },
  savedRulings: {},
  backdrop: null,
  slots: Object.fromEntries(slots.map((s) => [s.id, s])),
});

describe("the sweep's intent boundary (B.3)", () => {
  test("remove_slot fires slot_removed; the inverse carries the captured payload through", () => {
    const captured = [
      { encounterId: "e", combatantId: "c", controllerSlotId: "alice", coControllerSlotIds: [], visibilityGrantSlotIds: [] },
    ];
    const r = applyGame(
      gameWith(slot("gm", "gm"), slot("alice", "player")),
      { type: "remove_slot", actorId: "gm", slotId: "alice", capturedControl: captured },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.events).toContainEqual({ type: "slot_removed", slotId: "alice" });
    expect(r.value.inverse).toEqual({
      type: "restore_slot",
      actorId: "gm",
      slot: slot("alice", "player"),
      capturedControl: captured,
    });
  });

  test("restore_slot fires slot_restored carrying the payload, and re-inverts to a removal that still holds it", () => {
    const captured = [
      { encounterId: "e", combatantId: "c", controllerSlotId: "alice", coControllerSlotIds: ["bob"], visibilityGrantSlotIds: ["bob"] },
    ];
    const r = applyGame(
      gameWith(slot("gm", "gm")),
      { type: "restore_slot", actorId: "gm", slot: slot("alice", "player"), capturedControl: captured },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.events).toContainEqual({ type: "slot_restored", slotId: "alice", captured });
    // Redo must re-sweep with the same payload in hand, or a second undo would restore
    // nothing — this is what keeps repeated undo/redo from drifting.
    expect(r.value.inverse).toEqual({
      type: "remove_slot",
      actorId: "gm",
      slotId: "alice",
      capturedControl: captured,
    });
  });

  test("a reducer-built remove_slot (define_slot's inverse) carries no payload, and says so by omission", () => {
    const r = applyGame(gameWith(slot("gm", "gm")), { type: "define_slot", actorId: "gm", slotId: "z", name: "Z", role: "player" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.inverse).toEqual({ type: "remove_slot", actorId: "gm", slotId: "z" });
  });

  test("reset_world wipes every non-GM slot WITHOUT firing slot_removed — a reset is not an eviction", () => {
    // The same "same absence, different intent" line drawn for connection eviction. If
    // this ever starts firing, a routine reset-and-reseed would sweep control assignments
    // off units in rooms it is about to restore.
    const r = applyGame(
      gameWith(slot("gm", "gm"), slot("alice", "player")),
      { type: "reset_world", actorId: "gm", captured: { roster: { schemaVersion: 6, pilots: {} } as never, rooms: {} } },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.state.slots.alice).toBeUndefined();
    expect(r.value.events.some((e) => e.type === "slot_removed")).toBe(false);
  });
});
