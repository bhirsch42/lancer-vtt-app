/**
 * Entry test — `t_vanguard:1` (Vanguard rank 1 "Handshake Etiquette").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_vanguard.ranks[0].active_effects[0]): "Gain +1
 * Accuracy when using CQB weapons to attack targets within Range 3." — condition "You attack with
 * a CQB weapon at a target within Range 3", frequency "1/round". Two independent facts gate the
 * bonus (weapon class + map range), PLUS a 1/round cap on top:
 *   `match.weaponType: "CQB"` + `condition: range_to { who: "target", relativeTo: "self", max: 3 }`,
 *   with `consumeResourceOnApply: { key: "t_vanguard:1", max: 1 }` on the `mod` (the automatic,
 *   facet-driven cap — no `and`-composition needed for it, per `modifier_consume_resource_on_apply`'s
 *   own doc, `atoms.ts`).
 *
 * **The mechanism:** `weapon_type` is threaded onto `PredicateContext` (Phase B). The Range-3 gate
 * reads the live map through `range_to` (an unplaced combatant reads false), so this test places
 * the combatants: B 3 cells from A is within Range 3, 5 cells is not. The cap mechanism
 * (`consumeResourceOnApply`) is gated+consumed inside `foldModifiers` (`modifiers.ts`), pinned by
 * `resourceCap.test.ts`'s pure unit floor — this entry test proves it end-to-end through the real
 * `resolve()` pipeline instead.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  resourceCapKey,
  squareCell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_vanguard:1";
const CAP_KEY = resourceCapKey(ENTITY_ID);

/** A CQB-classed weapon — every fact matches. */
const CQB_WEAPON: WeaponProfile = {
  id: "mw_plain_cqb",
  name: "Plain CQB Weapon",
  type: "CQB",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }],
};

/** Correct range, WRONG class (Rifle, not CQB) — isolates the `weapon_type` conjunct. */
const RIFLE_WEAPON: WeaponProfile = {
  id: "mw_plain_rifle",
  name: "Plain Rifle",
  type: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function attacker(
  id: string,
  opts: { weapons: WeaponProfile[]; pilotEffectIds?: string[]; resources?: Record<string, number>; pos?: Combatant["pos"] },
): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: opts.weapons,
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: [],
    ...(opts.pos !== undefined ? { pos: opts.pos } : {}),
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

function toHitOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

/**
 * Fire A's weapon at B, with A carrying the Vanguard rank-1 pilot effect. `inRange3` places B 3
 * cells from A (within Range 3) or 5 cells away (outside it) on the live map. `resources`
 * presets A's per-round cap counter BEFORE this attack (absent ⇒ cap unused this round).
 */
function fireAt(
  weapon: WeaponProfile,
  inRange3: boolean,
  opts: { overlay: Record<string, OverlayEntry>; resources?: Record<string, number> },
): Resolved {
  const state = arena(
    attacker("A", { weapons: [weapon], pilotEffectIds: [ENTITY_ID], resources: opts.resources, pos: squareCell(0, 0) }),
    attacker("B", { weapons: [], pos: squareCell(inRange3 ? 3 : 5, 0) }),
  );
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: "A",
    target: { kind: "unit", id: "B" },
    weapon: weapon.id,
    accuracy: 0,
  };
  const r = resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource([10, 3, 4])),
    actorId: "authority",
    effects: { overlay: opts.overlay },
  });
  return resolved(r);
}

describe("t_vanguard:1 — +1 Accuracy (1/round) on a CQB attack within Range 3", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the capped compound modifier", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          match: { family: "attack", weaponType: "CQB" },
          condition: { op: "range_to", who: "target", relativeTo: "self", max: 3 },
          mod: {
            attackerAccuracy: 1,
            consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          },
        },
      ],
    });
  });

  test("BOTH facts true (CQB weapon, target in Range 3), cap unused this round: the +1 Accuracy lands and the cap is spent", () => {
    const r = fireAt(CQB_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(toHit.accuracy).toBeGreaterThan(0);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("control: WRONG weapon class (Rifle, not CQB) → no bonus, nothing consumed (the weapon_type conjunct holds)", () => {
    const r = fireAt(RIFLE_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("control: CQB weapon but target NOT in Range 3 → no bonus, nothing consumed (the range_to conjunct holds)", () => {
    const r = fireAt(CQB_WEAPON, false, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap: the 1/round budget already spent this round REFUSES the (2nd) application entirely — no bonus, no further consume", () => {
    const r = fireAt(CQB_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, resources: { [CAP_KEY]: 1 } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0); // refused entirely, not a partial fold
    expect(toHit.accuracy).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap resets next round: with the counter back at 0 (mirroring the fired round_start sweep), the bonus is available again", () => {
    const r = fireAt(CQB_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, resources: { [CAP_KEY]: 0 } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("control: without the entity in the overlay, a matching attack gets nothing (honest degrade)", () => {
    const r = fireAt(CQB_WEAPON, true, { overlay: { ...SEED_OVERLAY } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});
