/**
 * The heat mis-route fix: without a `heat` target branch in `resolveSingleTarget`, a
 * `heat`-typed damage instance falls through {@link resolveDamageCascade} straight into HP, so
 * Hornet Hex Missiles (`npcf_hex_missiles_hornet`, a single-entry Heat primary — see
 * `weaponProfile.test.ts`) deal HP damage instead of heat. This file proves the resolver-level fix
 * (the
 * `routeFinalDamage` switch in `resolve/damage.ts`): a hit with a `heat`-typed weapon routes to
 * {@link resolveHeatCascade} — the target's heat track, its Overheating/Stress cascade
 * when it crosses the cap, and (for a no-heat-cap target) the RAW p.281 Energy-damage
 * conversion — never Overshield, never a straight HP cascade, never a burn mark.
 *
 * Mirrors `resolve.a3.test.ts`'s harness (mech/arena/ATTACK/resolved) — a full `resolve()`
 * pass, not a direct `resolveHeatCascade` unit call, so the proof is the WHOLE routing
 * seam (mitigate → route-by-dtype), not just the table module `tables.test.ts` already
 * covers.
 */
import { describe, expect, test } from "bun:test";
import {
  applyResolved,
  emptyEncounter,
  OVERSHIELD_RESOURCE,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { applyEncounter } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";

const KINETIC_2D6: WeaponProfile = {
  id: "w_kinetic",
  name: "Kinetic 2d6",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

// A flat (frozen, tier-resolved) Heat weapon — the shape `freezeNpcWeapon` produces for
// an NPC Heat feature like Hornet Hex Missiles (`{ count: 0, sides: 0, bonus: N, type:
// "heat" }`, see `weaponProfile.test.ts`'s Hornet fixture). Bonus is parameterized per
// test so the heat math is easy to follow.
function heatWeapon(bonus: number): WeaponProfile {
  return {
    id: "w_heat",
    name: "Heat Missiles",
    damage: { count: 0, sides: 0, bonus, type: "heat" },
    ap: false,
    overkill: false,
    reliable: 0,
  };
}

type MechArgs = {
  id: string;
  over?: Partial<Combatant["base"]>;
  cur?: Partial<Combatant["current"]>;
  weapons?: WeaponProfile[];
  statuses?: Combatant["statuses"];
};
function mech(args: MechArgs): Combatant {
  const { id, over = {}, cur = {}, weapons = [KINETIC_2D6], statuses = [] } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      saveTarget: 11,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      weapons,
      allegiance: "pc",
      ...over,
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, ...cur },
    statuses,
  };
}

function arena(a: Combatant, b: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [a, b]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  accuracy: 0,
  weapon: "w_heat",
  ...over,
});

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

