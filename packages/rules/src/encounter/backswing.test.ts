/**
 * {@link liveBackswingReservations} unit tests — the rules-seam derivation both
 * `stampBackswingFollowup` (`backend/src/encounterRoom.ts`) and the frontend affordance read.
 * Covers the three structural gates in isolation (acting-turn, self-sourced, weapon-pinned) plus
 * the happy path — the intent-specific equality (weapon instance, excluded partner) is
 * deliberately NOT this helper's job; it's proven at the room seam
 * (`backend/src/encounterRoom.backswingFollowup.test.ts`).
 */
import { describe, expect, test } from "bun:test";
import type { Combatant, StatusInstance, Turn } from "@lancer-vtt/domain";
import { liveBackswingReservations } from "./backswing";

function mech(id: string, statuses: StatusInstance[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

const RESERVATION: StatusInstance = {
  name: "Backswing Cut Ready",
  expiry: { kind: "turn", edge: "start", who: "source" },
  source: "atk",
  partner: "T",
  weapon: "mw_blade|1",
};

const ACTING: Turn = { phase: "acting", actor: "atk", budget: { actions: 2, move: 4 } };

describe("liveBackswingReservations (executioner-backswing-browser Phase 1, D3)", () => {
  test("happy path: a live, self-sourced, weapon-pinned reservation on the attacker's own acting turn is returned", () => {
    const atk = mech("atk", [RESERVATION]);
    expect(liveBackswingReservations(atk, ACTING)).toEqual([RESERVATION]);
  });

  test("acting-turn required: nothing is returned when it's not the attacker's turn at all (idle)", () => {
    const atk = mech("atk", [RESERVATION]);
    expect(liveBackswingReservations(atk, { phase: "idle" })).toEqual([]);
  });

  test("acting-turn required: nothing is returned when a DIFFERENT combatant is acting", () => {
    const atk = mech("atk", [RESERVATION]);
    const othersTurn: Turn = { phase: "acting", actor: "someone-else", budget: { actions: 2, move: 4 } };
    expect(liveBackswingReservations(atk, othersTurn)).toEqual([]);
  });

  test("self-sourced required: a same-shape status sourced from someone ELSE (not the attacker) is excluded", () => {
    const foreign: StatusInstance = { ...RESERVATION, source: "someone-else" };
    const atk = mech("atk", [foreign]);
    expect(liveBackswingReservations(atk, ACTING)).toEqual([]);
  });

  test("self-sourced required: a GM-applied status with no source at all is excluded", () => {
    const noSource: StatusInstance = { ...RESERVATION, source: undefined };
    const atk = mech("atk", [noSource]);
    expect(liveBackswingReservations(atk, ACTING)).toEqual([]);
  });

  test("weapon-pinned required: an ordinary (non-reservation) status with no `weapon` facet is excluded, even if self-sourced", () => {
    const ordinary: StatusInstance = { name: "Impaired", expiry: { kind: "scene" }, source: "atk" };
    const atk = mech("atk", [ordinary]);
    expect(liveBackswingReservations(atk, ACTING)).toEqual([]);
  });

  test("multiple live reservations (e.g. two weapons pinned) are all returned — this helper is deliberately intent-free", () => {
    const other: StatusInstance = { ...RESERVATION, weapon: "mw_other|1", partner: "D" };
    const atk = mech("atk", [RESERVATION, other]);
    expect(liveBackswingReservations(atk, ACTING)).toEqual([RESERVATION, other]);
  });
});
