import { describe, expect, test } from "bun:test";
import {
  hasInverseOnlyEncounterCommand,
  hasInverseOnlyGameCommand,
  hasInverseOnlyRosterCommand,
  isInverseOnlyEncounterCommand,
  isInverseOnlyGameCommand,
  isInverseOnlyRosterCommand,
} from "./inverseOnly";
import type { EncounterCommand } from "./encounter/commands";

describe("inverse-only tiers", () => {
  test("the named traps stay public", () => {
    expect(isInverseOnlyEncounterCommand("set_activation")).toBe(false);
    expect(isInverseOnlyEncounterCommand("drop_prepare")).toBe(false);
    expect(isInverseOnlyEncounterCommand("apply_resolved")).toBe(false);
    expect(isInverseOnlyRosterCommand("restore_destroyed_mech")).toBe(false);
  });

  test("a malformed wire type is not inverse-only (and never throws)", () => {
    expect(isInverseOnlyGameCommand("constructor" as never)).toBe(false);
    expect(isInverseOnlyGameCommand("nonsense" as never)).toBe(false);
  });

  test("the batch predicates recurse, including through nested batches", () => {
    const restorePos: EncounterCommand = { type: "restore_pos", actorId: "a", combatantId: "c", pos: null };
    const setHp: EncounterCommand = { type: "set_hp", actorId: "a", combatantId: "c", hp: 1 };
    expect(hasInverseOnlyEncounterCommand({ type: "batch", commands: [setHp] })).toBe(false);
    expect(
      hasInverseOnlyEncounterCommand({ type: "batch", commands: [setHp, { type: "batch", commands: [restorePos] }] }),
    ).toBe(true);
    expect(
      hasInverseOnlyRosterCommand({ type: "batch", commands: [{ type: "restore_pilot", actorId: "a", pilot: {} as never }] }),
    ).toBe(true);
    expect(
      hasInverseOnlyGameCommand({ type: "batch", commands: [{ type: "restore_saved_rulings", actorId: "a", savedRulings: {} }] }),
    ).toBe(true);
  });
});