describe("Phase 2 — heat routing (the Hornet Hex Missiles fix)", () => {
  test("a heat hit lands on the target's heat track with ZERO HP change (no Overshield drain, no HP cascade, no burn mark)", () => {
    const attacker = mech({ id: "A", weapons: [heatWeapon(3)] });
    // Target also carries an Overshield — heat must NOT drain it (heat isn't damage,
    // RAW p.105's shield-first rule never triggers for it), unlike kinetic/burn would.
    const target = mech({
      id: "B",
      over: { maxHeat: 6, maxStress: 4, armor: 2 },
      cur: { heat: 0, hp: 20, resources: { [OVERSHIELD_RESOURCE]: 5 } },
    });
    const state = arena(attacker, target);
    // d20=8 hits (evasion 8); flat bonus weapon draws no damage dice.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8])) }));

    const dmg = r.steps.find((s) => s.op === "damage");
    // Heat ignores armor (RAW "HEAT") — the recorded damage step shows armor 0 even
    // though the target carries armor 2.
    expect(dmg).toMatchObject({ op: "damage", dtype: "heat", preMitigation: 3, armor: 0, final: 3 });

    expect(r.steps.find((s) => s.op === "heat_delta")).toMatchObject({ target: "B", delta: 3 });
    // The negative space is the fix: no HP mutation, no shield drain, no burn mark.
    expect(r.steps.find((s) => s.op === "hp_delta")).toBeUndefined();
    expect(r.steps.find((s) => s.op === "resource_delta")).toBeUndefined();
    expect(r.steps.find((s) => s.op === "burn_set")).toBeUndefined();
    expect(r.steps.find((s) => s.op === "table_check")).toBeUndefined();

    const after = applyResolved(state, r.command.steps);
    expect(after.combatants.B!.current.heat).toBe(3);
    expect(after.combatants.B!.current.hp).toBe(20); // untouched.
    expect(after.combatants.B!.current.resources?.[OVERSHIELD_RESOURCE]).toBe(5); // undrained.
  });

  test("a heat hit that crosses the target's heat cap cascades into the Overheating/Stress table", () => {
    const attacker = mech({ id: "A", weapons: [heatWeapon(5)] });
    // B at heat 4/6 cap, 4 stress — +5 heat exceeds the cap (mirrors tables.test.ts's
    // "heat over the cap" case, driven this time through the full resolver).
    const target = mech({ id: "B", over: { maxHeat: 6, maxStress: 4 }, cur: { heat: 4, stress: 4, hp: 20 } });
    const state = arena(attacker, target);
    // d20=8 hits; flat weapon draws no damage dice; the Overheating check draws 1d6 = 5.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, /*overheat*/ 5])) }));

    const tc = r.steps.find((s) => s.op === "table_check");
    expect(tc && tc.op === "table_check" && tc.kind).toBe("overheating");
    expect(r.steps.find((s) => s.op === "stress_delta")).toMatchObject({ target: "B", delta: -1 });
    expect(r.steps.find((s) => s.op === "hp_delta")).toBeUndefined();

    const after = applyResolved(state, r.command.steps);
    expect(after.combatants.B!.current.stress).toBe(3);
    expect(after.combatants.B!.current.heat).toBe(3); // filled to 6, cleared, re-took the 3 over-cap excess.
  });

  test("a heat hit against a no-heat-cap target (Biological/object) converts to the RAW Energy-damage cascade, armor-mitigated", () => {
    const attacker = mech({ id: "A", weapons: [heatWeapon(3)] });
    // maxHeat omitted (no heat track at all — Biological/object) mirrors the frozen no-heat-track
    // signal; armor 1 so the conversion's own mitigation is visible.
    const target = mech({
      id: "B",
      over: { maxHeat: undefined, maxStress: undefined, armor: 1 },
      cur: { heat: 0, hp: 20 },
    });
    const state = arena(attacker, target);
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8])) }));

    // The primary `damage` step still records the ATTACK as heat-typed, armor-ignored.
    const heatStep = r.steps.find((s) => s.op === "damage" && s.dtype === "heat");
    expect(heatStep).toMatchObject({ dtype: "heat", preMitigation: 3, armor: 0, final: 3 });

    // `resolveHeatCascade` converts the no-track amount into a SEPARATE Energy `damage`
    // step, re-typed physical — armor now applies (RAW p.281).
    const energyStep = r.steps.find((s) => s.op === "damage" && s.dtype === "energy");
    expect(energyStep).toMatchObject({ dtype: "energy", preMitigation: 3, armor: 1, final: 2 });

    expect(r.steps.find((s) => s.op === "heat_delta")).toBeUndefined(); // no track to gain.
    expect(r.steps.find((s) => s.op === "hp_delta")).toMatchObject({ target: "B", delta: -2 });

    const after = applyResolved(state, r.command.steps);
    expect(after.combatants.B!.current.hp).toBe(18); // 20 - 2 (armor-mitigated conversion).
  });

  test("kinetic damage regression: still drains Overshield-then-HP, no heat/burn side effects", () => {
    const attacker = mech({ id: "A", weapons: [KINETIC_2D6] });
    const target = mech({ id: "B", cur: { hp: 20 } });
    const state = arena(attacker, target);
    const r = resolved(resolve({ state, intent: ATTACK({ weapon: "w_kinetic" }), input: diceInputSource(scriptedDiceSource([8, 3, 4])) }));
    const dmg = r.steps.find((s) => s.op === "damage");
    expect(dmg).toMatchObject({ op: "damage", dtype: "kinetic", final: 7 });
    expect(r.steps.find((s) => s.op === "hp_delta")).toMatchObject({ target: "B", delta: -7 });
    expect(r.steps.find((s) => s.op === "heat_delta")).toBeUndefined();
    expect(r.steps.find((s) => s.op === "burn_set")).toBeUndefined();
  });

  test("burn damage regression: still deals HP AND marks burn (armor-ignored)", () => {
    const burnWeapon: WeaponProfile = { ...KINETIC_2D6, id: "w_burn", damage: { count: 2, sides: 6, bonus: 0, type: "burn" } };
    const attacker = mech({ id: "A", weapons: [burnWeapon] });
    const target = mech({ id: "B", over: { armor: 2 }, cur: { hp: 20, burn: 0 } });
    const state = arena(attacker, target);
    const r = resolved(resolve({ state, intent: ATTACK({ weapon: "w_burn" }), input: diceInputSource(scriptedDiceSource([8, 3, 4])) }));
    const dmg = r.steps.find((s) => s.op === "damage");
    // Burn ignores armor — final equals preMitigation despite the target's armor 2.
    expect(dmg).toMatchObject({ op: "damage", dtype: "burn", preMitigation: 7, armor: 0, final: 7 });
    expect(r.steps.find((s) => s.op === "hp_delta")).toMatchObject({ target: "B", delta: -7 });
    expect(r.steps.find((s) => s.op === "burn_set")).toMatchObject({ target: "B", burn: 7, prev: 0 });
    expect(r.steps.find((s) => s.op === "heat_delta")).toBeUndefined();
  });
});
