/**
 * Unit tests for `turn_ended`'s expiry rules — the pure `(state, event) → steps` halves
 * (`statusCleanupSteps`/`areaCleanupSteps` at `turn_end`) in isolation (no room, no sockets), and the rules'
 * fixed order. The backend `encounterRoom.test.ts` exercises the full chain + undo/redo and asserts
 * the resolutions keep their `kind: "status_expiry"`/`"area_expiry"` labels. (These were the
 * `TURN_END_OBSERVERS` until `event-engine-lifecycle` 2.3 folded them into `TURN_ENDED_RULES`.)
 */
import { describe, expect, test } from "bun:test";
import {
  emptyEncounter,
  squareCell,
  type AreaEffect,
  type Combatant,
  type EncounterState,
  type StatusInstance,
} from "@lancer-vtt/domain";
import { areaCleanupSteps, statusCleanupSteps } from "./effects/cleanupListeners";
import { TURN_ENDED_RULES } from "./referee/refereeCommand";

/** The turn-end status expiry for `ended`'s turn, as `turn_ended`'s `status_expiry` rule computes it. */
const statusExpiry = (state: EncounterState, ended: string) => statusCleanupSteps(state, { kind: "turn_end", combatant: ended, turnOrdinal: state.activation.turnOrdinal });
/** The turn-end area expiry, as `turn_ended`'s `area_expiry` rule computes it. */
const areaExpiry = (state: EncounterState, ended: string) => areaCleanupSteps(state, { kind: "turn_end", combatant: ended, turnOrdinal: state.activation.turnOrdinal });

/** A placed combatant carrying the given statuses. */
function unit(id: string, statuses: StatusInstance[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses,
    pos: squareCell(0, 0),
  };
}

/** An encounter seeded with the given combatants (ordered by argument). */
function arena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("e", "e", "2d-square");
  const combatants: Record<string, Combatant> = {};
  for (const c of cs) combatants[c.id] = c;
  return { ...s, combatants, order: cs.map((c) => c.id) };
}

/**
 * A minimal live `AreaEffect` fixture — a Blast-2 disk thrown by `source`. `appliedTurn: -1`
 * (never a real `turnOrdinal`, which starts at `0`) is deliberate — these fixtures build a
 * `state` via `arena()` with nobody ever `activate()`d, so `state.activation.turnOrdinal` stays
 * `0`; stamping the SAME `0` here would coincidentally trip the first-turn-punt skip
 * and suppress dispersal in tests that aren't testing that axis at all.
 */
function area(
  id: string,
  source: string,
  expiry: AreaEffect["expiry"] = { kind: "turn", edge: "end", who: "source" },
): AreaEffect {
  return { id, origin: squareCell(0, 0), shape: "disk", size: 2, grants: "soft_cover", source, expiry, appliedTurn: -1 };
}

describe("turn_ended's status expiry", () => {
  test("a target_next_turn_end status expires when ITS carrier's turn ends", () => {
    const state = arena(
      unit("atk", []),
      unit("def", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "atk" }]),
    );
    expect(statusExpiry(state, "def")).toEqual([
      { op: "status_remove", target: "def", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "atk" },
    ]);
  });

  test("the same status does NOT expire when a DIFFERENT combatant's turn ends", () => {
    const state = arena(
      unit("atk", []),
      unit("def", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "atk" }]),
    );
    // atk's turn ending must not touch def's target_next_turn_end status.
    expect(statusExpiry(state, "atk")).toEqual([]);
  });

  test("a source_next_turn_end status expires when its SOURCE's turn ends", () => {
    const state = arena(
      unit("src", []),
      unit("carrier", [{ name: "Lock On", expiry: { kind: "turn", edge: "end", who: "source" }, source: "src" }]),
    );
    expect(statusExpiry(state, "src")).toEqual([
      { op: "status_remove", target: "carrier", status: "Lock On", expiry: { kind: "turn", edge: "end", who: "source" }, source: "src" },
    ]);
    // The carrier's own turn ending does not expire a source-keyed status.
    expect(statusExpiry(state, "carrier")).toEqual([]);
  });

  test("an until_removed status never expires on a turn end", () => {
    const state = arena(unit("c", [{ name: "Prone", expiry: { kind: "until_removed" } }]));
    expect(statusExpiry(state, "c")).toEqual([]);
  });

  test("no statuses ⇒ no steps (a no-op)", () => {
    const state = arena(unit("a", []), unit("b", []));
    expect(statusExpiry(state, "a")).toEqual([]);
  });

  // The EXACT order is load-bearing, not just membership.
  // `reveal_exposed` must run AFTER `status_expiry` so a same-turn-end Invisible
  // expiry (self-cast `source_next_turn_end`, the Active Camouflage path) is already gone from
  // state by the time the cover re-check runs — that ordering is what produces RAW p.69's
  // "lose HIDDEN when you cease to be INVISIBLE unless you are in cover" as emergent behavior
  // (see `revealExposedAtTurnEndSteps`' doc in `hide.ts`, and encounterRoom.test.ts's room-level
  // proof). A swap would make the cover check see Invisible still present and short-circuit
  // to `ok` every time, silently breaking the reveal. `.toEqual` (not `.toContain`) so a
  // reorder fails this test, not just a removal. `area_expiry` sits between the two for the
  // analogous self-cover reason — still before
  // `reveal_exposed`, so a dispersed cloud is visible to the SAME turn-end's Hidden re-check.
  test("turn_ended runs the two expiries, then the Hidden re-check, in that order", () => {
    const ids = TURN_ENDED_RULES.map((r) => r.id);
    expect(ids.slice(ids.indexOf("status_expiry"), ids.indexOf("reveal_exposed") + 1)).toEqual(["status_expiry", "area_expiry", "reveal_exposed"]);
  });
});

describe("turn_ended's area expiry (AreaEffect dispersal, `expiring-cell-effects` Phase 2.3)", () => {
  test("a source_next_turn_end area disperses when its SOURCE's turn ends", () => {
    const state = { ...arena(unit("thrower", []), unit("other", [])), areaEffects: { a1: area("a1", "thrower") } };
    expect(areaExpiry(state, "thrower")).toEqual([
      { op: "area_remove", area: area("a1", "thrower") },
    ]);
  });

  test("the same area does NOT disperse when a DIFFERENT (non-source) combatant's turn ends", () => {
    const state = { ...arena(unit("thrower", []), unit("other", [])), areaEffects: { a1: area("a1", "thrower") } };
    // "other"'s turn ending must not touch "thrower"'s area — source_next_turn_end keys off
    // the SOURCE, not whichever combatant happens to be active (the exact case a wrong
    // "disperse on any end_turn" implementation would fail).
    expect(areaExpiry(state, "other")).toEqual([]);
  });

  test("no live areas ⇒ no steps (a no-op, including a blob predating area effects)", () => {
    const withNone = { ...arena(unit("thrower", [])), areaEffects: {} };
    expect(areaExpiry(withNone, "thrower")).toEqual([]);
    const withUndefined = arena(unit("thrower", [])); // areaEffects left undefined entirely
    expect(areaExpiry(withUndefined, "thrower")).toEqual([]);
  });

});
