/**
 * The before-attack pre-pass (`ll1-drones` 5.1, `decisions/0201` D5), off a synthetic
 * Sentinel-shaped entry through `refereeIntent`: once per attack and before the roll, the attacker
 * refused when the fire destroys it, a replay-stable halt, one primary entry (one undo), the wrong
 * carriers, and a forced attack. The authored Sentinel is proven in its entry tests.
 *
 * The scene is one row on a square grid: Gorgon's (`gorgon`) drone `S` at (6,0) with a Burst 2
 * perimeter covering x 4..8, a hostile Goblin with a rifle inside it at (5,0), and Whiz, Gorgon's
 * ally, at (12,0).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, grantedAffordance, hasStatus, squareCell, type Cell, type Combatant, type EncounterCommand, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "../effects";
import { diceInputSource, type Resolved } from "../resolve";
import { resolveForcedAttacks } from "./forcedAttacks";
import { refereeIntent, type GenericResolutionIntent } from "./refereeIntent";

const SENTINEL = "test_sentinel";
const ENTRY: OverlayEntry = {
  id: SENTINEL,
  effects: [
    {
      kind: "triggered",
      on: "aura",
      match: { family: "aura", moment: "before_attack" },
      condition: { op: "hostile_to", who: "target", relativeTo: "self" },
      effect: [{ op: "damage", amount: 3, dtype: "kinetic", target: "target" }],
    },
  ],
};
/** The Goblin's rifle asks a yes/no on a hit: the halt the replay case answers. */
const PROMPTED: OverlayEntry = {
  id: "test_prompted_rifle",
  effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "choose", prompt: "test_pick", options: [{ id: "a", label: "A", effect: [] }, { id: "b", label: "B", effect: [] }] }] }],
};
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [SENTINEL]: ENTRY, [PROMPTED.id]: PROMPTED };
const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 20 }] };

function unit(id: string, side: "pc" | "npc", pos: Cell): Combatant {
  return {
    id,
    kind: side === "pc" ? "mech" : "npc",
    name: id,
    pos,
    base: { allegiance: side, maxHp: 20, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [RIFLE] },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

const sentinel = (pos: Cell = squareCell(6, 0)): Combatant => ({
  id: "S",
  kind: "drone",
  name: "Sentinel Drone",
  pos,
  base: { maxHp: 5, armor: 0, evasion: 10, edef: 10, speed: 0, size: 0.5, allegiance: "pc" },
  current: { hp: 5 },
  statuses: [],
  auraProfile: { radius: 2 },
  deployedFrom: { combatantId: "gorgon", entryId: SENTINEL },
});

function scene(opts: { goblin?: Combatant; extra?: Combatant[] } = {}): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  const cs = [unit("gorgon", "pc", squareCell(0, 5)), unit("whiz", "pc", squareCell(12, 0)), opts.goblin ?? unit("goblin", "npc", squareCell(5, 0)), sentinel(), ...(opts.extra ?? [])];
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function attack(state: EncounterState, args: { attacker: string; target: string; dice: number[]; choices?: Record<string, string> }) {
  const intent: RequestAttack = { type: "request_attack", attacker: args.attacker, target: { kind: "unit", id: args.target }, weapon: "w_rifle", accuracy: 0, ...(args.choices ? { choices: args.choices } : {}) };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource(args.dice), overlay: OVERLAY, checkpointConsumers: [] });
}

const hp = (state: EncounterState, id: string) => state.combatants[id]!.current.hp;
const flat = (c: EncounterCommand): EncounterCommand[] => (c.type === "batch" ? c.commands.flatMap(flat) : [c]);

