/**
 * Entry test — `mw_prototype_2` (Prototype Weapon II, Engineer rank 2, "Revision"): "each time you
 * perform a Full Repair, reroll 1d6+2 to determine this weapon's Limited uses and choose two:
 * Tweaked Optics (+1 Accuracy on attacks) / Tweaked Computer (Smart) / Stripped Reactor Shielding
 * (at the cost of 2 Heat, attack as Cone 3, Line 5 or [Blast 1, Range 10], or Burst 1 for a melee
 * weapon)."
 *
 * The settings are the mech's roster record (`MechData.prototype`), frozen onto the weapon by a real
 * `spawnMech` (`applyPrototypeConfig`), and fired through `refereeIntent`:
 * - the Limited roll replaces the frozen minimum;
 * - Tweaked Optics: the attack's to-hit carries +1 Accuracy;
 * - Tweaked Computer: the attack checks E-Defense, not Evasion (a 20-Evasion target is hit);
 * - Stripped Reactor Shielding: the Burst 1 profile catches both adjacent targets and costs 2 heat.
 * - the weapon type (every rank): Melee keeps Threat 1, any other type Range 10, and Shielding offers
 *   the matching areas only; the damage type replaces Variable, so the attack asks nothing.
 * Wrong carriers: no record leaves the weapon as printed; Prototype Weapon I (rank 1) takes the
 * Limited roll and the types but no Revisions.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type EncounterState, type PrototypeConfig, type ToHitStep } from "@lancer-vtt/domain";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, type GenericResolutionIntent } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant } from "../_helpers/test-helpers";
import { spawnEverest } from "../_helpers/spawn-mech";

const PROTO = "mw_prototype_2";

function engineer(args: { rank?: number; prototype?: PrototypeConfig }): Combatant {
  return { ...spawnEverest({ id: "A", talents: { t_engineer: args.rank ?? 2 }, ...(args.prototype ? { prototype: args.prototype } : {}) }), pos: squareCell(0, 0) };
}
const weaponOf = (c: Combatant, id = PROTO) => c.base.weapons!.find((w) => w.id === id)!;

/** A on its turn at (0,0); B at (1,0) and C at (0,1), both Evasion 20 and E-Defense 8. */
function field(a: Combatant): EncounterState {
  const foe = (id: string, x: number, y: number) => combatant(id, { allegiance: "npc", pos: squareCell(x, y), evasion: 20, edef: 8 });
  return unwrap(applyEncounter(arena(a, foe("B", 1, 0), foe("C", 0, 1)), { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}
function fire(a: Combatant, args: { profile?: string; dice: number[]; noDamageTypeChoice?: boolean }) {
  const choices = args.noDamageTypeChoice ? {} : { choices: { [`damage_type:${args.profile ?? PROTO}`]: "kinetic" } };
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "integrated:0", accuracy: 0, ...choices, ...(args.profile ? { profile: args.profile } : {}) };
  const plan = refereeIntent(field(a), intent as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource(args.dice), overlay: SEED_OVERLAY, checkpointConsumers: [] });
  if (plan.rejection !== undefined) throw new Error(plan.rejection.message);
  if (plan.needsDecision !== undefined) throw new Error(`halted: ${JSON.stringify(plan.needsDecision).slice(0, 300)}`);
  // A plan entry is an attack's `batch` of its `apply_resolved` and the action spend.
  const commands = plan.entries.flatMap((e) => (e.command.type === "batch" ? e.command.commands : [e.command]));
  const steps = commands.flatMap((c) => (c.type === "apply_resolved" ? (c.steps as { op: string }[]) : []));
  return { s: plan.finalState, toHits: steps.filter((st): st is ToHitStep => st.op === "to_hit") };
}

describe("mw_prototype_2 — the Engineer's Full Repair settings, frozen from the roster", () => {
  test("the Limited roll replaces the frozen minimum; without a record the weapon is as printed", () => {
    expect(weaponOf(engineer({ prototype: { limitedUses: 7 } })).limited).toBe(7);
    const bare = weaponOf(engineer({}));
    expect([bare.limited, bare.accuracy, bare.smart, bare.profiles]).toEqual([1, undefined, undefined, undefined]);
  });

  test("Tweaked Optics: +1 Accuracy on the attack", () => {
    const optics = fire(engineer({ prototype: { revisions: ["optics", "shielding"] } }), { dice: [10, 3, 4] }).toHits[0]!;
    const plain = fire(engineer({}), { dice: [10, 3] }).toHits[0]!;
    expect(optics.statusAccuracy?.weapon).toBe(1);
    expect(plain.statusAccuracy?.weapon).toBeUndefined();
  });

  test("Tweaked Computer: the attack checks E-Defense 8, so a d20 of 10 hits a 20-Evasion target", () => {
    const { s } = fire(engineer({ prototype: { revisions: ["computer", "optics"] } }), { dice: [10, 3, 4] });
    expect(s.combatants.B!.current.hp).toBeLessThan(20);
    expect(fire(engineer({}), { dice: [10, 3] }).s.combatants.B!.current.hp).toBe(20);
  });

  test("Stripped Reactor Shielding: the Burst 1 profile attacks B and C and costs A 2 heat", () => {
    const a = engineer({ prototype: { revisions: ["shielding", "computer"] } });
    const { s, toHits } = fire(a, { profile: `${PROTO}:shielding_burst1`, dice: [3, 2, 15, 15] });
    expect(toHits.map((t) => t.target).sort()).toEqual(["B", "C"]);
    expect(s.combatants.A!.current.heat).toBe(2);
  });

  test("Prototype Weapon I takes the Limited roll but no Revisions", () => {
    const w = weaponOf(engineer({ rank: 1, prototype: { revisions: ["optics", "computer"], limitedUses: 4 } }), "mw_prototype_1");
    expect([w.limited, w.accuracy, w.smart]).toEqual([4, undefined, undefined]);
  });

  test("weapon type Melee: Threat 1 only, and Shielding offers Burst 1 only", () => {
    const w = weaponOf(engineer({ prototype: { weaponType: "Melee", revisions: ["shielding", "optics"] } }));
    expect([w.type, w.range]).toEqual(["Melee", [{ kind: "threat", val: 1 }]]);
    expect((w.profiles ?? []).map((p) => p.id)).toEqual([`${PROTO}:shielding_burst1`]);
  });

  test("a ranged weapon type: Range 10 only, and Shielding offers Cone 3, Line 5 and Blast 1", () => {
    const w = weaponOf(engineer({ prototype: { weaponType: "Cannon", revisions: ["shielding", "optics"] } }));
    expect([w.type, w.range]).toEqual(["Cannon", [{ kind: "range", val: 10 }]]);
    expect((w.profiles ?? []).map((p) => p.id)).toEqual([`${PROTO}:shielding_cone3`, `${PROTO}:shielding_line5`, `${PROTO}:shielding_blast1`]);
  });

  test("the damage type replaces Variable, so the attack resolves without asking", () => {
    const a = engineer({ prototype: { damageType: "energy" } });
    expect(weaponOf(a).damage.type).toBe("energy");
    expect(fire(a, { dice: [10], noDamageTypeChoice: true }).toHits).toHaveLength(1);
    expect(() => fire(engineer({}), { dice: [10], noDamageTypeChoice: true })).toThrow(/halted/);
  });

  test("Prototype Weapon I takes the weapon and damage type", () => {
    const w = weaponOf(engineer({ rank: 1, prototype: { weaponType: "Rifle", damageType: "explosive" } }), "mw_prototype_1");
    expect([w.type, w.range, w.damage.type]).toEqual(["Rifle", [{ kind: "range", val: 10 }], "explosive"]);
  });

  test("a roll marked due by a Full Repair (ll1-readiness 3.4) still freezes until it is re-rolled", () => {
    const w = weaponOf(engineer({ prototype: { revisions: ["optics", "computer"], limitedUses: 6, rerollDue: true } }));
    expect([w.limited, w.accuracy, w.smart]).toEqual([6, 1, true]);
  });
});
