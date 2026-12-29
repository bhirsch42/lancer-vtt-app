/**
 * Entry test — `t_combined_arms:1` (Combined Arms rank 1 "Shield of Blades").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_combined_arms.ranks[0]): "As long as you're
 * Engaged, you and any allies adjacent to you count as having soft cover." Two halves, BOTH
 * mechanized now:
 *   - **SELF**: the carrier itself, while Engaged, counts
 *     as having soft cover against ranged attacks — `-1 targetAccuracy`, gated
 *     `and(has_status(who:"target", status:"Engaged"), ranged_attack)`.
 *   - **ALLY PROPAGATION** (`LL0 DSL Primitives III`, P4, `confer_modifier_to_adjacent_allies`):
 *     a SECOND `modifier` clause, `confer:"adjacent_allies"` (the additive, self-INCLUSIVE value
 *     — `dsl-vocabulary-convergence` Phase 3 unified this alongside a sibling
 *     `"adjacent_allies_only"` ally-EXCLUSIVE value onto the same field; Shield of Blades' RAW
 *     text, "YOU and adjacent allies," is genuinely self-inclusive, so it keeps the plain value —
 *     contrast `t_spotter:1`'s Particularize, which uses `"adjacent_allies_only"`), gated
 *     `and(has_status(who:"partner", status:"Engaged"), ranged_attack)` — `who:"partner"`
 *     resolves to the GRANTING CARRIER's id (not the ally-under-attack's), matching RAW's "as
 *     long as YOU'RE Engaged." Adjacency ("allies adjacent to you") is enforced structurally by
 *     `gatherConferredModifiers` (footprint-adjacent, same-side only), not re-checked here.
 *
 * **The self-half mechanism:** the modifier is gathered off the DEFENDER's (not the attacker's)
 * own `pilotEffectIds` — `resolve.ts`'s to-hit fold calls `seedPilotModifiers(target.id,
 * target.base.pilotEffectIds, overlay)` symmetrically with the attacker's own gather, so a
 * target-carried talent folds into `statusAccuracy.target` exactly like Lock On's
 * `targetAccuracy: 1` does (signed from the attacker's perspective — Lock On's `+1` helps the
 * attacker, Shield of Blades' `-1` hurts it, i.e. real soft cover). `who:"target"` resolves to
 * the CARRIER's own id in this fold, so `has_status(who:"target", status:"Engaged")` correctly
 * reads "is the carrier itself Engaged."
 *
 * **The confer mechanism:** `gatherConferredModifiers` (`loader.ts`) scans every other
 * footprint-adjacent, same-side combatant for `confer:"adjacent_allies"`-marked modifier
 * effects, re-emitting them bound to the ally with `partner` = the granting carrier's id — the
 * SAME per-modifier `partner` context-override seam `reactive-defenses-content` P3 built for
 * Projected Shield. This SPECIFIC construction (`who:"partner"` for Shield of Blades' Engaged
 * check) is named verbatim as the worked example in `atoms.ts`'s `ModifierEffect.confer` doc
 * comment, and mirrors `resolve.p4Primitives.test.ts`'s own `SHIELD_OF_BLADES` synthetic fixture.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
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

const ENTITY_ID = "t_combined_arms:1";

/** A ranged weapon — carries `range`, so `isRangedAttack` (and `!intent.tech`) reads true. */
const RANGED_WEAPON: WeaponProfile = {
  id: "mw_plain_ranged",
  name: "Plain Ranged Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** No `range` — `isRangedAttack` reads that absence as melee, the `ranged_attack` conjunct control. */
const MELEE_WEAPON: WeaponProfile = {
  id: "mw_plain_melee",
  name: "Plain Melee Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function attacker(id: string, weapon: WeaponProfile): Combatant {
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
      weapons: [weapon],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function defender(id: string, opts: { engaged?: boolean; pilotEffectIds?: string[] } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "npc",
      maxHp: 10,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons: [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10 },
    statuses: opts.engaged ? [{ name: "Engaged", expiry: { kind: "until_removed" } }] : [],
  };
}

/** Units with no position are placed in a row, 4 apart: soft cover is a cover-fold term, which measures. */
function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  cs.forEach((c, i) => {
    const placed: Combatant = c.pos ? c : { ...c, pos: { grid: "square", x: 4 * i, y: 0 } };
    state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: placed })).state;
  });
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

