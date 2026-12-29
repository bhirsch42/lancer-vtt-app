/**
 * **BC-049: a roll replacement can carry a cadence cap** (`event-engine-costs` 3.4). A capped
 * `on: "roll"` clause ("1/round, you may roll twice") rewrites the roll only while its cap has room,
 * and spends a use through the action's ledger when it does. Test-only content: no shipped roll
 * replacement is capped.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, resourceCapKey, squareCell, type Combatant, type EncounterState, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "../effects";
import { diceInputSource, resolve, type Resolved } from "../resolve";

const GUN: WeaponProfile = { id: "w_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
const KEY = "pin_capped_advantage";
const CAPPED: OverlayEntry = { id: "Pin Capped Advantage", effects: [{ kind: "replacement", name: "Pin Capped Advantage", on: "roll", roll: "attack", consumeResourceOnApply: { key: KEY, max: 1 }, instead: { op: "advantage" } }] };
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [CAPPED.id]: CAPPED };

function board(resources: Record<string, number> = {}): EncounterState {
  const mk = (id: string, x: number, extra: Partial<Combatant> = {}): Combatant => ({
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [GUN] },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos: squareCell(x, 0),
    ...extra,
  });
  let s = emptyEncounter("enc", "Arena");
  for (const c of [mk("A", 0, { statuses: [{ name: CAPPED.id, expiry: { kind: "until_removed" } }], current: { hp: 30, heat: 0, resources } }), mk("B", 3)]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function attack(state: EncounterState, dice: number[]): Resolved {
  const r = resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: GUN.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource(dice)), effects: { overlay: OVERLAY } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const toHit = (r: Resolved) => r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;

describe("a capped roll replacement (BC-049)", () => {
  test("with room, it rolls twice and spends the use", () => {
    const r = attack(board(), [3, 15, 4]);
    expect(toHit(r).d20).toBe(15);
    expect(toHit(r).advantageDrop).toBeDefined();
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(KEY), delta: 1 }]);
  });

  test("spent, it does not apply and spends nothing", () => {
    const r = attack(board({ [resourceCapKey(KEY)]: 1 }), [3, 4]);
    expect(toHit(r).d20).toBe(3);
    expect(toHit(r).advantageDrop).toBeUndefined();
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});
