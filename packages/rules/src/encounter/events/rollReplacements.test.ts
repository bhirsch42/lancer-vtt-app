/**
 * **Roll replacements** (`event-engine-to-hit` 2.3). A damage roll's `maximize` matches on the
 * outcome that causes it, so it reads the roll that stands: a Valiant Aid reroll that comes up a
 * natural-20 crit maximizes. And a roll replacement is gathered off every carrier vector the
 * attacker-side fold reads, a system included.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type DamageStep, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "../effects";
import { diceInputSource, resolve, type ResolveResult } from "../resolve";

const GUN: WeaponProfile = { id: "w_gun", name: "Gun", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
const PREDATOR = { kind: "replacement", name: "Test Predator", on: "roll", roll: "damage", match: { family: "attack", natural20: true, crit: true }, instead: { op: "maximize" } } as const;
const BRUTAL: OverlayEntry = { id: "t_test_brutal:1", effects: [PREDATOR] };
const BRUTAL_SYSTEM: OverlayEntry = { id: "ms_test_brutal", effects: [PREDATOR] };
const MARK: OverlayEntry = { id: "Test Mark", effects: [{ kind: "triggered", on: "attack", optional: true, name: "valiant_aid", match: { family: "attack", hit: false }, effect: [] }] };
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [BRUTAL.id]: BRUTAL, [BRUTAL_SYSTEM.id]: BRUTAL_SYSTEM, [MARK.id]: MARK };

function unit(id: string, x: number, opts: { base?: Partial<Combatant["base"]>; statuses?: Combatant["statuses"] } = {}): Combatant {
  const { base: over = {}, statuses = [] } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 15, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [GUN], ...over },
    current: { hp: 30, heat: 0 },
    statuses,
    pos: squareCell(x, 0),
  };
}

function board(attacker: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  const target = unit("E", 10, { base: { allegiance: "npc" }, statuses: [{ name: MARK.id, expiry: { kind: "until_removed" }, source: "X" }] });
  for (const c of [attacker, target, unit("X", 0)]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

const attack = (choices: Record<string, string>): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "E" }, weapon: GUN.id, accuracy: 0, choices });

/** Resolve, taking every offer in turn (Valiant Aid asks the Exemplar, then the attacker) and declining Brace. */
function resolveUsing(state: EncounterState, dice: number[]): ResolveResult {
  const choices: Record<string, string> = {};
  for (let i = 0; i < 5; i++) {
    const r = resolve({ state, intent: attack(choices), input: diceInputSource(scriptedDiceSource(dice)), effects: { overlay: OVERLAY, interactive: true } });
    if (r.kind !== "needs_decision") return r;
    const ids = r.options.map((o) => o.id);
    choices[r.promptId] = ids.includes("use") ? "use" : ids.includes("decline") ? "decline" : ids[0]!;
  }
  throw new Error("still asking after five answers");
}

const damage = (r: ResolveResult): DamageStep | undefined => (r.kind === "resolved" ? r.steps.find((s): s is DamageStep => s.op === "damage") : undefined);

describe("a damage roll's maximize reads the roll that stands", () => {
  test("a Valiant Aid reroll that comes up a natural-20 crit maximizes the damage", () => {
    // 5 misses (Evasion 15); the reroll's 20 crits. Maximized, the crit pool draws nothing.
    const r = resolveUsing(board(unit("A", 4, { base: { pilotEffectIds: [BRUTAL.id] } })), [5, 20]);
    expect(damage(r)?.dice).toEqual([6, 6]);
  });

  test("control: a plain natural-20 crit maximizes, and a 19 + 1 crit does not", () => {
    expect(damage(resolveUsing(board(unit("A", 4, { base: { pilotEffectIds: [BRUTAL.id] } })), [20]))?.dice).toEqual([6, 6]);
    expect(damage(resolveUsing(board(unit("A", 4, { base: { pilotEffectIds: [BRUTAL.id], attackBonus: 1 } })), [19, 1, 2, 3, 4]))?.dice).toEqual([3, 4]);
  });

  test("a roll replacement carried by an equipped system reaches the damage roll", () => {
    const a = unit("A", 4, { base: { equippedSystems: [{ id: BRUTAL_SYSTEM.id, instanceId: "system:0", name: "Test Brutal" }] } });
    expect(damage(resolveUsing(board(a), [20]))?.dice).toEqual([6, 6]);
  });
});
