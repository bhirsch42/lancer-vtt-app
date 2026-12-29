/**
 * Entry test — `t_spotter:1` (Spotter rank 1, "Particularize").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_spotter.ranks[0]): "When an allied character
 * adjacent to you attacks a target and consumes Lock On, they may roll twice and choose either
 * result." Base Lock On (`statuses.json` "lockon") already grants ANY attacker +1 Accuracy on
 * consuming it (engine-intrinsic, `seedEntries.ts` LOCK_ON) — Particularize is a SEPARATE,
 * additional advantage boon scoped to adjacent ALLIES, and ONLY allies — RAW's "they may roll
 * twice" is ally-exclusive, never "you may too."
 *
 * Mechanized (`LL0 DSL Primitives III`, P4 + P4 fix-up, integration-manager ruling OPTION C;
 * field unified in `dsl-vocabulary-convergence` Phase 3; an attack-roll replacement since
 * `event-engine-to-hit` 2.3): ONE `replacement` clause on the attack roll,
 * `confer:"adjacent_allies_only"`, `match: {consumes:"Lock On"}` (the attacking ally's pre-roll
 * consume answer; it was `has_status(target, "Lock On")` until `pc-content-sweep` 2026-09-25,
 * which rolled twice for an ally who KEPT Lock On), `instead: {op:"advantage"}`. It rewrites the
 * roll before it is drawn, gathered off the adjacent Spotter by the confer scan. Mirrors `resolve.p4Primitives.test.ts`'s own
 * `PARTICULARIZE_CONFER_ONLY` synthetic fixture verbatim.
 *
 * **The fix-up:** the original P4 shipment left this clause additive (plain `"adjacent_allies"`),
 * which meant the Spotter's OWN attack against a Lock-On'd target also drew the advantage — a
 * superset-of-RAW over-grant (the same defect class as the reverted t_executioner:1 fix). The
 * `"adjacent_allies_only"` value (`loader.ts`'s `gatherModifiers`/`gatherPilotModifiers`/
 * `gatherSystemModifiers`) closes it: the clause still confers onto an adjacent ally exactly as
 * before, but is now skipped by the carrier's own ordinary gather — and a Spotter with no
 * adjacent ally grants it to no one (no leak-back to self). `t_combined_arms:1`'s Shield of
 * Blades, by contrast, stays additive and uses plain `"adjacent_allies"` — its own RAW text
 * ("YOU and adjacent allies count as having soft cover") is genuinely self-inclusive.
 *
 * (`confer` + `confer_only` were originally a bool-on-a-bool pair — one field carrying a second
 * flag that only mattered alongside it. `dsl-vocabulary-convergence` Phase 3 collapsed them into
 * ONE field with two enum values, `"adjacent_allies"` | `"adjacent_allies_only"`, deleting the
 * old `confer_only` boolean outright.)
 *
 * The entry test proves FOUR branches: (a) an adjacent ally attacking a Lock-On'd target rolls
 * twice; (b) the SAME ally attacking a target WITHOUT Lock On does not; (c) **the Spotter's OWN
 * attack against a Lock-On'd target does NOT roll twice** (the pinned no-self-grant fix); (d)
 * **a Spotter with an ally present but NOT adjacent still grants nothing to the Spotter itself**
 * (no leak-back even when a same-side ally exists on the field) — plus the real
 * footprint-adjacency gate and the honest degrade. `t_spotter:1` now fully clears RAW-correct,
 * `demands: []`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_spotter:1";

const WEAPON: WeaponProfile = {
  id: "mw_test_spotter",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function mech(id: string, pos: Combatant["pos"], opts: { weapons?: WeaponProfile[]; pilotEffectIds?: string[]; lockOn?: boolean } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 50,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons: opts.weapons ?? [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: opts.lockOn ? [{ name: "Lock On", expiry: { kind: "until_removed" } }] : [],
    pos,
  };
}

function hostile(id: string, pos: Combatant["pos"], opts: { lockOn?: boolean } = {}): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { allegiance: "npc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 50, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: opts.lockOn ? [{ name: "Lock On", expiry: { kind: "until_removed" } }] : [],
    pos,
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

function fireAt(opts: { state: EncounterState; attackerId: string; targetId: string; overlay: Record<string, OverlayEntry>; dice: number[]; choices?: Record<string, string> }): Resolved {
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: opts.attackerId,
    target: { kind: "unit", id: opts.targetId },
    weapon: WEAPON.id,
    accuracy: 0,
    ...(opts.choices ? { choices: opts.choices } : {}),
  };
  return resolved(resolve({ state: opts.state, intent, input: diceInputSource(scriptedDiceSource(opts.dice)), actorId: "authority", effects: { overlay: opts.overlay } }));
}

describe("t_spotter:1 — Particularize confers roll-twice advantage onto an adjacent ally consuming Lock On", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as a single ally-exclusive (adjacent_allies_only) Lock-On-gated advantage replacement on the attack roll", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "replacement",
          name: "Particularize",
          on: "roll",
          roll: "attack",
          confer: "adjacent_allies_only",
          match: { family: "attack", consumes: "Lock On" },
          instead: { op: "advantage" },
        },
      ],
    });
  });

  test("an adjacent ally attacking a Lock-On'd target rolls TWO d20s and keeps the higher (advantageDrop records the dropped die)", () => {
    const spotter = mech("S", squareCell(1, 0), { pilotEffectIds: [ENTITY_ID] });
    const ally = mech("A", squareCell(0, 0), { weapons: [WEAPON] });
    const enemy = hostile("EN", squareCell(0, 5), { lockOn: true });
    const state = arena(spotter, ally, enemy);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // 10 then 18 for the advantage draw (keep 18, drop 10); 1 is Lock On's own real +1
    // accuracy net-accuracy die (SEED_OVERLAY), independent of the advantage.
    const r = fireAt({ state, attackerId: "A", targetId: "EN", overlay, dice: [10, 18, 1] });
    const th = toHitOf(r);
    expect(th.d20).toBe(18);
    expect(th.advantageDrop).toBe(10);
    // Automatic, so the resolution carries no GM note about it.
    expect(r.warnings.filter((w) => w.includes("Particularize"))).toEqual([]);
  });

  test("the SAME ally KEEPING Lock On rolls a single d20 — no roll-twice, no +1, and the lock stays (RAW: only an ally who consumes it)", () => {
    const spotter = mech("S", squareCell(1, 0), { pilotEffectIds: [ENTITY_ID] });
    const ally = mech("A", squareCell(0, 0), { weapons: [WEAPON] });
    const enemy = hostile("EN", squareCell(0, 5), { lockOn: true });
    const state = arena(spotter, ally, enemy);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = fireAt({ state, attackerId: "A", targetId: "EN", overlay, dice: [10, 18, 1], choices: { "consume:Lock On": "keep" } });
    const th = toHitOf(r);
    expect(th.d20).toBe(10);
    expect(th.advantageDrop).toBeUndefined();
    expect(th.statusAccuracy?.target ?? 0).toBe(0);
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);
  });

  test("the SAME ally attacking a target WITHOUT Lock On rolls a single d20 — no advantage", () => {
    const spotter = mech("S", squareCell(1, 0), { pilotEffectIds: [ENTITY_ID] });
    const ally = mech("A", squareCell(0, 0), { weapons: [WEAPON] });
    const enemy = hostile("EN", squareCell(0, 5)); // no Lock On
    const state = arena(spotter, ally, enemy);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = fireAt({ state, attackerId: "A", targetId: "EN", overlay, dice: [10] });
    const th = toHitOf(r);
    expect(th.d20).toBe(10);
    expect(th.advantageDrop).toBeUndefined();
  });

  test("control: a Spotter NOT adjacent to the attacking ally confers nothing — real geometry gates it", () => {
    const spotter = mech("S", squareCell(9, 9), { pilotEffectIds: [ENTITY_ID] }); // far away
    const ally = mech("A", squareCell(0, 0), { weapons: [WEAPON] });
    const enemy = hostile("EN", squareCell(0, 5), { lockOn: true });
    const state = arena(spotter, ally, enemy);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = fireAt({ state, attackerId: "A", targetId: "EN", overlay, dice: [10, 1] });
    const th = toHitOf(r);
    expect(th.d20).toBe(10);
    expect(th.advantageDrop).toBeUndefined();
  });

  test("control: without the entity in the overlay, an adjacent ally attacking a Lock-On'd target gets no advantage (honest degrade)", () => {
    const spotter = mech("S", squareCell(1, 0));
    const ally = mech("A", squareCell(0, 0), { weapons: [WEAPON] });
    const enemy = hostile("EN", squareCell(0, 5), { lockOn: true });
    const state = arena(spotter, ally, enemy);
    const r = fireAt({ state, attackerId: "A", targetId: "EN", overlay: SEED_OVERLAY, dice: [10, 1] });
    const th = toHitOf(r);
    expect(th.d20).toBe(10);
    expect(th.advantageDrop).toBeUndefined();
  });

  test("PINNED FIX (no-self-grant): the Spotter's OWN attack against a Lock-On'd target does NOT draw advantage (adjacent_allies_only excludes the carrier's own fold — the fixed over-grant)", () => {
    const spotter = mech("S", squareCell(0, 0), { weapons: [WEAPON], pilotEffectIds: [ENTITY_ID] });
    const enemy = hostile("EN", squareCell(0, 5), { lockOn: true });
    const state = arena(spotter, enemy);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // Only a SECOND scripted die (Lock On's own real +1 net-accuracy contribution) — no THIRD
    // die for an advantage draw. Were the fix to regress, this two-die script would starve the
    // dice source (a third draw with no scripted value), so a regression fails loud, not silent.
    const r = fireAt({ state, attackerId: "S", targetId: "EN", overlay, dice: [10, 1] });
    const th = toHitOf(r);
    expect(th.d20).toBe(10);
    expect(th.advantageDrop).toBeUndefined();
  });

  test("NO-LEAK-BACK: a Spotter with an ally present but NOT footprint-adjacent still grants itself nothing (no fallback to self when a same-side ally exists but is out of range)", () => {
    const spotter = mech("S", squareCell(0, 0), { weapons: [WEAPON], pilotEffectIds: [ENTITY_ID] });
    const farAlly = mech("FAR", squareCell(9, 9)); // present, but not adjacent to anyone
    const enemy = hostile("EN", squareCell(0, 5), { lockOn: true });
    const state = arena(spotter, farAlly, enemy);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = fireAt({ state, attackerId: "S", targetId: "EN", overlay, dice: [10, 1] });
    const th = toHitOf(r);
    expect(th.d20).toBe(10);
    expect(th.advantageDrop).toBeUndefined();
  });
});
