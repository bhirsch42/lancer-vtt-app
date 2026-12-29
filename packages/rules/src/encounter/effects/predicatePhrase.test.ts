import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { unmetRequirement } from "./predicatePhrase";
import type { Predicate, PredicateContext } from "./predicate";

function unit(id: string, name: string): Combatant {
  return { id, kind: "mech", name, base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1 }, current: { hp: 10, heat: 0 }, statuses: [] };
}

let s = emptyEncounter("e", "e");
for (const c of [unit("a", "Rook"), unit("b", "Vex")]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
const ctx: PredicateContext = { state: s, actors: { self: "a", target: "b" } };

describe("unmetRequirement — a gate's failed requirement in table language", () => {
  test("names combatants, not actor refs", () => {
    expect(unmetRequirement({ op: "has_status", who: "target", status: "Down and Out" }, ctx)).toBe("Vex is Down and Out");
  });
  test("a `not` flips the verb, and a negated comparison inverts it", () => {
    expect(unmetRequirement({ op: "not", pred: { op: "has_status", who: "self", status: "Power Up" } }, { ...ctx, state: withStatus("a", "Power Up") })).toBe("Rook is not Power Up");
    expect(unmetRequirement({ op: "resource", who: "self", key: "overpower_caliber", cmp: ">=", value: 1 }, ctx)).toBe("Rook's overpower caliber is at least 1");
    expect(unmetRequirement({ op: "not", pred: { op: "resource", who: "self", key: "ms_hunter_lock_committed", cmp: ">=", value: 1 } }, ctx)).toBe("Rook's hunter lock committed is below 1");
  });
  test("an `and` names only its first failing conjunct; an `or` names every alternative", () => {
    const patch: Predicate = {
      op: "and",
      preds: [
        { op: "not", pred: { op: "has_status", status: "Down and Out", who: "target" } },
        { op: "or", preds: [{ op: "target_is", who: "self" }, { op: "adjacent_to", who: "target", relativeTo: "self" }] },
      ],
    };
    expect(unmetRequirement(patch, ctx)).toBe("the target is Rook or Vex is adjacent to Rook");
  });
  test("a negated `and` reads through De Morgan", () => {
    const pred: Predicate = { op: "not", pred: { op: "and", preds: [{ op: "danger_zone", who: "self" }, { op: "has_status", who: "self", status: "Exposed" }] } };
    expect(unmetRequirement(pred, ctx)).toBe("Rook is not in the Danger Zone or Rook is not Exposed");
  });
});

function withStatus(id: string, name: string) {
  return { ...s, combatants: { ...s.combatants, [id]: { ...s.combatants[id]!, statuses: [{ name, expiry: { kind: "until_removed" as const } }] } } };
}