describe("before_attack — the Sentinel worked example", () => {
  test("3 kinetic before each attack, one primary entry carrying both the fire and the attack", () => {
    const first = attack(scene(), { attacker: "goblin", target: "whiz", dice: [15, 4] });
    expect(first.rejection).toBeUndefined();
    expect(hp(first.finalState, "goblin")).toBe(17);
    expect(hp(first.finalState, "whiz")).toBe(16);
    const kinds = flat(first.entries[0]!.command).map((c) => (c.type === "apply_resolved" ? c.kind : c.type));
    expect(kinds.indexOf("aura_trigger")).toBeLessThan(kinds.indexOf("attack"));
    const second = attack(first.finalState, { attacker: "goblin", target: "whiz", dice: [15, 4] });
    expect(hp(second.finalState, "goblin")).toBe(14);
  });

  test("if the 3 destroys the attacker, the attack is not made", () => {
    // On its last structure point, so the 3 that takes its last 3 HP destroys it.
    const last = unit("goblin", "npc", squareCell(5, 0));
    const goblin: Combatant = { ...last, base: { ...last.base, maxStructure: 1 }, current: { ...last.current, hp: 3, structure: 1 } };
    const plan = attack(scene({ goblin }), { attacker: "goblin", target: "whiz", dice: [15, 4] });
    expect(plan.rejection).toBeUndefined();
    expect(hasStatus(plan.finalState.combatants["goblin"]!.statuses, "Destroyed")).toBe(true);
    expect(hp(plan.finalState, "whiz")).toBe(20);
    expect(plan.entries.flatMap((e) => flat(e.command)).some((c) => c.type === "apply_resolved" && c.steps.some((st) => st.op === "to_hit"))).toBe(false);
  });

  test("a halt in the attack commits nothing, and the answered re-run fires the perimeter once", () => {
    const goblin: Combatant = { ...unit("goblin", "npc", squareCell(5, 0)), base: { ...unit("goblin", "npc", squareCell(5, 0)).base, pilotEffectIds: [PROMPTED.id] } };
    const halted = attack(scene({ goblin }), { attacker: "goblin", target: "whiz", dice: [15, 4] });
    expect(halted.needsDecision).toBeDefined();
    expect(halted.entries).toEqual([]);
    const answered = attack(scene({ goblin }), { attacker: "goblin", target: "whiz", dice: [15, 4], choices: { [halted.needsDecision!.promptId]: halted.needsDecision!.options[0]!.id } });
    expect(answered.needsDecision).toBeUndefined();
    expect(hp(answered.finalState, "goblin")).toBe(17);
  });
});

describe("before_attack — the attack resolves against what the fire left", () => {
  test("a field that Impairs the attacker before its attack: the roll carries the Difficulty", () => {
    const impair: OverlayEntry = { id: SENTINEL, effects: [{ kind: "triggered", on: "aura", match: { family: "aura", moment: "before_attack" }, effect: [{ op: "add_status", status: "Impaired", target: "target" }] }] };
    const intent: RequestAttack = { type: "request_attack", attacker: "goblin", target: { kind: "unit", id: "whiz" }, weapon: "w_rifle", accuracy: 0 };
    const plan = refereeIntent(scene(), intent as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource([15, 1, 4]), overlay: { ...OVERLAY, [SENTINEL]: impair }, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    const toHit = plan.entries.flatMap((e) => flat(e.command)).flatMap((c) => (c.type === "apply_resolved" ? c.steps : [])).find((st) => st.op === "to_hit");
    expect(toHit?.statusAccuracy?.attacker).toBe(-1);
  });
});

describe("before_attack — wrong carriers", () => {
  test("an allied attacker inside the perimeter takes nothing", () => {
    const s = scene({ extra: [unit("ally", "pc", squareCell(4, 1))] });
    expect(hp(attack(s, { attacker: "ally", target: "goblin", dice: [15, 4] }).finalState, "ally")).toBe(20);
  });

  test("an activation is not an attack: a hostile in the perimeter using a Quick action takes nothing", () => {
    const vent: OverlayEntry = { id: "test_vent", effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_heat", amount: 1, target: "self" }] }] };
    const g = unit("goblin", "npc", squareCell(5, 0));
    const goblin: Combatant = { ...g, base: { ...g.base, npcFeatureEffectIds: [vent.id], affordances: [grantedAffordance(vent.id, 0)] } };
    const intent = { type: "request_activate", actor: "goblin", action: "test_vent:0" } as GenericResolutionIntent;
    const plan = refereeIntent(scene({ goblin }), intent, { actorId: "gm", dice: scriptedDiceSource([]), overlay: { ...OVERLAY, [vent.id]: vent }, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants["goblin"]!.current.heat).toBe(1);
    expect(hp(plan.finalState, "goblin")).toBe(20);
  });

  test("a hostile attacker outside the perimeter takes nothing", () => {
    const s = scene({ goblin: unit("goblin", "npc", squareCell(9, 0)) });
    expect(hp(attack(s, { attacker: "goblin", target: "whiz", dice: [15, 4] }).finalState, "goblin")).toBe(20);
  });
});

describe("before_attack — a forced attack", () => {
  test("a forced attack by a hostile in the perimeter takes the 3 first", () => {
    const state = scene();
    const base: Resolved = { kind: "resolved", command: { type: "apply_resolved", actorId: "gm", steps: [], kind: "test" }, steps: [], warnings: [], forcedAttacks: [{ attacker: "goblin", target: "whiz", weapon: "w_rifle" }] };
    const r = resolveForcedAttacks({ state, result: base, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "gm", effects: { overlay: OVERLAY }, choices: undefined });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const ops = r.steps.map((st) => (st.op === "damage" ? `damage:${st.target}` : st.op));
    expect(ops.indexOf("damage:goblin")).toBeGreaterThanOrEqual(0);
    expect(ops.indexOf("damage:goblin")).toBeLessThan(ops.indexOf("to_hit"));
  });
});
