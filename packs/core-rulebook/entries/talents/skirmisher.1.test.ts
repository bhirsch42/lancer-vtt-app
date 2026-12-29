/**
 * Entry test — `t_skirmisher:1` (Skirmisher rank 1 "Integrated Chaff Launchers", FULLY UNBLOCKED
 * re-author as of LL0 DSL Primitives III P1: `turn_start`, `on_attack_declared`, AND
 * `forced_save_declared` are now all FIRED trigger points).
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_skirmisher.ranks[0]): "At the start of your
 * turn, you gain soft cover. You lose this cover if you attack or force another character to
 * make a save." Four pieces:
 *   - **GRANT (mechanized):** a `turn_start` triggered clause adds a private marker status,
 *     `Skirmisher's Cover` (deliberately NOT the literal RAW name "Soft Cover" — that name is
 *     already used by ms_pattern_a_smoke_charges' decorative, status-blind grant; gating on the
 *     shared literal would let an unrelated Smoke-Charges application silently activate this
 *     talent's own numeric bonus, the exact over-grant class decisions/0083 guarded against).
 *   - **EFFECT (mechanized):** since the cover-to-hit fold is purely geometric and never reads
 *     statuses (`resolve.ts`'s `coverDegree`/`coverAcc`), the marker's to-hit consequence is
 *     encoded directly as a `targetAccuracy: -1` `modifier` clause gated on
 *     `and(has_status(who:"target", status:"Skirmisher's Cover"), ranged_attack)` — the
 *     t_combined_arms:1 "Shield of Blades" bypass pattern. `who:"target"` (not `"self"`) is
 *     load-bearing: `attackPredicateContext` hard-codes `actors.self = attacker` for BOTH sides
 *     of one fold, so a target-side modifier's carrier-self check must read `who:"target"`.
 *   - **LOSS ON ATTACK (mechanized):** an `on_attack_declared` triggered clause removes the
 *     marker. `fireAttackDeclared` gathers ONLY the declaring attacker's own handlers, so this
 *     fires exactly when the carrier itself declares an attack.
 *   - **LOSS ON FORCED SAVE (mechanized, LL0 DSL Primitives III P1):** a `forced_save_declared`
 *     triggered clause removes the marker, gated `not(target_is who:"self")` (the RAW "force
 *     ANOTHER character" qualifier). `fireForcedSaveDeclared` (`interpret.ts`) gathers ONLY the
 *     COMPELLING actor's own handlers (`ctx.actors.self = h.source`, the carrier), so this fires
 *     exactly when the carrier itself forces a save on someone else — mirroring the
 *     on_attack_declared clause's shape. This entry test's positive-path proof rides a weapon whose
 *     on-hit rider forces the TARGET to save (Concussion-Missiles-shaped, the same mechanism
 *     `backend/src/p1TriggerFiring.test.ts` proves at the room level) — a real `Compendium`-
 *     derived weapon isn't needed since the pack carries no `@lancer-vtt/compendium` dep; a
 *     synthetic overlay weapon plays the same structural role.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hasStatus,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import {
  diceInputSource,
  interpretEffect,
  resolve,
  resolveLifecycleTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";
import { MARKERLIT } from "../systems/markerlight";

const ENTITY_ID = "t_skirmisher:1";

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

/**
 * A ranged weapon whose on-hit rider forces the TARGET to save — the same
 * Concussion-Missiles-shaped mechanism `p1TriggerFiring.test.ts` proves at the room level, used
 * here to exercise `t_skirmisher:1`'s own `forced_save_declared` clause without a real
 * `Compendium`-derived weapon (the pack carries no `@lancer-vtt/compendium` dep).
 */
const FORCE_SAVE_WEAPON: WeaponProfile = {
  id: "mw_test_force_save",
  name: "Test Force-Save Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};
const FX_FORCE_SAVE_WEAPON: OverlayEntry = {
  id: FORCE_SAVE_WEAPON.id,
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      effect: [{ op: "force_save", stat: "hull", dc: 5, actor: "target" }],
    },
  ],
};

