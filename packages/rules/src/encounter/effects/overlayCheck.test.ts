/**
 * `resolution-events` 1.4: a hand-written test overlay goes through the schema check. The worked
 * case is the spike's: a `chose` predicate authored with the wrong field names, which the engine
 * evaluates as true and which TypeScript misses once the literal is cast.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { resolve, diceInputSource } from "../resolve";
import { allowMalformedEntry, checkedEntry } from "./overlayCheck";
import { evaluatePredicate, type Predicate } from "./predicate";
import { SEED_OVERLAY, type OverlayEntry } from "./index";

const WRONG_CHOSE = { op: "chose", prompt: "ammo", option: "sabot" } as unknown as Predicate;
const MALFORMED: OverlayEntry = { id: "Pin Malformed Status", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 }, condition: WRONG_CHOSE }] };

function mech(id: string, statuses: string[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: statuses.map((name) => ({ name, expiry: { kind: "until_removed" } as const })),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("test overlays are schema-checked when the loader gathers them", () => {
  test("the test runner turns the check on (scripts/test-preload.ts)", () => {
    expect(process.env.LVTT_CHECK_OVERLAY_ENTRIES).toBe("1");
  });

  test("why it matters: the malformed predicate evaluates true", () => {
    expect(evaluatePredicate(WRONG_CHOSE, { state: emptyEncounter("e", "e"), actors: {}, chosen: {} })).toBe(true);
  });

  test("a resolution that gathers the malformed entry throws, naming it", () => {
    const attack: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
    const run = () =>
      resolve({ state: arena(mech("A", [MALFORMED.id]), mech("B")), intent: attack, input: diceInputSource(scriptedDiceSource([10, 1, 4])), actorId: "atk", effects: { overlay: { ...SEED_OVERLAY, [MALFORMED.id]: MALFORMED } } });
    expect(run).toThrow(/"Pin Malformed Status" fails the schema check/);
  });

  test("a fixture malformed on purpose can opt out", () => {
    const bad = { id: "Pin Exempt", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 }, condition: WRONG_CHOSE }] } as OverlayEntry;
    expect(() => checkedEntry(bad)).toThrow(/fails the schema check/);
    const exempt = allowMalformedEntry({ ...bad, id: "Pin Exempt 2" });
    expect(checkedEntry(exempt)).toBe(exempt);
  });

  test("a well-formed entry passes through unchanged", () => {
    const ok: OverlayEntry = { id: "Pin Ok", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] };
    expect(checkedEntry(ok)).toBe(ok);
  });
});
