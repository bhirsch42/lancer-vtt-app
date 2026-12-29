/**
 * `set_disclosure` / `set_hp_disclosure` tests. Covers both GM-only manual-tier commands: the
 * enum/boolean flip, the symmetric (self-restoring) inverse round-trip via the history, the
 * permission gate, and the enum guard (a bad disclosure level is rejected).
 *
 * Deliberately does NOT test any masking/redaction behavior — these prove only the
 * reducer/permissions/protocol seam.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter } from "./reducer";
import { canIssueEncounter } from "../permissions";
import { unwrap } from "@lancer-vtt/shared";
import { EncounterHistory } from "./history";
import { emptyEncounter } from "./migrate";
import { encounterShowEnemyHp, type Combatant, type EncounterState } from "./types";
import type { SetDisclosureCommand, SetHpDisclosureCommand } from "./commands";

const GM = "gm";
const PLAYER = "p-1";

function mech(id: string, controllerSlotId: string | null = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [],
      allegiance: "pc",
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    controllerSlotId,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  }
  return s;
}

function setDisclosure(id: string, disclosure?: "class" | "loadout" | "full"): SetDisclosureCommand {
  return { type: "set_disclosure", actorId: GM, combatantId: id, disclosure };
}

function setHpDisclosure(showEnemyHp: boolean): SetHpDisclosureCommand {
  return { type: "set_hp_disclosure", actorId: GM, showEnemyHp };
}

describe("set_disclosure — the enum flip", () => {
  test("a fresh combatant has no disclosure recorded (undefined, non-masking for now)", () => {
    const s = arena(mech("A"));
    expect(s.combatants.A!.disclosure).toBeUndefined();
  });

  test("setting a level writes Combatant.disclosure", () => {
    const s = arena(mech("A"));
    const { state } = unwrap(applyEncounter(s, setDisclosure("A", "loadout")));
    expect(state.combatants.A!.disclosure).toBe("loadout");
  });

  test("levels move freely between class/loadout/full (no forced monotonic order at the reducer)", () => {
    let s = arena(mech("A"));
    s = unwrap(applyEncounter(s, setDisclosure("A", "full"))).state;
    expect(s.combatants.A!.disclosure).toBe("full");
    s = unwrap(applyEncounter(s, setDisclosure("A", "class"))).state;
    expect(s.combatants.A!.disclosure).toBe("class");
  });

  test("unknown combatant id is rejected", () => {
    const s = arena(mech("A"));
    expect(() => unwrap(applyEncounter(s, setDisclosure("ZZZ", "full")))).toThrow();
  });

  test("enum guard: an unknown disclosure level is rejected", () => {
    const s = arena(mech("A"));
    const bad = { type: "set_disclosure", actorId: GM, combatantId: "A", disclosure: "omniscient" } as unknown as SetDisclosureCommand;
    expect(() => unwrap(applyEncounter(s, bad))).toThrow();
  });
});

describe("set_disclosure — self-restoring inverse round-trip", () => {
  test("apply → invert restores the prior value EXACTLY, including 'never set' (undefined)", () => {
    const s = arena(mech("A"));
    const forward = unwrap(applyEncounter(s, setDisclosure("A", "full")));
    expect(forward.inverse.type).toBe("set_disclosure");
    expect(forward.inverse).toEqual(setDisclosure("A", undefined));
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });

  test("a second change inverts back to the first level, not to undefined", () => {
    let s = arena(mech("A"));
    s = unwrap(applyEncounter(s, setDisclosure("A", "class"))).state;
    const forward = unwrap(applyEncounter(s, setDisclosure("A", "full")));
    expect(forward.inverse).toEqual(setDisclosure("A", "class"));
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });

  test("undo then redo round-trips both ways via the history", () => {
    const h = new EncounterHistory({ state: arena(mech("A")) });
    const before = h.state;
    h.applyCommand(setDisclosure("A", "full"), GM);
    expect(h.state.combatants.A!.disclosure).toBe("full");

    h.undo(GM);
    expect(h.state).toEqual(before);

    h.redo(GM);
    expect(h.state.combatants.A!.disclosure).toBe("full");
  });
});

describe("set_disclosure — GM-only at the permission gate", () => {
  test("a GM may issue it", () => {
    const s = arena(mech("A"));
    expect(canIssueEncounter({ command: setDisclosure("A", "full"), actorId: GM, role: "gm", state: s })).toBe(true);
  });

  test("a player is denied, even for a combatant it controls", () => {
    const s = arena(mech("A", PLAYER));
    expect(
      canIssueEncounter({ command: setDisclosure("A", "full"), actorId: PLAYER, role: "player", state: s }),
    ).toBe(false);
  });

  test("an actor with no slot (undefined role) is denied", () => {
    const s = arena(mech("A"));
    expect(
      canIssueEncounter({ command: setDisclosure("A", "full"), actorId: "stray", role: undefined, state: s }),
    ).toBe(false);
  });
});

describe("set_hp_disclosure — the boolean flip", () => {
  test("a fresh encounter defaults to hidden (showEnemyHp undefined/false)", () => {
    const s = arena(mech("A"));
    expect(s.showEnemyHp).toBeUndefined();
  });

  test("showing sets EncounterState.showEnemyHp", () => {
    const s = arena(mech("A"));
    const { state } = unwrap(applyEncounter(s, setHpDisclosure(true)));
    expect(state.showEnemyHp).toBe(true);
  });

  test("hiding clears it back to false", () => {
    let s = arena(mech("A"));
    s = unwrap(applyEncounter(s, setHpDisclosure(true))).state;
    const { state } = unwrap(applyEncounter(s, setHpDisclosure(false)));
    expect(state.showEnemyHp).toBe(false);
  });
});

describe("set_hp_disclosure — symmetric inverse round-trip", () => {
  // `showEnemyHp` is additive/optional (like `gridWidth`/`rooms`/…): an inverse that
  // restores it to explicit `false` where it was previously absent is semantically
  // identical (both read `false` via `encounterShowEnemyHp`) even though the raw state
  // isn't byte-for-byte — so these assert through the reader, not a deep-equal on
  // the whole state (unlike `set_disclosure`'s optional field, which DOES round-trip
  // byte-exactly because "never set" is representable directly).
  test("apply → invert restores the prior value EXACTLY", () => {
    const s = arena(mech("A"));
    const forward = unwrap(applyEncounter(s, setHpDisclosure(true)));
    expect(forward.inverse.type).toBe("set_hp_disclosure");
    expect(forward.inverse).toEqual(setHpDisclosure(false));
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(encounterShowEnemyHp(back.state)).toBe(encounterShowEnemyHp(s));
  });

  test("undo then redo round-trips both ways via the history", () => {
    const h = new EncounterHistory({ state: arena(mech("A")) });
    const beforeShowEnemyHp = encounterShowEnemyHp(h.state);
    h.applyCommand(setHpDisclosure(true), GM);
    expect(h.state.showEnemyHp).toBe(true);

    h.undo(GM);
    expect(encounterShowEnemyHp(h.state)).toBe(beforeShowEnemyHp);

    h.redo(GM);
    expect(h.state.showEnemyHp).toBe(true);
  });
});

describe("set_hp_disclosure — GM-only at the permission gate", () => {
  test("a GM may issue it", () => {
    const s = arena(mech("A"));
    expect(canIssueEncounter({ command: setHpDisclosure(true), actorId: GM, role: "gm", state: s })).toBe(true);
  });

  test("a player is denied", () => {
    const s = arena(mech("A", PLAYER));
    expect(
      canIssueEncounter({ command: setHpDisclosure(true), actorId: PLAYER, role: "player", state: s }),
    ).toBe(false);
  });

  test("an actor with no slot (undefined role) is denied", () => {
    const s = arena(mech("A"));
    expect(
      canIssueEncounter({ command: setHpDisclosure(true), actorId: "stray", role: undefined, state: s }),
    ).toBe(false);
  });
});
