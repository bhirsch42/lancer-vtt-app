/**
 * Entry test — `t_tactician:1` (Tactician rank 1 "Opportunist", `ll0-dsl-primitives-2` Phase F
 * pack re-author — REPLACES the prior `spatial`-stopgap entry test).
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_tactician.ranks[0].active_effects[0]):
 * "1/round, gain +1 Accuracy on any melee attack if at least one allied character is Engaged
 * with your target." — condition "You make a melee attack and at least one allied character
 * is Engaged with your target", frequency "1/round". Two independent facts gate the bonus
 * (the melee fact + the existential ally-Engaged fact), PLUS a 1/round cap on top:
 *   `match: { family: "attack", weaponType: "Melee" }` + `condition: exists_ally(who:"attacker",
 *   rel:"adjacent", relativeTo:"target")`, with `consumeResourceOnApply: { key: "t_tactician:1",
 *   max: 1 }` on the `mod`.
 *
 * **The mechanism (verified before writing this entry test):** `exists_ally` is a NEW existential-
 * spatial predicate (Phase F) reading REAL map geometry (`combatantRange`, `sideOf` allegiance,
 * `who` excluded from its own ally search) — NOT the recorded-input `spatial` op the prior
 * authoring stood in with (`spatial{rel:'adjacent', id:'ally_engaged_with_target'}`, a GM-
 * recorded fact; that op has since been deleted). The live-map read is why this clause
 * classifies `tier: mechanized`. Engaged is modeled as footprint-adjacency
 * throughout (`rel: "adjacent"`, `predicate.ts`'s own doc comment), the same convention
 * `interpret.test.ts`'s "exists_ally predicate" describe block pins with the exact
 * `who:"attacker", relativeTo:"target"` shape this entry test drives end-to-end.
 *
 * **`trigger-event-families` Phase 2 tail-2 melee fix:** the melee gate moved off the
 * mechanical `not(ranged_attack)` conjunct (which a tech attack also satisfies, over-granting)
 * onto the honest positive `match.weaponType: "Melee"` — RAW says "melee attack" explicitly.
 * The cap mechanism (`consumeResourceOnApply`) is gated+consumed inside `foldModifiers`
 * (`modifiers.ts`), pinned by `resourceCap.test.ts`'s pure unit floor — this entry test proves it
 * end-to-end through the real `resolve()` pipeline, mirroring `talents/vanguard.1.test.ts`'s
 * cap-proof structure.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  resourceCapKey,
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

const ENTITY_ID = "t_tactician:1";
const CAP_KEY = resourceCapKey(ENTITY_ID);

/** A plain melee weapon (no `range` — `isRangedAttack` reads that absence as melee; compendium `type: "Melee"` drives the native `weaponType` match). */
const MELEE_WEAPON: WeaponProfile = {
  id: "mw_plain_melee",
  name: "Plain Melee Weapon",
  type: "Melee",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** The same profile, ranged — the melee-gate control (`weaponType: "Melee"`, `type: "Rifle"` here). */
const RANGED_WEAPON: WeaponProfile = {
  id: "mw_plain_ranged",
  name: "Plain Ranged Weapon",
  type: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function combatant(
  id: string,
  opts: { weapons?: WeaponProfile[]; pilotEffectIds?: string[]; resources?: Record<string, number>; allegiance?: "pc" | "npc"; pos?: Combatant["pos"] },
): Combatant {
  return {
    id,
    kind: opts.allegiance === "npc" ? "npc" : "mech",
    name: id,
    base: {
      allegiance: opts.allegiance ?? "pc",
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: opts.weapons ?? [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 20, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: [],
    ...(opts.pos !== undefined ? { pos: opts.pos } : {}),
  };
}

/** `emptyEncounter`'s hex-grid mode — needed for `combatantRange`/live `exists_ally` geometry. */
function hexArena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena", "2d-hex");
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
 * Fire A's weapon at B (a hostile NPC), with A carrying the Tactician rank-1 pilot effect.
 * `allyAdjacentToTarget` places (or omits) a THIRD, allied ("pc") combatant adjacent to B on
 * the real hex grid — driving `exists_ally`'s live geometry, not a recorded fact. `resources`
 * presets A's per-round cap counter BEFORE this attack (absent ⇒ cap unused this round).
 */
function fireAt(
  weapon: WeaponProfile,
  allyAdjacentToTarget: boolean,
  opts: { overlay: Record<string, OverlayEntry>; resources?: Record<string, number> },
): Resolved {
  const combatants = [
    combatant("A", { weapons: [weapon], pilotEffectIds: [ENTITY_ID], resources: opts.resources, pos: hexCell(0, 0, 0) }),
    combatant("B", { allegiance: "npc", pos: hexCell(5, 0, -5) }),
  ];
  if (allyAdjacentToTarget) {
    combatants.push(combatant("C", { pos: hexCell(6, 0, -6) })); // adjacent to B (distance 1), allied to A
  }
  const state = hexArena(...combatants);
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weapon.id, accuracy: 0 };
  const r = resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource([10, 3, 4])),
    actorId: "authority",
    effects: { overlay: opts.overlay },
  });
  return resolved(r);
}

describe("t_tactician:1 — Opportunist's +1 melee Accuracy (1/round) when an ally is Engaged with the target", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the capped compound modifier (native exists_ally)", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          match: { family: "attack", weaponType: "Melee" },
          condition: { op: "exists_ally", who: "attacker", rel: "adjacent", relativeTo: "target" },
          mod: {
            attackerAccuracy: 1,
            consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          },
        },
      ],
    });
  });

  test("MELEE attack + an ally genuinely adjacent to the target (live map geometry), cap unused: the +1 Accuracy lands and the cap is spent", () => {
    const r = fireAt(MELEE_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(toHit.accuracy).toBeGreaterThan(0);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("control: no ally adjacent to the target → no bonus, nothing consumed (the exists_ally conjunct holds)", () => {
    const r = fireAt(MELEE_WEAPON, false, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("control: RANGED attack + an ally adjacent to the target → no bonus (the melee weaponType:'Melee' match holds)", () => {
    const r = fireAt(RANGED_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap: the 1/round budget already spent this round REFUSES the (2nd) application entirely — no bonus, no further consume", () => {
    const r = fireAt(MELEE_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, resources: { [CAP_KEY]: 1 } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0); // refused entirely, not a partial fold
    expect(toHit.accuracy).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap resets next round: with the counter back at 0 (mirroring the fired round_start sweep), the bonus is available again", () => {
    const r = fireAt(MELEE_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, resources: { [CAP_KEY]: 0 } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("control: without the entity in the overlay, a matching attack gets nothing (honest degrade)", () => {
    const r = fireAt(MELEE_WEAPON, true, { overlay: { ...SEED_OVERLAY } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});