/** Fire A's weapon at B, with B carrying t_combined_arms:1 and (optionally) Engaged. */
function fireAt(weapon: WeaponProfile, engaged: boolean, overlay: Record<string, OverlayEntry>): Resolved {
  const state = arena(attacker("A", weapon), defender("B", { engaged, pilotEffectIds: [ENTITY_ID] }));
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weapon.id, accuracy: 0 };
  const r = resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource([10, 3, 4])),
    actorId: "authority",
    effects: { overlay },
  });
  return resolved(r);
}

describe("t_combined_arms:1 — Shield of Blades' self soft cover", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as SELF + ally-propagation modifier clauses", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        { kind: "modifier", condition: { op: "has_status", who: "target", status: "Engaged" }, mod: { softCover: true } },
        { kind: "modifier", confer: "adjacent_allies", condition: { op: "has_status", who: "partner", status: "Engaged" }, mod: { softCover: true } },
      ],
    });
  });

  test("Engaged defender + a RANGED attack: -1 to the attacker's net accuracy (soft cover) folds through the real resolve() pipeline", () => {
    const r = fireAt(RANGED_WEAPON, true, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.cover).toBe(-1);
    expect(toHit.accuracy).toBeLessThan(0);
  });

  test("control: defender NOT Engaged → no cover penalty (the has_status conjunct holds)", () => {
    const r = fireAt(RANGED_WEAPON, false, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.cover ?? 0).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: Engaged defender but a MELEE attack → no cover penalty (the ranged_attack conjunct holds)", () => {
    const r = fireAt(MELEE_WEAPON, true, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.cover ?? 0).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: without the entity in the overlay, an Engaged defender vs a ranged attack gets no cover penalty (honest degrade)", () => {
    const r = fireAt(RANGED_WEAPON, true, { ...SEED_OVERLAY });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.cover ?? 0).toBe(0);
  });
});

