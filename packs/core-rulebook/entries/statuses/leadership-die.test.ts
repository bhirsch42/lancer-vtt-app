/**
 * Entry test — "Leadership Die" (status marker, migrated from seedEntries.ts's
 * LEADERSHIP_DIE const — `sidecar-runtime-loading` Phase 2). Talent `t_leader` rank 3
 * "Inspiring Presence" (RAW): "Allies that have your Leadership Dice can expend them to
 * reduce damage by -1d6 when taking damage..." Modeled as an optional `on_damage_taken`
 * offer: accepting expends the die (resource -1), clears the marker, and rolls 1d6
 * through `reduce_pending_damage` (subtracts from the hit's POST-mitigation damage,
 * floored at 0).
 *
 * Name-keyed status marker: its id is the literal display name. Mirrors
 * `packages/rules/src/encounter/resolve.p2.test.ts`'s "Inspiring Presence" worked shape.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type ResourceDeltaStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const KINETIC_2D6: WeaponProfile = { id: "w_kinetic", name: "Kinetic 2d6", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

function unit(id: string, opts: { statuses?: Combatant["statuses"]; resources?: Record<string, number> } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [KINETIC_2D6] },
    current: { hp: 20, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: opts.statuses ?? [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

describe('entry test: "Leadership Die" — the optional on_damage_taken reduce offer', () => {
  const shipped = loadEntry("Leadership Die");

  test("the shipped entry schema-validates and is the optional reduce_pending_damage offer", () => {
    expect(shipped).toEqual({
      id: "Leadership Die",
      effects: [
        {
          kind: "triggered",
          on: "damage",
          optional: true,
          effect: [
            { op: "add_resource", key: "leadership_die", delta: -1, target: "self" },
            { op: "remove_status", status: "Leadership Die", target: "self" },
            { op: "reduce_pending_damage", dice: { count: 1, sides: 6 } },
          ],
        },
      ],
    });
  });

  test("accepting expends the die, rolls 1d6, and subtracts POST-mitigation damage", () => {
    const state = arena(unit("A"), unit("B", { statuses: [{ name: "Leadership Die", expiry: { kind: "until_removed" } }], resources: { leadership_die: 1 } }));
    const overlay = { ...SEED_OVERLAY, "Leadership Die": shipped };
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, choices: { "brace:B": "decline", "B#0:B": "use" } };
    // to-hit d20=8 hits exactly (evasion 8). damage 2d6 = 3+4 = 7 pre-mit. reduce roll 1d6 = 5.
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([8, 3, 4, 5])), actorId: "authority", effects: { interactive: false, overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const dmg = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(dmg?.preMitigation).toBe(7);
    expect(dmg?.final).toBe(2); // 7 - 5 = 2

    const consumed = r.steps.find((s): s is ResourceDeltaStep => s.op === "resource_delta" && s.key === "leadership_die");
    expect(consumed).toMatchObject({ delta: -1 });
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === "Leadership Die")).toBe(true);
  });

  test("declining the offer takes the hit in full — the die + status are untouched", () => {
    const state = arena(unit("A"), unit("B", { statuses: [{ name: "Leadership Die", expiry: { kind: "until_removed" } }], resources: { leadership_die: 1 } }));
    const overlay = { ...SEED_OVERLAY, "Leadership Die": shipped };
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, choices: { "brace:B": "decline", "B#0:B": "decline" } };
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([8, 3, 4])), actorId: "authority", effects: { interactive: false, overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.find((s): s is DamageStep => s.op === "damage")?.final).toBe(7);
    expect(r.steps.some((s) => s.op === "resource_delta")).toBe(false);
  });
});
