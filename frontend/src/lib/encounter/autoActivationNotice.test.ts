/**
 * **The auto-activation acknowledgement's trigger condition, pure** —
 * `projects/pre-activation-affordances.md` 4.1.
 *
 * {@link armedFoldOutcome} is the whole decision the acknowledgement turns on: an armed candidate
 * resolved against the SERVER's authoritative state. This repo has no jsdom/headless React
 * renderer (see `combatWindows/inspectorEconomy.test.ts`'s header), so the "component tier" the
 * tracker asks for is the exact function the controller calls, driven against a state built through
 * the real reducer.
 *
 * The paired-opposite half of the seam — *fires on a folded activation, does NOT fire on an
 * explicit one* — cannot be seen here at all: both produce the same `"active"` unit state, and the
 * difference is which call site armed. That claim lives one tier out, in
 * `./preActivationAcknowledgement.test.ts`, against a fake connection. Neither file is sufficient
 * alone: this one pins what "the fold landed" means, that one pins who is allowed to ask.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { armedFoldOutcome } from "./autoActivationNotice";

const ME = "actor-1";

function unit(id: string, over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1 },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
    ...over,
  };
}

/** Two PC mechs on my slot and one NPC-side body, nobody activated — built through the real reducer. */
function arena(): EncounterState {
  let s = emptyEncounter("enc-1", "Fight");
  for (const c of [
    unit("mine", { controllerSlotId: ME }),
    unit("other", { controllerSlotId: ME }),
    unit("hostile", { base: { ...unit("x").base, allegiance: "npc" } }),
  ]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

const play = (s: EncounterState, type: "activate_unit" | "end_turn", combatantId: string): EncounterState =>
  unwrap(applyEncounter(s, { type, actorId: "gm", combatantId })).state;

describe("armedFoldOutcome — resolving an armed acknowledgement against the server's state (4.1)", () => {
  test("FIRES once the armed unit is the acting actor — the fold landed", () => {
    const s = play(arena(), "activate_unit", "mine");

    expect(armedFoldOutcome(s, "mine")).toBe("fire");
  });

  test("HOLDS while the armed unit is still `ready` — an unrelated change landed first, ours has not", () => {
    // The exact table case: our shot is in flight, and somebody else's move/edit broadcasts before
    // the resolution does. Consuming the candidate here would silently lose the acknowledgement for
    // the very gesture that earned it.
    const s = arena();

    expect(armedFoldOutcome(s, "mine")).toBe("hold");
  });

  test("DROPS when the armed unit has already taken its turn — nothing left to acknowledge", () => {
    const s = play(play(arena(), "activate_unit", "mine"), "end_turn", "mine");

    expect(armedFoldOutcome(s, "mine")).toBe("drop");
  });

  test("DROPS when SOMEONE ELSE is mid-turn — our unit reads `on_deck`, so the fold cannot still be coming", () => {
    // A lost race: the other unit won the activation. Holding here would leave a stale candidate
    // that fires on an unrelated change later in the round.
    const s = play(arena(), "activate_unit", "other");

    expect(armedFoldOutcome(s, "mine")).toBe("drop");
  });

  test("DROPS for an id `perUnitState` has no entry for at all — a non-actor, or a unit that is gone", () => {
    // `perUnitState` skips every non-actor (object / deployable / **drone** / mine), which is the
    // same property that makes the room refuse their actions. An `undefined` lookup must never be
    // read as `hold` and left armed forever.
    const s = arena();

    expect(armedFoldOutcome(s, "no-such-unit")).toBe("drop");
  });
});
