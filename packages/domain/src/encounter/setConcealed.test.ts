/**
 * `set_concealed` tests.
 * Covers the GM-only manual-tier command: the boolean flip, its symmetric inverse
 * (undo/redo round-trip via the history), the permission gate, and the forward-log
 * audit breadcrumb (a plain manual entry — nothing to replay, unlike `edit_combatant_base`).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter } from "./reducer";
import { canIssueEncounter } from "../permissions";
import { unwrap } from "@lancer-vtt/shared";
import { EncounterHistory } from "./history";
import { emptyEncounter } from "./migrate";
import type { Combatant, EncounterState } from "./types";
import type { SetConcealedCommand } from "./commands";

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
    concealed: false,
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

function setConcealed(id: string, concealed: boolean): SetConcealedCommand {
  return { type: "set_concealed", actorId: GM, combatantId: id, concealed };
}

describe("set_concealed — the boolean flip", () => {
  test("concealing a combatant sets Combatant.concealed", () => {
    const s = arena(mech("A"));
    const { state } = unwrap(applyEncounter(s, setConcealed("A", true)));
    expect(state.combatants.A!.concealed).toBe(true);
  });

  test("unconcealing clears it back to false", () => {
    let s = arena(mech("A"));
    s = unwrap(applyEncounter(s, setConcealed("A", true))).state;
    const { state } = unwrap(applyEncounter(s, setConcealed("A", false)));
    expect(state.combatants.A!.concealed).toBe(false);
  });

  test("unknown combatant id is rejected", () => {
    const s = arena(mech("A"));
    expect(() => unwrap(applyEncounter(s, setConcealed("ZZZ", true)))).toThrow();
  });
});

describe("set_concealed — symmetric inverse round-trip", () => {
  test("apply → invert restores the prior value EXACTLY", () => {
    const s = arena(mech("A"));
    const forward = unwrap(applyEncounter(s, setConcealed("A", true)));
    expect(forward.inverse.type).toBe("set_concealed");
    expect(forward.inverse).toEqual(setConcealed("A", false));
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });

  test("undo then redo round-trips both ways via the history", () => {
    const h = new EncounterHistory({ state: arena(mech("A")) });
    const before = h.state;
    h.applyCommand(setConcealed("A", true), GM);
    expect(h.state.combatants.A!.concealed).toBe(true);

    h.undo(GM);
    expect(h.state).toEqual(before);

    h.redo(GM);
    expect(h.state.combatants.A!.concealed).toBe(true);
  });

  test("the internal undo application is NOT double-logged (symmetric inverse, same type)", () => {
    const h = new EncounterHistory({ state: arena(mech("A")) });
    h.applyCommand(setConcealed("A", true), GM);
    expect(h.resolvedLog()).toHaveLength(1);
    h.undo(GM);
    // undo/redo bypass onApplied entirely (commandHistory.ts) — the log stays at 1.
    expect(h.resolvedLog()).toHaveLength(1);
    expect(h.resolvedLog()[0]).toMatchObject({ tier: "manual", kind: "set_concealed", actorId: GM });
  });
});

describe("set_concealed — GM-only at the permission gate", () => {
  test("a GM may issue it", () => {
    const s = arena(mech("A"));
    expect(canIssueEncounter({ command: setConcealed("A", true), actorId: GM, role: "gm", state: s })).toBe(true);
  });

  test("a player is denied, even for a combatant it controls", () => {
    const s = arena(mech("A", PLAYER));
    expect(
      canIssueEncounter({ command: setConcealed("A", true), actorId: PLAYER, role: "player", state: s }),
    ).toBe(false);
  });

  test("an actor with no slot (undefined role) is denied", () => {
    const s = arena(mech("A"));
    expect(
      canIssueEncounter({ command: setConcealed("A", true), actorId: "stray", role: undefined, state: s }),
    ).toBe(false);
  });
});
