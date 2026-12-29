/**
 * **The attack's outcome as an event** (`event-engine-to-hit` Phase 3). Two ruled changes, each
 * written red against the to-hit window before the outcome took its place:
 *
 *   - **R2 (BC-050):** a miss-chance miss is a miss. Invisible's coin makes the attack "miss
 *     outright" (Core p.77), so the miss path runs: the Reliable floor (p.105, "even if it misses")
 *     and the weapon-fire bookkeeping (Loading, "after each use", p.105).
 *   - **R3 (BC-051):** a turret volley needs "a successful attack" (p.121). A hit the target's Barrel
 *     Roll turns into a miss is not one, so Turret Attack is not offered.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type LoadedOverlay } from "./effects";
import { diceInputSource, resolve, type ResolveResult } from "./resolve";

const GM = "gm";

function unit(id: string, x: number, opts: { npc?: boolean; base?: Partial<Combatant["base"]>; statuses?: Combatant["statuses"]; kind?: Combatant["kind"] } = {}): Combatant {
  return {
    id,
    kind: opts.kind ?? (opts.npc ? "npc" : "mech"),
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: opts.npc ? "npc" : "pc", ...opts.base },
    current: { hp: 20, heat: 0 },
    statuses: opts.statuses ?? [],
    pos: squareCell(x, 0),
  };
}

function arena(cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "A" })).state;
}

const attack = (weapon: string, choices: Record<string, string> = {}): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon, accuracy: 0, choices });

function steps(r: ResolveResult): ResolvedStep[] {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r.steps;
}

describe("R2: an Invisible coin miss runs the miss path", () => {
  const RELIABLE: WeaponProfile = { id: "w_reliable", name: "Reliable Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 2, loading: true };
  const state = arena([unit("A", 0, { base: { weapons: [RELIABLE] } }), unit("B", 3, { npc: true, statuses: [{ name: "Invisible", expiry: { kind: "until_removed" } }] })]);

  test("the coin's miss face: the miss is recorded, the Reliable floor lands and the weapon unloads", () => {
    const out = steps(resolve({ state, intent: attack(RELIABLE.id), input: diceInputSource(scriptedDiceSource([1])), effects: { overlay: SEED_OVERLAY } }));
    expect(out.some((s) => s.op === "miss_chance")).toBe(true);
    expect(out.some((s) => s.op === "to_hit")).toBe(false);
    expect(out.find((s) => s.op === "damage")).toMatchObject({ target: "B", final: 2 });
    expect(out.some((s) => s.op === "resource_set" && s.target === "A")).toBe(true);
  });
});

describe("R3: Barrel Roll's miss is not a successful attack, so the turret does not fire", () => {
  const GUN: WeaponProfile = { id: "w_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };
  const TURRET = "outcome_turret_sys";
  const ROLL = "outcome_barrel_roll";
  const overlay: LoadedOverlay = {
    ...SEED_OVERLAY,
    [TURRET]: { id: TURRET, effects: [{ kind: "triggered", on: "attack", optional: true, name: "turret_attack", match: { family: "attack", hit: true }, effect: [{ op: "extra_damage", amount: 3, dtype: "kinetic" }] }] },
    [ROLL]: { id: ROLL, effects: [{ kind: "triggered", on: "attack", optional: true, name: "Barrel Roll", causesMiss: true, match: { family: "attack", hit: true }, effect: [] }] },
  };

  test("the target rolls away and the deployer accepts every offer: no turret damage lands", () => {
    const deployer = unit("D", 0, { base: { equippedSystems: [{ id: TURRET, instanceId: `system:${TURRET}`, name: TURRET }] } });
    const drone: Combatant = { ...unit("T", 1), kind: "object", base: { ...unit("T", 1).base, size: 0.5, speed: 0 }, objectGroupId: "D:turret_drones" };
    const state = arena([deployer, drone, unit("A", 4, { base: { weapons: [GUN] } }), unit("B", 10, { npc: true, base: { pilotEffectIds: [ROLL] } })]);
    const choices: Record<string, string> = {};
    let r: ResolveResult = resolve({ state, intent: attack(GUN.id, choices), input: diceInputSource(scriptedDiceSource([15, 3])), effects: { overlay, interactive: true } });
    for (let i = 0; i < 6 && r.kind === "needs_decision"; i++) {
      choices[r.promptId] = r.options.some((o) => o.id === "use") ? "use" : r.options[0]!.id;
      r = resolve({ state, intent: attack(GUN.id, choices), input: diceInputSource(scriptedDiceSource([15, 3])), effects: { overlay, interactive: true } });
    }
    const out = steps(r);
    expect(out.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(out.some((s) => s.op === "damage" && s.target === "B")).toBe(false);
  });
});
