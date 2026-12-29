/**
 * **Reliable X on a hit.** Core's RELIABLE tag: the weapon "always does X damage, even if it misses its
 * target or rolls less damage" — so a hit that rolls under X deals X before mitigation, exactly as
 * a miss does. The floor lifts the rolled total; Armor, Resistance and Exposed then apply to the
 * lifted number as they do to any roll (and as the miss arm already does).
 *
 * `session-stable` 1.7: the floor used to live only in the miss arm, so a Chain Axe (Reliable 2)
 * that hit and rolled 1 dealt 1 (rehearsal 2026-10-10, finding 3).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type DamageStep, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";
import { narrateResolution } from "./narrate/narrate";

const CHAIN_AXE: WeaponProfile = { id: "w_chain_axe", name: "Chain Axe", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 2 };

function unit(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [CHAIN_AXE], allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(target: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [unit("A"), target]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };

function attack(target: Combatant, dice: number[]): Resolved {
  const r = resolve({ state: arena(target), intent: ATTACK, input: diceInputSource(scriptedDiceSource(dice)) });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function dmgStep(r: Resolved): DamageStep {
  const d = r.steps.find((s) => s.op === "damage");
  if (!d || d.op !== "damage") throw new Error("no damage step");
  return d;
}

describe("Reliable X floors a hit's rolled damage", () => {
  test("a hit rolling under X deals X before mitigation, and the step records the floor", () => {
    const d = dmgStep(attack(unit("B"), [15, 1])); // to-hit 15 (hit), damage 1
    expect(d.dice).toEqual([1]);
    expect(d.preMitigation).toBe(2);
    expect(d.reliable).toBe(2);
    expect(d.final).toBe(2);
  });

  test("Armor mitigates the lifted floor, as on a miss", () => {
    const d = dmgStep(attack(unit("B", { armor: 1 }), [15, 1]));
    expect(d.preMitigation).toBe(2);
    expect(d.final).toBe(1);
  });

  test("a hit rolling at or over X is untouched and records no floor", () => {
    const d = dmgStep(attack(unit("B"), [15, 4]));
    expect(d.preMitigation).toBe(4);
    expect(d.reliable).toBeUndefined();
  });

  test("the receipt names the floor beside the die that rolled under it", () => {
    const r = attack(unit("B"), [15, 1]);
    const rows = narrateResolution({ steps: r.steps, kind: "attack" }).receipt.map((row) => row.text);
    expect(rows.some((t) => t.includes("[1] → Reliable 2") && t.endsWith("= 2"))).toBe(true);
  });
});
