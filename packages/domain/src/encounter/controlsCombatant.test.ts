/**
 * Unit proof for {@link controlsCombatant} — the one exported "does slot S control combatant C?"
 * derivation every `=== actorId` control check goes through.
 *
 * The contract this pins: **a `null`/`undefined` slot controls nothing.** `controllerSlotId: null`
 * means GM-owned — the *absence* of a controlling slot, not a slot named "null" — so a viewer with
 * no slot identity must never match a GM-owned combatant here.
 */
import { describe, expect, test } from "bun:test";
import { controlsActivation, controlsCombatant, hasFullView, type Combatant } from "./types";

function combatant(controllerSlotId: Combatant["controllerSlotId"]): Pick<Combatant, "controllerSlotId"> {
  return { controllerSlotId };
}

describe("controlsCombatant — the one control predicate", () => {
  test("a slot controls the combatant its id is stamped on", () => {
    expect(controlsCombatant(combatant("alice"), "alice")).toBe(true);
  });

  test("a different slot does not", () => {
    expect(controlsCombatant(combatant("alice"), "bob")).toBe(false);
  });

  test("nobody controls a GM-owned combatant (controllerSlotId null)", () => {
    expect(controlsCombatant(combatant(null), "alice")).toBe(false);
  });

  test("nobody controls a combatant predating the field (controllerSlotId undefined)", () => {
    expect(controlsCombatant(combatant(undefined), "alice")).toBe(false);
  });

  // The contract every call site inherits, so none of them has to guard `viewerSlot !== null`
  // itself.
  test("a null slot controls nothing — NOT even a GM-owned combatant", () => {
    expect(controlsCombatant(combatant(null), null)).toBe(false);
    expect(controlsCombatant(combatant(undefined), null)).toBe(false);
    expect(controlsCombatant(combatant("alice"), null)).toBe(false);
  });

  test("an undefined slot controls nothing", () => {
    expect(controlsCombatant(combatant(null), undefined)).toBe(false);
    expect(controlsCombatant(combatant("alice"), undefined)).toBe(false);
  });

  // Callers that hold only an id (`permissions.ts`'s `controls`, `encounterRoom.ts`) do the map
  // lookup themselves and pass the miss straight through, so the predicate has to absorb it
  // rather than each of them guarding first.
  test("an id naming no combatant is controlled by nobody", () => {
    expect(controlsCombatant(undefined, "alice")).toBe(false);
    expect(controlsCombatant(undefined, null)).toBe(false);
  });
});

/**
 * Unit proof for {@link hasFullView} — the SIBLING predicate, and the one place the
 * decoupling `decisions/0179` ruled on is expressed as code: full-sheet visibility is the
 * owner of record OR a visibility grantee, and **never** a co-controller.
 *
 * The *consequences* of that split live in `projection.test.ts` (which units a granted viewer
 * actually sees); this file pins the predicate's own contract, including A.1's null rule.
 */
type ViewFields = Pick<Combatant, "controllerSlotId" | "coControllerSlotIds" | "visibilityGrantSlotIds">;

function viewable(fields: Partial<ViewFields>): ViewFields {
  return { controllerSlotId: null, ...fields };
}

describe("hasFullView — the one visibility predicate (decisions/0179)", () => {
  test("the owner of record sees, with no grant list at all", () => {
    expect(hasFullView(viewable({ controllerSlotId: "alice" }), "alice")).toBe(true);
  });

  test("a visibility grantee sees, without owning or controlling anything", () => {
    expect(hasFullView(viewable({ visibilityGrantSlotIds: ["alice"] }), "alice")).toBe(true);
  });

  /** THE decoupling contract. A co-controller is deliberately not a member. */
  test("a CO-CONTROLLER does not see — control is not visibility", () => {
    const c = viewable({ coControllerSlotIds: ["alice"] });
    expect(controlsCombatant(c, "alice")).toBe(true); // …they really do control it
    expect(hasFullView(c, "alice")).toBe(false);
  });

  test("a slot named in neither list does not see", () => {
    expect(hasFullView(viewable({ controllerSlotId: "alice", visibilityGrantSlotIds: ["bob"] }), "carol")).toBe(false);
  });

  // A.1's null contract, verbatim: `controllerSlotId: null` is the ABSENCE of a slot, so a
  // viewer with no slot identity must not match a GM-owned combatant.
  test("a null or undefined slot sees nothing, and an id naming no combatant is seen by nobody", () => {
    expect(hasFullView(viewable({}), null)).toBe(false);
    expect(hasFullView(viewable({}), undefined)).toBe(false);
    expect(hasFullView(viewable({ visibilityGrantSlotIds: ["alice"] }), null)).toBe(false);
    expect(hasFullView(undefined, "alice")).toBe(false);
  });

  test("a combatant predating the field is seen by its owner and nobody else", () => {
    expect(hasFullView({ controllerSlotId: "alice" } as ViewFields, "alice")).toBe(true);
    expect(hasFullView({ controllerSlotId: "alice" } as ViewFields, "bob")).toBe(false);
  });
});

describe("controlsActivation — who starts a ready unit's turn by acting through it (token-command-menu 2c)", () => {
  test("a controlling slot does, GM or not", () => {
    expect(controlsActivation(combatant("alice"), "alice", false)).toBe(true);
    expect(controlsActivation({ controllerSlotId: "gm", coControllerSlotIds: [] }, "gm", true)).toBe(true);
  });

  test("the GM does for every unit: GM-owned (controllerSlotId null or absent) and PC-owned (2026-09-28)", () => {
    expect(controlsActivation(combatant(null), "gm", true)).toBe(true);
    expect(controlsActivation(combatant(undefined), "gm", true)).toBe(true);
    expect(controlsActivation(combatant("alice"), "gm", true)).toBe(true);
  });

  test("a player does not for a unit it does not control, and no slot identity does nothing", () => {
    expect(controlsActivation(combatant(null), "alice", false)).toBe(false);
    expect(controlsActivation(combatant("bob"), "alice", false)).toBe(false);
    expect(controlsActivation(combatant(null), null, true)).toBe(false);
    expect(controlsActivation(undefined, "gm", true)).toBe(false);
  });
});
