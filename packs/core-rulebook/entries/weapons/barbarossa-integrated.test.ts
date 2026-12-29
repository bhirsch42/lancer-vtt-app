/**
 * Entry test — `mw_barbarossa_integrated` (Apocalypse Rail): a multi-profile weapon whose firing
 * tier is the current Apocalypse Die (counts DOWN 4->1 as it charges); after an attack the die
 * resets to 4, once per attack, hit or miss. The on-hit character rider is PER-TIER: Charge Rail 1
 * grants Shredded+Stunned, Charge Rail 2 Shredded+Impaired, Charge Rail 3 neither (its effect only
 * damages objects/terrain and leaves a cloud). Each tier's on-hit clause reads the pre-attack
 * `apocalypse_die`; the reset runs on the after-attack phase, once every target has resolved.
 *
 * Follows `packages/rules/src/encounter/seedEntitiesV1.test.ts`'s shape (D6 selection-by-state):
 * the die value picks the Charge-Rail profile via `selectProfileByState`; the profile's own damage
 * dice size the resulting hit.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type DamageStep,
  type ResourceSetStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

/** The Apocalypse Rail as a frozen multi-profile weapon: default (unfireable) + cr3/cr2/cr1. */
const APOC_RAIL: WeaponProfile = {
  id: "mw_barbarossa_integrated",
  name: "Apocalypse Rail",
  damage: { count: 0, sides: 0, bonus: 0, type: "explosive" }, // default "cannot be fired"
  ap: true,
  overkill: false,
  reliable: 0,
  profiles: [
    { id: "mw_barbarossa_integrated__charge_rail_3", name: "Charge Rail: 3", damage: { count: 2, sides: 6, bonus: 0, type: "explosive" }, ap: true, overkill: false, reliable: 0 },
    { id: "mw_barbarossa_integrated__charge_rail_2", name: "Charge Rail: 2", damage: { count: 3, sides: 6, bonus: 0, type: "explosive" }, ap: true, overkill: false, reliable: 0 },
    { id: "mw_barbarossa_integrated__charge_rail_1", name: "Charge Rail: 1", damage: { count: 4, sides: 6, bonus: 0, type: "explosive" }, ap: true, overkill: false, reliable: 0 },
  ],
};