function combatant(id: string, opts: { weapons?: WeaponProfile[]; pilotEffectIds?: string[] } = {}): Combatant {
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
      attackBonus: 0,
      weapons: opts.weapons ?? [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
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

/** Fire `weapon` from `attackerId` at `targetId` through the real resolve() pipeline. */
function fireAt(opts: { state: EncounterState; attackerId: string; targetId: string; weapon: WeaponProfile; overlay: Record<string, OverlayEntry>; dice?: number[] }): Resolved {
  const { state, attackerId, targetId, weapon, overlay, dice } = opts;
  const intent: RequestAttack = { type: "request_attack", attacker: attackerId, target: { kind: "unit", id: targetId }, weapon: weapon.id, accuracy: 0 };
  const r = resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource(dice ?? [10, 3, 4])),
    actorId: "authority",
    effects: { overlay },
  });
  return resolved(r);
}

describe("t_skirmisher:1 — Integrated Chaff Launchers' turn-start soft cover + loss-on-attack", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as grant + modifier + loss-on-attack + loss-on-forced-save", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "start_turn",
          effect: [{ op: "add_status", status: "Skirmisher's Cover", until: { kind: "until_removed" }, target: "self" }],
        },
        {
          kind: "modifier",
          condition: { op: "has_status", who: "target", status: "Skirmisher's Cover" },
          mod: { softCover: true },
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "declared" },
          effect: [{ op: "remove_status", status: "Skirmisher's Cover", target: "self" }],
        },
        {
          kind: "triggered",
          on: "save",
          match: { family: "save", phase: "declared" },
          condition: { op: "not", pred: { op: "target_is", who: "self" } },
          effect: [{ op: "remove_status", status: "Skirmisher's Cover", target: "self" }],
        },
      ],
    });
  });

  test("turn_start grants Skirmisher's Cover to the carrier", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(combatant("A", { pilotEffectIds: [ENTITY_ID] }));
    const fired = resolveLifecycleTrigger({
      state,
      point: "turn_start",
      carriers: ["A"],
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
    });
    if (!fired) throw new Error("expected turn_start to fire");
    expect(fired.steps).toContainEqual(expect.objectContaining({ op: "status_add", target: "A", status: "Skirmisher's Cover" }));
    const applied = unwrap(applyEncounter(state, fired.command));
    expect(hasStatus(applied.state.combatants.A!.statuses, "Skirmisher's Cover")).toBe(true);
  });

  test("carrying Skirmisher's Cover + a RANGED attack against the carrier: -1 to the attacker's net accuracy (soft cover) folds through the real resolve() pipeline", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const covered = combatant("A", { pilotEffectIds: [ENTITY_ID] });
    covered.statuses = [{ name: "Skirmisher's Cover", expiry: { kind: "until_removed" } }];
    const state = arena(covered, combatant("B", { weapons: [RANGED_WEAPON] }));
    const r = fireAt({ state: state, attackerId: "B", targetId: "A", weapon: RANGED_WEAPON, overlay: overlay });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.cover).toBe(-1);
    expect(toHit.accuracy).toBeLessThan(0);
  });

  test("control: carrying Skirmisher's Cover but a MELEE attack against the carrier → no penalty (the ranged_attack conjunct holds)", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const covered = combatant("A", { pilotEffectIds: [ENTITY_ID] });
    covered.statuses = [{ name: "Skirmisher's Cover", expiry: { kind: "until_removed" } }];
    const state = arena(covered, combatant("B", { weapons: [MELEE_WEAPON] }));
    const r = fireAt({ state: state, attackerId: "B", targetId: "A", weapon: MELEE_WEAPON, overlay: overlay });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.cover ?? 0).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: no Skirmisher's Cover status → a ranged attack against the carrier gets no penalty (the has_status conjunct holds)", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(combatant("A", { pilotEffectIds: [ENTITY_ID] }), combatant("B", { weapons: [RANGED_WEAPON] }));
    const r = fireAt({ state: state, attackerId: "B", targetId: "A", weapon: RANGED_WEAPON, overlay: overlay });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.cover ?? 0).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("declaring an attack strips Skirmisher's Cover (on_attack_declared fires for the declaring carrier only)", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const covered = combatant("A", { weapons: [RANGED_WEAPON], pilotEffectIds: [ENTITY_ID] });
    covered.statuses = [{ name: "Skirmisher's Cover", expiry: { kind: "until_removed" } }];
    const state = arena(covered, combatant("C"));
    const r = fireAt({ state: state, attackerId: "A", targetId: "C", weapon: RANGED_WEAPON, overlay: overlay });
    expect(r.command.steps).toContainEqual(expect.objectContaining({ op: "status_remove", target: "A", status: "Skirmisher's Cover" }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(hasStatus(applied.state.combatants.A!.statuses, "Skirmisher's Cover")).toBe(false);
  });

  /** Force a HULL save from A (holding Skirmisher's Cover) on `forced`, outside any attack: only `forced_save_declared` can strip the cover. */
  function forceSave(forced: "self" | "target") {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const covered = combatant("A", { pilotEffectIds: [ENTITY_ID] });
    covered.statuses = [{ name: "Skirmisher's Cover", expiry: { kind: "until_removed" } }];
    const state = arena(covered, combatant("C"));
    // d20=7 → pass (7+save10>=dc5), no on_fail branch.
    return interpretEffect([{ op: "force_save", stat: "hull", dc: 5, actor: forced }], { state, actors: { self: "A", target: "C" }, dice: scriptedDiceSource([7]), overlay });
  }

  test("forcing ANOTHER character to save strips Skirmisher's Cover (forced_save_declared fires for the compelling carrier, independently of on_attack_declared)", () => {
    const r = forceSave("target");
    expect(r.steps.map((s) => s.op)).toEqual(["status_remove", "save"]);
    expect(r.steps[0]).toMatchObject({ target: "A", status: "Skirmisher's Cover" });
  });

  test("an attack that forces another character's save strips the cover once: the declared removal lands first, and the forced-save clause reads it gone", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [FX_FORCE_SAVE_WEAPON.id]: FX_FORCE_SAVE_WEAPON };
    const covered = combatant("A", { weapons: [FORCE_SAVE_WEAPON], pilotEffectIds: [ENTITY_ID] });
    covered.statuses = [{ name: "Skirmisher's Cover", expiry: { kind: "until_removed" } }];
    const state = arena(covered, combatant("C"));
    // d20=10 → hit (evasion 8); damage d6=3; the on-hit rider forces C's HULL save, d20=7 → pass (7+save10>=dc5), no on_fail branch.
    const r = fireAt({ state: state, attackerId: "A", targetId: "C", weapon: FORCE_SAVE_WEAPON, overlay: overlay, dice: [10, 3, 7] });
    // Both RAW triggers hold ("if you attack", "or force another character to make a save"), but
    // listeners read the event loop's folded state: the cover is already gone when the forced
    // save is declared, so the second removal is not recorded (BC-032).
    expect(r.command.steps.map((s) => s.op)).toEqual(["status_remove", "to_hit", "damage", "hp_delta", "save"]);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(hasStatus(applied.state.combatants.A!.statuses, "Skirmisher's Cover")).toBe(false);
  });

  test("control: the carrier forcing ITSELF to save does not strip cover via forced_save_declared (the RAW 'another character' guard — not(target_is self) — holds)", () => {
    const r = forceSave("self");
    // The save is still forced and recorded, but the clause's `condition` blocks the removal: the
    // forced actor (A) is the compelling actor, not "another character".
    expect(r.steps.map((s) => s.op)).toEqual(["save"]);
  });

  test("after the carrier's own attack strips its cover, a subsequent ranged attack against it gets no penalty", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const covered = combatant("A", { weapons: [RANGED_WEAPON], pilotEffectIds: [ENTITY_ID] });
    covered.statuses = [{ name: "Skirmisher's Cover", expiry: { kind: "until_removed" } }];
    let state = arena(covered, combatant("B", { weapons: [RANGED_WEAPON] }), combatant("C"));
    const declareResult = fireAt({ state: state, attackerId: "A", targetId: "C", weapon: RANGED_WEAPON, overlay: overlay });
    state = unwrap(applyEncounter(state, declareResult.command)).state;
    const r = fireAt({ state: state, attackerId: "B", targetId: "A", weapon: RANGED_WEAPON, overlay: overlay });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.cover ?? 0).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: without the entity in the overlay, turn_start fires nothing and an attack gets no cover penalty (honest degrade)", () => {
    const state = arena(combatant("A", { pilotEffectIds: [ENTITY_ID] }), combatant("B", { weapons: [RANGED_WEAPON] }));
    const fired = resolveLifecycleTrigger({
      state,
      point: "turn_start",
      carriers: ["A"],
      input: diceInputSource(scriptedDiceSource([])),
      overlay: SEED_OVERLAY,
    });
    expect(fired).toBeNull();
    const r = fireAt({ state: state, attackerId: "B", targetId: "A", weapon: RANGED_WEAPON, overlay: { ...SEED_OVERLAY } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.cover ?? 0).toBe(0);
  });
});

