/**
 * Unit tests for {@link commandLabel} — the pure, **server-side** prettifier behind the chat &
 * activity feed's command lines. It maps a reified encounter command to a human label + a short
 * detail breadcrumb, resolving combatant ids to names through the caller's `nameOf`. Batches
 * (tile strokes / wall runs) summarise from their children. Pure decision — no server, no socket.
 */
import { describe, expect, test } from "bun:test";
import type { EncounterCommand } from "@lancer-vtt/domain";
import { partialCombatant } from "@lancer-vtt/domain/testing";
import { commandLabel } from "./commandLabel";

const nameOf = (id: string) => (id === "c1" ? "Everest One" : id);

/** A minimal placed combatant for `add_combatant` (only `name` is read by the label). */
function combatant(name: string) {
  return partialCombatant({ id: "c1", name });
}

describe("commandLabel", () => {
  test("names the unit on add / remove", () => {
    expect(commandLabel({ type: "add_combatant", actorId: "gm", combatant: combatant("Raptor") }, nameOf)).toEqual({
      label: "Deployed unit",
      detail: "Raptor",
    });
    expect(commandLabel({ type: "remove_combatant", actorId: "gm", combatantId: "c1" }, nameOf)).toEqual({
      label: "Removed unit",
      detail: "Everest One",
    });
  });

  test("renders the board dimensions for a resize", () => {
    expect(commandLabel({ type: "resize_grid", actorId: "gm", width: 12, height: 8 }, nameOf)).toEqual({
      label: "Resized board",
      detail: "12×8",
    });
  });

  test("renders a track set with the target value", () => {
    expect(commandLabel({ type: "set_hp", actorId: "gm", combatantId: "c1", hp: 7 }, nameOf)).toEqual({
      label: "Set HP",
      detail: "Everest One → 7",
    });
  });

  test("summarises a tile-stroke batch by cell count", () => {
    const batch: EncounterCommand = {
      type: "batch",
      commands: [
        { type: "set_terrain", actorId: "gm", cell: { grid: "square", x: 0, y: 0 }, terrain: { tile: "open-ground" } },
        { type: "set_terrain", actorId: "gm", cell: { grid: "square", x: 1, y: 0 }, terrain: { tile: "open-ground" } },
      ],
    };
    expect(commandLabel(batch, nameOf)).toEqual({ label: "Painted terrain", detail: "2 cells" });
  });

  test("summarises a wall-run batch by edge count (singular)", () => {
    const batch: EncounterCommand = {
      type: "batch",
      commands: [
        { type: "set_edge", actorId: "gm", a: { grid: "square", x: 0, y: 0 }, b: { grid: "square", x: 0, y: 1 }, edge: {} },
      ],
    };
    expect(commandLabel(batch, nameOf)).toEqual({ label: "Edited walls", detail: "1 edge" });
  });

  test("labels turn-flow commands (`decisions/0034`)", () => {
    expect(commandLabel({ type: "end_round", actorId: "gm" }, nameOf)).toEqual({ label: "Ended round" });
    expect(commandLabel({ type: "activate_unit", actorId: "gm", combatantId: "c1" }, nameOf)).toEqual({ label: "Activated unit", detail: "Everest One" });
    expect(commandLabel({ type: "end_turn", actorId: "gm", combatantId: "c1" }, nameOf)).toEqual({ label: "Ended turn", detail: "Everest One" });
  });

  /**
   * `set_controller` carries three distinct GM gestures (`decisions/0179`), so one label for
   * all three would report "Reassigned controller" in the feed every time a GM merely let a
   * player peek at a unit. See the switch case for why "did the owner change?" is not
   * answerable from the command alone, and for the both-lists precedence.
   */
  test("set_controller is FIELD-AWARE: re-home vs control grant vs visibility grant", () => {
    const base = { type: "set_controller", actorId: "gm", combatantId: "c1" } as const;
    // Neither list touched ⇒ the re-home, and only the re-home.
    expect(commandLabel({ ...base, controllerSlotId: "alice" }, nameOf)).toEqual({
      label: "Reassigned controller",
      detail: "Everest One → alice",
    });
    expect(commandLabel({ ...base, controllerSlotId: null }, nameOf)).toEqual({
      label: "Reassigned controller",
      detail: "Everest One → GM",
    });
    // Co-list touched ⇒ a control grant, even though the owner rides along unchanged.
    expect(commandLabel({ ...base, controllerSlotId: null, coControllerSlotIds: ["alice", "bob"] }, nameOf)).toEqual({
      label: "Control grant",
      detail: "Everest One → ctrl alice, bob",
    });
    // View list alone ⇒ a visibility grant.
    expect(commandLabel({ ...base, controllerSlotId: null, visibilityGrantSlotIds: ["alice"] }, nameOf)).toEqual({
      label: "Visibility grant",
      detail: "Everest One → eyes alice",
    });
    // Both ⇒ the control grant wins the label; the detail keeps the EYES half visible.
    expect(
      commandLabel({ ...base, controllerSlotId: null, coControllerSlotIds: ["alice"], visibilityGrantSlotIds: ["alice"] }, nameOf),
    ).toEqual({ label: "Control grant", detail: "Everest One → ctrl alice · eyes alice" });
    // An explicit empty list is the revoke, and reads as "none" rather than an empty bracket.
    expect(commandLabel({ ...base, controllerSlotId: null, visibilityGrantSlotIds: [] }, nameOf)).toEqual({
      label: "Visibility grant",
      detail: "Everest One → eyes none",
    });
  });

  test("labels concealment toggles (fog-of-war v1, Decision 3)", () => {
    expect(commandLabel({ type: "set_concealed", actorId: "gm", combatantId: "c1", concealed: true }, nameOf)).toEqual({
      label: "Concealed unit",
      detail: "Everest One",
    });
    expect(commandLabel({ type: "set_concealed", actorId: "gm", combatantId: "c1", concealed: false }, nameOf)).toEqual({
      label: "Revealed unit",
      detail: "Everest One",
    });
  });
});