function mech(id: string, opts: { resources?: Record<string, number>; save?: number } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 30, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [APOC_RAIL] },
    current: { hp: 30, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_barbarossa_integrated", accuracy: 0 };

describe("mw_barbarossa_integrated — D6 profile selection + die reset + on-hit riders", () => {
  const shipped = loadEntry("mw_barbarossa_integrated");

  test("the shipped entry schema-validates as select + one after-phase die reset + per-tier on-hit riders", () => {
    expect(shipped).toEqual({
      id: "mw_barbarossa_integrated",
      effects: [
        {
          kind: "select",
          select: {
            op: "select_profile",
            resource: "apocalypse_die",
            who: "self",
            tiers: [
              { at: 3, profile: "mw_barbarossa_integrated__charge_rail_3" },
              { at: 2, profile: "mw_barbarossa_integrated__charge_rail_2" },
              { at: 1, profile: "mw_barbarossa_integrated__charge_rail_1" },
            ],
            fallback: "mw_barbarossa_integrated",
          },
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "after" },
          effect: [{ op: "set_resource", key: "apocalypse_die", val: 4, target: "self" }],
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
          condition: { op: "resource", who: "self", key: "apocalypse_die", cmp: "==", value: 1 },
          effect: [
            { op: "add_status", status: "Shredded", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
            { op: "add_status", status: "Stunned", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
          ],
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
          condition: { op: "resource", who: "self", key: "apocalypse_die", cmp: "==", value: 2 },
          effect: [
            { op: "add_status", status: "Shredded", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
            { op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
          ],
        },
      ],
    });
  });

  test("die=2 selects Charge Rail: 2 (3d6); after the hit the die resets to 4; Shredded+Impaired land", () => {
    const state = arena(mech("A", { resources: { apocalypse_die: 2 } }), mech("B", { save: 0 }));
    const overlay = { ...SEED_OVERLAY, mw_barbarossa_integrated: shipped };
    const r = resolved(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([15, 4, 4, 4])), actorId: "authority", effects: { overlay } }));

    const dmg = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(dmg).toMatchObject({ dice: [4, 4, 4], ap: true, final: 12 }); // cr2's 3d6, AP ignores 0 armor anyway

    const reset = r.steps.find((s): s is ResourceSetStep => s.op === "resource_set");
    expect(reset).toMatchObject({ key: "apocalypse_die", val: 4, prev: 2, target: "A" });

    const adds = r.steps.filter((s) => s.op === "status_add").map((s: { status: string }) => s.status);
    expect(adds).toEqual(["Shredded", "Impaired"]);
  });

  test("die=1 selects Charge Rail: 1 (the biggest tier, 4d6); Shredded+Stunned land (not Impaired)", () => {
    const state = arena(mech("A", { resources: { apocalypse_die: 1 } }), mech("B", { save: 0 }));
    const overlay = { ...SEED_OVERLAY, mw_barbarossa_integrated: shipped };
    const r = resolved(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([15, 5, 5, 5, 5])), actorId: "authority", effects: { overlay } }));
    expect(r.steps.find((s) => s.op === "damage")).toMatchObject({ dice: [5, 5, 5, 5] });

    const reset = r.steps.find((s): s is ResourceSetStep => s.op === "resource_set");
    expect(reset).toMatchObject({ key: "apocalypse_die", val: 4, prev: 1, target: "A" });

    const adds = r.steps.filter((s) => s.op === "status_add").map((s: { status: string }) => s.status);
    expect(adds).toEqual(["Shredded", "Stunned"]);
  });

  test("die=3 selects Charge Rail: 3 (2d6); the die still resets to 4, but NEITHER status rider lands", () => {
    const state = arena(mech("A", { resources: { apocalypse_die: 3 } }), mech("B", { save: 0 }));
    const overlay = { ...SEED_OVERLAY, mw_barbarossa_integrated: shipped };
    const r = resolved(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([15, 3, 3])), actorId: "authority", effects: { overlay } }));
    expect(r.steps.find((s) => s.op === "damage")).toMatchObject({ dice: [3, 3] });

    const reset = r.steps.find((s): s is ResourceSetStep => s.op === "resource_set");
    expect(reset).toMatchObject({ key: "apocalypse_die", val: 4, prev: 3, target: "A" });

    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
  });

  test("RAW \"After an attack\": a MISS still resets the die to 4, and lands no status", () => {
    const state = arena(mech("A", { resources: { apocalypse_die: 2 } }), mech("B", { save: 0 }));
    const overlay = { ...SEED_OVERLAY, mw_barbarossa_integrated: shipped };
    const r = resolved(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([2, 4, 4, 4])), actorId: "authority", effects: { overlay } }));
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    const resets = r.steps.filter((s): s is ResourceSetStep => s.op === "resource_set");
    expect(resets).toHaveLength(1);
    expect(resets[0]).toMatchObject({ key: "apocalypse_die", val: 4, prev: 2, target: "A" });
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
  });

  test("the real Blast 2 area attack: ONE reset for the whole attack (not one per hit), and each caught target's tier-2 riders read the pre-attack die (hit V1 and V2 get them, missed V3 does not)", () => {
    const blast = [{ kind: "range" as const, val: 25 }, { kind: "blast" as const, val: 2 }];
    const areaRail: WeaponProfile = { ...APOC_RAIL, range: blast, profiles: APOC_RAIL.profiles!.map((p) => ({ ...p, range: blast })) };
    const at = (c: Combatant, x: number, y: number): Combatant => ({ ...c, pos: { grid: "square", x, y } });
    const withRail = (c: Combatant): Combatant => ({ ...c, base: { ...c.base, weapons: [areaRail] } });
    const state = arena(at(withRail(mech("A", { resources: { apocalypse_die: 2 } })), 0, 0), at(mech("V1"), 10, 10), at(mech("V2"), 11, 10), at(mech("V3"), 9, 10));
    const overlay = { ...SEED_OVERLAY, mw_barbarossa_integrated: shipped };
    const intent: RequestAttack = { ...ATTACK, target: { kind: "cell", cell: { grid: "square", x: 10, y: 10 } } };
    // Shared pool 3d6 (4,4,4), its crit extension 3d6 (1,1,1), then V1's and V2's d20 15 (hits), then V3's d20 2 (miss).
    const r = resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([4, 4, 4, 1, 1, 1, 15, 15, 2])), actorId: "authority", effects: { overlay } }));
    expect(r.steps.filter((s) => s.op === "to_hit").map((s) => [(s as { target: string }).target, (s as { result: string }).result])).toEqual([
      ["V1", "hit"],
      ["V2", "hit"],
      ["V3", "miss"],
    ]);
    expect(r.steps.filter((s) => s.op === "resource_set")).toHaveLength(1);
    const adds = r.steps.filter((s) => s.op === "status_add") as { status: string; target: string }[];
    expect(adds.map((a) => [a.target, a.status])).toEqual([
      ["V1", "Shredded"],
      ["V1", "Impaired"],
      ["V2", "Shredded"],
      ["V2", "Impaired"],
    ]);
  });

  test("control: without the shipped entry, the die value is ignored — the default (unfireable) profile fires instead", () => {
    const state = arena(mech("A", { resources: { apocalypse_die: 1 } }), mech("B", { save: 0 }));
    const r = resolved(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([15])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }));
    expect(r.steps.find((s) => s.op === "damage")).toMatchObject({ dice: [] }); // 0-count default profile
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
  });
});