// ll1-readiness 3.2: "you gain soft cover" is soft cover, not a free-standing −1. RAW Core p.66:
// cover doesn't stack (the best degree wins), Seeking ignores cover, and Markerlight's mark denies
// soft cover. The marker now grants the cover fold's soft-cover floor (`softCover` facet).
describe("t_skirmisher:1 — Skirmisher's Cover is real soft cover", () => {
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
  const SEEKER: WeaponProfile = { ...RANGED_WEAPON, id: "mw_seeker", name: "Seeker", tags: [{ id: "tg_seeking" }] };
  /** The covered carrier at (0,0), the shooter at (4,0), both placed so the cover fold can measure. */
  function placed(statuses: Combatant["statuses"]): EncounterState {
    const covered: Combatant = { ...combatant("A", { pilotEffectIds: [ENTITY_ID] }), statuses, pos: { grid: "square", x: 0, y: 0 } };
    const shooter: Combatant = { ...combatant("B", { weapons: [RANGED_WEAPON, SEEKER] }), pos: { grid: "square", x: 4, y: 0 } };
    return arena(covered, shooter);
  }
  const netCover = (r: Resolved) => (toHitOf(r).statusAccuracy?.target ?? 0) + (toHitOf(r).statusAccuracy?.cover ?? 0);
  const marker = { name: "Skirmisher's Cover", expiry: { kind: "until_removed" as const } };

  test("a ranged attack on the marked carrier takes soft cover: −1", () => {
    expect(netCover(fireAt({ state: placed([marker]), attackerId: "B", targetId: "A", weapon: RANGED_WEAPON, overlay }))).toBe(-1);
  });

  test("it doesn't stack with another soft cover: a Soft Cover status beside it is still −1, not −2", () => {
    const both = placed([marker, { name: "Soft Cover", expiry: { kind: "until_removed" } }]);
    expect(netCover(fireAt({ state: both, attackerId: "B", targetId: "A", weapon: RANGED_WEAPON, overlay }))).toBe(-1);
  });

  test("a Seeking weapon ignores it", () => {
    expect(netCover(fireAt({ state: placed([marker]), attackerId: "B", targetId: "A", weapon: SEEKER, overlay }))).toBe(0);
  });

  test("Markerlight's mark (Markerlit while Locked On) strips it: no cover term at all", () => {
    const withMark = { ...overlay, [MARKERLIT]: loadEntry(MARKERLIT) };
    const lit = placed([marker, { name: MARKERLIT, expiry: { kind: "until_removed" } }, { name: "Lock On", expiry: { kind: "until_removed" } }]);
    expect(toHitOf(fireAt({ state: lit, attackerId: "B", targetId: "A", weapon: RANGED_WEAPON, overlay: withMark })).statusAccuracy?.cover ?? 0).toBe(0);
    // Control: with no Markerlit entry in the overlay, the marker's soft cover stays.
    expect(toHitOf(fireAt({ state: lit, attackerId: "B", targetId: "A", weapon: RANGED_WEAPON, overlay })).statusAccuracy?.cover).toBe(-1);
  });
});