describe("t_combined_arms:1 — Shield of Blades' ally propagation (confer_modifier_to_adjacent_allies)", () => {
  const shipped = loadEntry(ENTITY_ID);

  /** C carries the talent (Engaged or not); T is a plain adjacent ally under attack from E. */
  function allyArena(opts: { carrierEngaged: boolean; carrierAdjacent: boolean }): EncounterState {
    const carrierPos = opts.carrierAdjacent ? squareCell(1, 0) : squareCell(9, 9);
    const carrier: Combatant = {
      id: "C",
      kind: "mech",
      name: "C",
      base: { allegiance: "pc", maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], pilotEffectIds: [ENTITY_ID] },
      current: { hp: 10 },
      statuses: opts.carrierEngaged ? [{ name: "Engaged", expiry: { kind: "until_removed" } }] : [],
      pos: carrierPos,
    };
    const ally: Combatant = {
      id: "T",
      kind: "mech",
      name: "T",
      base: { allegiance: "pc", maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
      current: { hp: 10 },
      statuses: [],
      pos: squareCell(0, 0),
    };
    const enemy: Combatant = {
      id: "E",
      kind: "npc",
      name: "E",
      base: { allegiance: "npc", maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [RANGED_WEAPON, MELEE_WEAPON] },
      current: { hp: 10 },
      statuses: [],
      pos: squareCell(0, 5),
    };
    return arena(carrier, ally, enemy);
  }

  function fireAtAlly(state: EncounterState, weapon: WeaponProfile, overlay: Record<string, OverlayEntry>): Resolved {
    const intent: RequestAttack = { type: "request_attack", attacker: "E", target: { kind: "unit", id: "T" }, weapon: weapon.id, accuracy: 0 };
    return resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay } }));
  }

  test("an adjacent, Engaged carrier confers -1 targetAccuracy onto an ally under RANGED attack (real footprint-adjacency geometry)", () => {
    const state = allyArena({ carrierEngaged: true, carrierAdjacent: true });
    const r = fireAtAlly(state, RANGED_WEAPON, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    expect(toHitOf(r).statusAccuracy?.cover).toBe(-1);
  });

  test("control: the SAME carrier NOT Engaged confers nothing — the condition reads the CARRIER's own status, not the ally-under-attack's", () => {
    const state = allyArena({ carrierEngaged: false, carrierAdjacent: true });
    const r = fireAtAlly(state, RANGED_WEAPON, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    expect(toHitOf(r).statusAccuracy?.cover ?? 0).toBe(0);
  });

  test("control: an Engaged carrier NOT adjacent to the ally under attack confers nothing — real geometry gates it, not just the condition", () => {
    const state = allyArena({ carrierEngaged: true, carrierAdjacent: false });
    const r = fireAtAlly(state, RANGED_WEAPON, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    expect(toHitOf(r).statusAccuracy?.cover ?? 0).toBe(0);
  });

  test("control: an Engaged, adjacent carrier confers nothing against a MELEE attack (the ranged_attack conjunct survives conferral)", () => {
    const state = allyArena({ carrierEngaged: true, carrierAdjacent: true });
    const r = fireAtAlly(state, MELEE_WEAPON, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    expect(toHitOf(r).statusAccuracy?.cover ?? 0).toBe(0);
  });

  test("additive, not exclusive: the carrier's OWN attack (as the target) still gets its self-half -1 too — the ally confer doesn't replace it", () => {
    const r = fireAt(RANGED_WEAPON, true, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    expect(toHitOf(r).statusAccuracy?.cover).toBe(-1);
  });
});

// ll1-readiness 3.2: "count as having soft cover" is soft cover, not a free-standing −1. RAW Core
// p.66: cover doesn't stack and Seeking ignores it. Shield of Blades now floors the cover fold to
// soft (`softCover` facet), for the carrier and, conferred, for adjacent allies.
describe("t_combined_arms:1 — Shield of Blades is real soft cover", () => {
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
  const SEEKER: WeaponProfile = { ...RANGED_WEAPON, id: "mw_seeker", name: "Seeker", tags: [{ id: "tg_seeking" }] };
  const SOFT = { name: "Soft Cover", expiry: { kind: "until_removed" as const } };
  const netCover = (r: Resolved) => (toHitOf(r).statusAccuracy?.target ?? 0) + (toHitOf(r).statusAccuracy?.cover ?? 0);
  /** An Engaged carrier B at (0,0) with any extra statuses, the shooter A at (5,0). */
  function shoot(weapon: WeaponProfile, extra: Combatant["statuses"] = []): Resolved {
    const b = defender("B", { engaged: true, pilotEffectIds: [ENTITY_ID] });
    const a = attacker("A", RANGED_WEAPON);
    const state = arena({ ...a, base: { ...a.base, weapons: [RANGED_WEAPON, SEEKER] }, pos: squareCell(5, 0) }, { ...b, statuses: [...b.statuses, ...extra], pos: squareCell(0, 0) });
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weapon.id, accuracy: 0 };
    return resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 4])), actorId: "authority", effects: { overlay } }));
  }

  test("the Engaged carrier under a ranged attack: −1", () => {
    expect(netCover(shoot(RANGED_WEAPON))).toBe(-1);
  });

  test("it doesn't stack with another soft cover: a Soft Cover status beside it is still −1, not −2", () => {
    expect(netCover(shoot(RANGED_WEAPON, [SOFT]))).toBe(-1);
  });

  test("a Seeking weapon ignores it", () => {
    expect(netCover(shoot(SEEKER))).toBe(0);
  });
});
