/**
 * Entry test — `tg_set_damage_type` (Set Damage Type, the Light / Medium / Heavy Signature, Core
 * p.113): "When a signature weapon is acquired, choose its damage type – Explosive, Energy, or
 * Kinetic." Developer ruling 2026-10-10: picked freely while editing the pilot, and the attack uses
 * it with no prompt; unpicked, the per-attack pick stays.
 *
 * The pick is the pilot's roster record (`PilotData.gearDamageTypes`), frozen by a real `spawnPilot`
 * (`freezePilotGearWeapons`) and fired through `refereeIntent`:
 * - picked Energy: the attack resolves without a damage-type choice and deals Energy;
 * - unpicked: the same attack halts on the damage-type prompt;
 * - a pick for one Signature leaves another held Signature Variable.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, squareCell, type ChosenDamageType, type Combatant, type DamageStep, type PilotData } from "@lancer-vtt/domain";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, spawnPilot, type GenericResolutionIntent } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant } from "../_helpers/test-helpers";

const compendium = loadCoreCompendium();

function pilot(gearDamageTypes?: Record<string, ChosenDamageType>): Combatant {
  const data = {
    id: "p-A",
    callsign: "A",
    name: "A",
    level: 1,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: ["pg_light_signature", "pg_medium_signature"],
    ...(gearDamageTypes ? { gearDamageTypes } : {}),
    printedMechs: {},
    mechs: [],
    owner: "actor-1",
  } as PilotData;
  const r = spawnPilot({ combatantId: "A", pilotData: data, compendium });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

/** Fire the Light Signature (`pilotgear:0`) at B, adjacent, with no damage-type choice. */
function fire(a: Combatant) {
  const b = combatant("B", { allegiance: "npc", pos: squareCell(1, 0), evasion: 5 });
  const s = unwrap(applyEncounter(arena(a, b), { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "pilotgear:0", accuracy: 0 };
  return refereeIntent(s, intent as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource([15, 1]), overlay: SEED_OVERLAY, checkpointConsumers: [] });
}

describe("tg_set_damage_type — the Signature's picked damage type, frozen from the roster", () => {
  test("picked Energy: frozen onto the weapon, and the attack deals Energy with no prompt", () => {
    const a = pilot({ pg_light_signature: "energy" });
    expect(a.base.weapons!.map((w) => [w.id, w.damage.type])).toEqual([
      ["pg_light_signature", "energy"],
      ["pg_medium_signature", "variable"],
    ]);
    const plan = fire(a);
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    const commands = plan.entries.flatMap((e) => (e.command.type === "batch" ? e.command.commands : [e.command]));
    const damage = commands.flatMap((c) => (c.type === "apply_resolved" ? (c.steps as { op: string }[]) : [])).filter((st): st is DamageStep => st.op === "damage");
    expect(damage.map((d) => d.dtype)).toEqual(["energy"]);
    expect(plan.finalState.combatants.B!.current.hp).toBeLessThan(20);
  });

  test("unpicked: the attack halts on the per-attack damage-type prompt", () => {
    const plan = fire(pilot());
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeDefined();
    expect(JSON.stringify(plan.needsDecision)).toContain("damage_type:");
  });
});
