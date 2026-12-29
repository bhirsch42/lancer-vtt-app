/**
 * `has_status` with `source: { actor }` inside the attack modifier fold (`npc-features-fielded-roster` Phase
 * 16.2). The predicate compares a status instance's `source` against the combatant a BOUND actor
 * ref resolves to, so it needs none of the `carrierSource` threading `has_status` with `source: "carrier"`
 * depends on — and the modifier fold never threads that. These tests drive a real `resolve()`
 * attack and read the fold's output off the recorded steps, for the two shapes the roster needs:
 *
 *   - **Sniper's Mark** (target-side): the substitution applies only when the mark on the target
 *     was planted by THIS attacker. A rival's mark on the same target leaves the hit ordinary.
 *   - **Crush Targeting** (attacker-side): the +3 Difficulty applies to attacks against anyone
 *     other than the status's source, and not to attacks against the source itself.
 *
 * The overlay entries are test-local. The real Sniper's Mark entry is re-authored under the
 * pack-writer window (Phase 16.2's tick); Crush Targeting is Phase 17.2.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

const MARK = "Sniper's Mark";
const CRUSH = "Crush Targeting Target";

const WEAPON: WeaponProfile = { id: "mw_test_from_actor", name: "Test Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

const MARK_ENTRY: OverlayEntry = {
  id: MARK,
  effects: [
    {
      kind: "modifier",
      condition: { op: "has_status", who: "target", status: MARK, source: { actor: "attacker" } },
      mod: { substituteStructureDamage: true },
    },
  ],
};
const CRUSH_ENTRY: OverlayEntry = {
  id: CRUSH,
  effects: [
    {
      kind: "modifier",
      condition: { op: "not", pred: { op: "has_status", who: "attacker", status: CRUSH, source: { actor: "target" } } },
      mod: { attackerAccuracy: -3 },
    },
  ],
};
const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [MARK_ENTRY.id]: MARK_ENTRY, [CRUSH_ENTRY.id]: CRUSH_ENTRY } };

function mech(id: string, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [WEAPON], allegiance: "pc", maxStructure: 4 },
    current: { hp: 20, heat: 0, structure: 4 },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const attack = (attacker: string, target: string): RequestAttack => ({ type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: WEAPON.id, accuracy: 0 });

const structureDelta = (r: Resolved) => r.steps.find((s) => s.op === "structure_delta") as { delta: number } | undefined;
const toHit = (r: Resolved) => r.steps.find((s) => s.op === "to_hit") as { statusAccuracy?: { attacker: number; target: number } } | undefined;

describe("has_status source:{actor} in the target-side fold — Sniper's Mark scoped to the Sniper that planted it", () => {
  test("the marking attacker's hit substitutes 1 structure damage", () => {
    const s = arena(mech("A"), mech("Z"), mech("B", [{ name: MARK, source: "A", expiry: { kind: "until_removed" } }]));
    // d20=10 hits evasion 0; the substitution draws no damage die, so 5 is the structure table's d6.
    const r = resolved(resolve({ state: s, intent: attack("A", "B"), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "A", effects: EFFECTS }));
    expect(structureDelta(r)?.delta).toBe(-1);
    expect(r.steps.some((st) => st.op === "hp_delta")).toBe(false);
  });

  test("a rival's mark on the same target does not substitute: the hit deals ordinary damage", () => {
    const s = arena(mech("A"), mech("Z"), mech("B", [{ name: MARK, source: "Z", expiry: { kind: "until_removed" } }]));
    const r = resolved(resolve({ state: s, intent: attack("A", "B"), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "A", effects: EFFECTS }));
    expect(structureDelta(r)).toBeUndefined();
    expect(r.steps.some((st) => st.op === "hp_delta")).toBe(true);
  });
});

describe("has_status source:{actor} in the attacker-side fold — Crush Targeting's +3 Difficulty against anyone but its source", () => {
  const crushed = () => mech("A", [{ name: CRUSH, source: "G", expiry: { kind: "until_removed" } }]);

  test("attacking a character other than the source takes the -3 attacker accuracy", () => {
    const s = arena(crushed(), mech("B"), mech("G"));
    // d20=10, three difficulty d6 [3,5,2] (keep 5 → -5), then the damage die.
    const r = resolved(resolve({ state: s, intent: attack("A", "B"), input: diceInputSource(scriptedDiceSource([10, 3, 5, 2, 4])), actorId: "A", effects: EFFECTS }));
    expect(toHit(r)?.statusAccuracy?.attacker).toBe(-3);
  });

  test("attacking the status's source takes no penalty", () => {
    const s = arena(crushed(), mech("B"), mech("G"));
    // d20=10, no accuracy dice, then the damage die.
    const r = resolved(resolve({ state: s, intent: attack("A", "G"), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "A", effects: EFFECTS }));
    expect(toHit(r)?.statusAccuracy?.attacker).toBe(0);
  });
});
