/**
 * Entry test — "Bondmate" (status marker, migrated from seedEntries.ts's BONDMATE const —
 * `sidecar-runtime-loading` Phase 2). Talent `t_bonded` rank 2 "Sundance" (Intercede),
 * RAW: "You are adjacent to your Bondmate (pilot or mech) and they take damage from a
 * source within your line of sight... You may take the damage instead." Modeled as a
 * `protector: true` optional `on_damage_taken` clause carrying `redirect_pending_damage`
 * — fires off the PROTECTOR's own carried status, moving the hit's FULL pre-mitigation
 * damage to the protector (who mitigates with its OWN Armor/Resistance).
 *
 * No separate id-keyed action entry exists for this marker (set via the CLI's
 * `status add --partner`). Mirrors
 * `packages/rules/src/encounter/resolve.p3.test.ts`'s "Intercede" worked shape.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const KINETIC_2D6: WeaponProfile = { id: "w_kinetic", name: "Kinetic 2d6", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

type UnitArgs = { id: string; x: number; y: number; statuses?: Combatant["statuses"]; pilotEffectIds?: string[] };
function unit(args: UnitArgs): Combatant {
  const { id, x, y, statuses = [], pilotEffectIds } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [KINETIC_2D6], ...(pilotEffectIds ? { pilotEffectIds } : {}) },
    current: { hp: 20, heat: 0 },
    statuses,
    pos: squareCell(x, y),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

describe('entry test: "Bondmate" — Intercede redirects the FULL hit to the adjacent protector', () => {
  const shipped = loadEntry("Bondmate");

  test("the shipped entry schema-validates and is the protector-class optional redirect", () => {
    expect(shipped).toEqual({
      id: "Bondmate",
      effects: [
        {
          kind: "triggered",
          on: "damage",
          optional: true,
          protector: true,
          condition: { op: "has_effect_id", who: "self", id: "t_bonded:2" },
          name: "intercede",
          effect: [{ op: "redirect_pending_damage" }],
        },
      ],
    });
  });

  test("accept: the FULL pre-mitigation damage redirects to the protector, who mitigates with its OWN armor; the Bondmate takes NOTHING", () => {
    // A(attacker, 0,0) hits B(Bondmate/target, 5,0); C(protector, 1,0) is adjacent to B, LoS to A.
    const state = arena(
      unit({ id: "A", x: 0, y: 0 }),
      unit({ id: "B", x: 5, y: 0 }),
      unit({ id: "C", x: 6, y: 0, statuses: [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner: "B" }], pilotEffectIds: ["t_bonded:2"] }),
    );
    const overlay = { ...SEED_OVERLAY, Bondmate: shipped };
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, choices: { "brace:B": "decline", "C#0:C": "use" } };
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([8, 3, 4])), actorId: "authority", effects: { interactive: false, overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const [targetDamage, protectorDamage] = r.steps.filter((s): s is DamageStep => s.op === "damage");
    expect(targetDamage?.preMitigation).toBe(0); // NOT ceil(7/2) — the full amount moved, never a split
    expect(protectorDamage?.preMitigation).toBe(7);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(20); // the Bondmate took nothing
    expect(applied.combatants.C!.current.hp).toBe(13); // the protector took the full 7
  });

  test("decline: the Bondmate takes the hit in full, the protector is untouched", () => {
    const state = arena(
      unit({ id: "A", x: 0, y: 0 }),
      unit({ id: "B", x: 5, y: 0 }),
      unit({ id: "C", x: 6, y: 0, statuses: [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner: "B" }], pilotEffectIds: ["t_bonded:2"] }),
    );
    const overlay = { ...SEED_OVERLAY, Bondmate: shipped };
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, choices: { "brace:B": "decline", "C#0:C": "decline" } };
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([8, 3, 4])), actorId: "authority", effects: { interactive: false, overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(13); // B took the full 7
    expect(applied.combatants.C!.current.hp).toBe(20); // the protector untouched
  });
});
