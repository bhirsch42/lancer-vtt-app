/**
 * Entry test — "Stasis" (status marker, companion to `ms_stasis_generator` — HA Napoleon
 * LL1, systems.json:3458/3476). As of `ll0-dsl-primitives-7` this marker carries the RAW
 * BLANKET immunity `{kind:"all"}` — "gain Immunity to all damage and effects, and can't be
 * moved, targeted, or affected by any other character or effect". This entry test loads the
 * SHIPPED entry and proves the ONE scope is honored at every immunity read-site:
 * status-add, damage-mitigate, tech-action, forced-move ("can't be moved"), and the targeting
 * gate ("can't be targeted"). The one Stasis sub-clause NOT modeled here is the per-scene
 * usage cap (ms_stasis_generator's remaining filed demand `per_target_scene_use_cap`).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import {
  hasBlanketImmunity,
  immuneToDamage,
  immuneToTechAction,
  interpretEffect,
  refereeIntent,
  statusBlockedByImmunity,
  SEED_OVERLAY,
  type GenericResolutionIntent,
} from "@lancer-vtt/rules";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "Stasis";

function mech(id: string, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [{ id: "w_k", name: "Kinetic", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }] },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe('entry test: "Stasis" — blanket immunity honored at every read-site', () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
  const stasised = (): EncounterState => arena(mech("A"), mech("B", [{ name: "Stasis", expiry: { kind: "turn", edge: "end", who: "target" } }]));

  test("the shipped entry schema-validates and is the bare {kind:\"all\"} blanket modifier", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [{ kind: "modifier", mod: { immunity: [{ kind: "all" }] } }],
    });
  });

  test("hasBlanketImmunity is true for a Stasis'd combatant, false for an unmarked one (control)", () => {
    expect(hasBlanketImmunity({ state: stasised(), targetId: "B", overlay })).toBe(true);
    expect(hasBlanketImmunity({ state: arena(mech("B")), targetId: "B", overlay })).toBe(false);
  });

  test("read-site: blocks EVERY damage type", () => {
    const s = stasised();
    for (const dtype of ["kinetic", "energy", "explosive", "burn", "heat"] as const) {
      expect(immuneToDamage({ state: s, targetId: "B", dtype, overlay })).toBe(true);
    }
  });

  test("read-site: blocks EVERY named status (no name list — RAW's \"all effects\")", () => {
    const s = stasised();
    for (const name of ["Impaired", "Stunned", "Jammed", "Some Homebrew Status"]) {
      expect(statusBlockedByImmunity({ state: s, targetId: "B", name, overlay })).toBe(true);
    }
  });

  test("read-site: blocks EVERY tech action id", () => {
    const s = stasised();
    for (const action of ["act_invade", "act_scan", "act_lock_on", "act_bolster"]) {
      expect(immuneToTechAction({ state: s, targetId: "B", actionId: action, overlay })).toBe(true);
    }
  });

  test("read-site: 'can't be moved' — a forced_move against a Stasis'd target emits no step, surfaces an IMMUNE warning", () => {
    const s = stasised();
    const r = interpretEffect(
      [{ op: "forced_move", dist: 3, target: "target" }],
      { state: s, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([]), overlay },
    );
    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.includes("IMMUNE") && w.includes("can't be moved"))).toBe(true);
  });

  test("read-site: 'can't be targeted' — a direct attack on a Stasis'd target is rejected before resolution", () => {
    const attack: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
    const plan = refereeIntent(stasised(), attack as GenericResolutionIntent, {
      actorId: "A",
      dice: scriptedDiceSource([15, 4, 4]),
      overlay,
      checkpointConsumers: [],
    });
    expect(plan.rejection).toBeDefined();
    expect(plan.rejection!.message).toContain("can't be targeted");
  });

  test("control: WITHOUT the entity in the overlay, the carried status name resolves to nothing (honest degrade)", () => {
    const s = stasised();
    expect(hasBlanketImmunity({ state: s, targetId: "B", overlay: SEED_OVERLAY })).toBe(false);
    expect(immuneToDamage({ state: s, targetId: "B", dtype: "kinetic", overlay: SEED_OVERLAY })).toBe(false);
  });
});
