/**
 * Entry test — `ms_black_ice_module`: "Tech attacks against you or adjacent allied characters
 * receive +1 difficulty. Each subsequent tech attack against you or an adjacent allied character
 * receives an additional +1 difficulty, to a maximum of +3 difficulty. Your Black ICE definitions
 * roll over – resetting to +1 difficulty – when it would increase to +4 difficulty or at the end
 * of the scene. [rules text omitted] running value
 * lives in the carrier's `black_ice_definitions` resource (lancer-data's `counters[0]`: default 1,
 * min 1, max 3).
 *
 * Every fixture carries the entry in `base.equippedSystems`. The clauses reach real folds and
 * fires: the target-side tiers through `resolve.ts`'s `tgtMods` fold (`seedSystemModifiers`), the
 * ally tiers through `gatherConferredModifiers`, and the escalation trigger through
 * `fireMissTriggers`' defender-side `gatherSystemHandlers({ carrierId: target.id })`.
 *
 * **What is asserted, and why each arm exists:**
 *   1. the shipped entry's shape.
 *   2. reachability convention (accept `equippedSystems`, reject the `pilotEffectIds` hack).
 *   3. the +1 floor lands on a tech attack against the carrier with NOTHING having written the
 *      counter (absent ⇒ 0 ⇒ the `<= 1` tier) — lancer-data's `default_value: 1`.
 *   4. NEGATIVE (match): a non-tech attack against the carrier gets nothing.
 *   5. NEGATIVE (carrier vector): the same tech attack with the system NOT equipped gets nothing.
 *   6. ESCALATION + ROLL-OVER through real `apply_resolved` state on the reachable (miss) path:
 *      four consecutive tech attacks that MISS the carrier read -1 → -2 → -3 → -1, and the counter
 *      walks 2 → 3 → 1 → 2 behind them (the counter is "the NEXT difficulty").
 *   7. NEGATIVE (trigger gate): the carrier making its OWN tech attack never advances its counter
 *      (the `target_is self` gate — the miss fire gathers the attacker's systems too).
 *   8. ALLY: an adjacent ally under tech attack gets the carrier's CURRENT tier (floor -1; -2 with
 *      the carrier's counter at 2); NEGATIVE: not adjacent → nothing; non-tech → nothing.
 *   9. The two open gaps, pinned so they cannot silently regress into a false "works" and so the
 *      engine widening that closes each one reddens exactly one named test: (a) a tech attack that
 *      HITS the carrier does not advance the counter today (`defender_side_attack_hit_handler_gather`);
 *      (b) a tech attack against the adjacent ally does not advance the carrier's counter today
 *      (`confer_triggered_to_adjacent_allies`). When either lands, flip that test's expectation.
 *  10. control: without the entry in the overlay at all, nothing lands (honest degrade).
 *
 * Dice discipline: `scriptedDiceSource` draws d20 first, then one d6 per point of net
 * accuracy/difficulty, then damage. Every script below carries spare dice; an unused tail is
 * harmless, an exhausted script throws.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry, Resolved } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_black_ice_module";
const KEY = "black_ice_definitions";

const TECH_PROBE: WeaponProfile = {
  id: "mw_test_black_ice_probe",
  name: "Test Tech Probe",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** The Black ICE carrier — WHERE A SYSTEM REALLY LIVES: `equippedSystems`, never `pilotEffectIds`. */
function carrier(id: string, opts: { equipped?: boolean; resources?: Record<string, number>; pos?: Combatant["pos"] } = {}): Combatant {
  return combatant(id, {
    allegiance: "pc",
    weapons: [TECH_PROBE],
    pos: opts.pos ?? squareCell(0, 0),
    ...(opts.resources ? { resources: opts.resources } : {}),
    ...(opts.equipped === false ? {} : { equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Black ICE Module" }] }),
  });
}

/** A plain same-side ally (no system of its own). */
function ally(id: string, pos: Combatant["pos"]): Combatant {
  return combatant(id, { allegiance: "pc", pos });
}

/** The hostile attacker carrying the tech probe (edef/evasion 8, +2 attack bonus — helper defaults). */
function enemy(id: string, pos: Combatant["pos"]): Combatant {
  return combatant(id, { allegiance: "npc", weapons: [TECH_PROBE], pos });
}

/** d20=1 misses (1+2-6 < 8 E-DEF) whatever the difficulty count; spare d6s + damage dice trail it. */
const MISS_DICE = [1, 6, 6, 6, 6, 3, 3, 3];
/** d20=15 hits without critting (15+2-1 = 16 ≥ 8, < 20) under up to three difficulty dice. */
const HIT_DICE = [15, 1, 1, 1, 1, 3, 3, 3];

type FireArgs = { state: EncounterState; attacker: string; target: string; tech: boolean; overlay: Record<string, OverlayEntry>; dice?: number[] };
function fire(args: FireArgs): Resolved {
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: args.attacker,
    target: { kind: "unit", id: args.target },
    weapon: TECH_PROBE.id,
    accuracy: 0,
    tech: args.tech,
  };
  return resolvedOrThrow(
    resolve({ state: args.state, intent, input: diceInputSource(scriptedDiceSource(args.dice ?? MISS_DICE)), actorId: "authority", effects: { overlay: args.overlay } }),
  );
}

function apply(state: EncounterState, r: Resolved): EncounterState {
  return unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "gm", steps: r.steps as ResolvedStep[], kind: "attack" })).state;
}

function counterOf(state: EncounterState, id: string): number | undefined {
  return state.combatants[id]?.current.resources?.[KEY];
}

describe("ms_black_ice_module — tech attacks against you (and adjacent allies) receive +1/+2/+3 difficulty, rolling over past +3", () => {
  const entry = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: entry };

  test("the shipped entry schema-validates with the RAW id, three self tiers + three ally-only tiers + one defender-side escalation trigger", () => {
    expect(entry.id).toBe(ENTITY_ID);
    expect(entry.effects).toHaveLength(7);
    expect(entry.effects.slice(0, 3).map((e) => e.kind)).toEqual(["modifier", "modifier", "modifier"]);
    expect(entry.effects.slice(3, 6).map((e) => (e.kind === "modifier" ? e.confer : undefined))).toEqual(["adjacent_allies_only", "adjacent_allies_only", "adjacent_allies_only"]);
    expect(entry.effects[6]).toMatchObject({ kind: "triggered", on: "attack", match: { family: "attack", tech: true }, condition: { op: "target_is", who: "self" } });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(carrier("B"), enemy("E", squareCell(0, 3)));
    expect(verifyEntryCarrier({ state, combatantId: "B", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const hacked = combatant("B", { pilotEffectIds: [ENTITY_ID] });
    const verdict = verifyEntryCarrier({ state: arena(hacked, enemy("E", squareCell(0, 3))), combatantId: "B", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("the +1 floor: a tech attack against the equipped carrier reads -1 targetAccuracy with the counter never written (absent ⇒ lancer-data's default 1)", () => {
    const state = arena(carrier("B"), enemy("E", squareCell(0, 3)));
    expect(counterOf(state, "B")).toBeUndefined();
    const toHit = toHitStepOf(fire({ state, attacker: "E", target: "B", tech: true, overlay }));
    expect(toHit.statusAccuracy?.target).toBe(-1);
    expect(toHit.accuracyContributions).toEqual([{ name: ENTITY_ID, carrier: "B", side: "target", value: -1 }]);
  });

  test("NEGATIVE (match discriminator): a NON-tech attack against the equipped carrier gets nothing", () => {
    const state = arena(carrier("B"), enemy("E", squareCell(0, 3)));
    const toHit = toHitStepOf(fire({ state, attacker: "E", target: "B", tech: false, overlay }));
    expect(toHit.statusAccuracy?.target ?? 0).toBe(0);
  });

  test("NEGATIVE (carrier vector): the SAME tech attack with Black ICE NOT equipped gets nothing", () => {
    const state = arena(carrier("B", { equipped: false }), enemy("E", squareCell(0, 3)));
    const toHit = toHitStepOf(fire({ state, attacker: "E", target: "B", tech: true, overlay }));
    expect(toHit.statusAccuracy?.target ?? 0).toBe(0);
  });

  test("ESCALATION + ROLL-OVER (the reachable miss path): four consecutive tech attacks against the carrier read -1, -2, -3, then -1 again, the counter walking 2 → 3 → 1 → 2 behind them", () => {
    let state = arena(carrier("B"), enemy("E", squareCell(0, 3)));

    const first = fire({ state, attacker: "E", target: "B", tech: true, overlay });
    expect(toHitStepOf(first).statusAccuracy?.target).toBe(-1);
    expect(toHitStepOf(first).result).toBe("miss");
    state = apply(state, first);
    expect(counterOf(state, "B")).toBe(2);

    const second = fire({ state, attacker: "E", target: "B", tech: true, overlay });
    expect(toHitStepOf(second).statusAccuracy?.target).toBe(-2);
    expect(toHitStepOf(second).accuracyContributions).toEqual([{ name: ENTITY_ID, carrier: "B", side: "target", value: -2 }]);
    state = apply(state, second);
    expect(counterOf(state, "B")).toBe(3);

    const third = fire({ state, attacker: "E", target: "B", tech: true, overlay });
    expect(toHitStepOf(third).statusAccuracy?.target).toBe(-3);
    expect(toHitStepOf(third).accuracyContributions).toEqual([{ name: ENTITY_ID, carrier: "B", side: "target", value: -3 }]);
    state = apply(state, third);
    // "roll over – resetting to +1 difficulty – when it would increase to +4"
    expect(counterOf(state, "B")).toBe(1);

    const fourth = fire({ state, attacker: "E", target: "B", tech: true, overlay });
    expect(toHitStepOf(fourth).statusAccuracy?.target).toBe(-1);
    state = apply(state, fourth);
    expect(counterOf(state, "B")).toBe(2);
  });

  test("NEGATIVE (trigger gate): the carrier's OWN outgoing tech attack neither advances its counter nor folds its target-side tiers onto itself as attacker", () => {
    const state = arena(carrier("B"), enemy("E", squareCell(0, 3)));
    const r = fire({ state, attacker: "B", target: "E", tech: true, overlay });
    expect(toHitStepOf(r).result).toBe("miss"); // a miss — the fire that DOES gather the attacker's systems
    expect(toHitStepOf(r).statusAccuracy?.attacker ?? 0).toBe(0);
    expect(toHitStepOf(r).statusAccuracy?.target ?? 0).toBe(0);
    const after = apply(state, r);
    expect(counterOf(after, "B")).toBeUndefined();
    expect(r.steps.some((s) => s.op === "resource_set" || s.op === "resource_delta")).toBe(false);
  });

  describe("adjacent allies receive the carrier's CURRENT tier; non-adjacent and non-tech get nothing", () => {
    function allyArena(opts: { adjacent: boolean; counter?: number }): EncounterState {
      const b = carrier("B", { pos: opts.adjacent ? squareCell(1, 0) : squareCell(9, 9), ...(opts.counter !== undefined ? { resources: { [KEY]: opts.counter } } : {}) });
      return arena(b, ally("T", squareCell(0, 0)), enemy("E", squareCell(0, 3)));
    }

    test("an adjacent ally under TECH attack gets the floor -1, conferred off the carrier (counter never written)", () => {
      const toHit = toHitStepOf(fire({ state: allyArena({ adjacent: true }), attacker: "E", target: "T", tech: true, overlay }));
      expect(toHit.statusAccuracy?.target).toBe(-1);
      expect(toHit.accuracyContributions).toEqual([{ name: ENTITY_ID, carrier: "B", side: "target", value: -1 }]);
    });

    test("an adjacent ally under TECH attack gets -2 when the CARRIER's definitions stand at 2 — the tier reads the granting carrier's counter (who: partner), not the ally's", () => {
      const state = allyArena({ adjacent: true, counter: 2 });
      expect(counterOf(state, "T")).toBeUndefined();
      const toHit = toHitStepOf(fire({ state, attacker: "E", target: "T", tech: true, overlay }));
      expect(toHit.statusAccuracy?.target).toBe(-2);
    });

    test("an adjacent ally under TECH attack gets -3 at the carrier's top tier", () => {
      const toHit = toHitStepOf(fire({ state: allyArena({ adjacent: true, counter: 3 }), attacker: "E", target: "T", tech: true, overlay }));
      expect(toHit.statusAccuracy?.target).toBe(-3);
    });

    test("NEGATIVE (adjacency, structural): the SAME ally NOT adjacent to the carrier gets nothing — 'allied characters lose this benefit when they break adjacency'", () => {
      const toHit = toHitStepOf(fire({ state: allyArena({ adjacent: false, counter: 3 }), attacker: "E", target: "T", tech: true, overlay }));
      expect(toHit.statusAccuracy?.target ?? 0).toBe(0);
    });

    test("NEGATIVE (match survives conferral): an adjacent ally under a NON-tech attack gets nothing", () => {
      const toHit = toHitStepOf(fire({ state: allyArena({ adjacent: true, counter: 3 }), attacker: "E", target: "T", tech: false, overlay }));
      expect(toHit.statusAccuracy?.target ?? 0).toBe(0);
    });

    test("DISCLOSED GAP (demand confer_triggered_to_adjacent_allies): a tech attack against the adjacent ally does NOT advance the carrier's counter today — flip this when a conferred-handler gather lands", () => {
      const state = allyArena({ adjacent: true });
      const r = fire({ state, attacker: "E", target: "T", tech: true, overlay });
      expect(toHitStepOf(r).statusAccuracy?.target).toBe(-1); // the difficulty half DOES reach the ally
      expect(counterOf(apply(state, r), "B")).toBeUndefined(); // the escalation half does not
    });
  });

  test("DISCLOSED GAP (demand defender_side_attack_hit_handler_gather): a tech attack that HITS the carrier reads the -1 but does NOT advance the counter today — flip this when the hit fire gathers the defender's systems", () => {
    const state = arena(carrier("B"), enemy("E", squareCell(0, 3)));
    const r = fire({ state, attacker: "E", target: "B", tech: true, overlay, dice: HIT_DICE });
    expect(toHitStepOf(r).result).toBe("hit");
    expect(toHitStepOf(r).statusAccuracy?.target).toBe(-1);
    expect(counterOf(apply(state, r), "B")).toBeUndefined();
  });

  test("control: without the entity in the overlay at all, a tech attack against the equipped carrier gets nothing (honest degrade)", () => {
    const state = arena(carrier("B"), enemy("E", squareCell(0, 3)));
    const r = fire({ state, attacker: "E", target: "B", tech: true, overlay: { ...SEED_OVERLAY } });
    expect(toHitStepOf(r).statusAccuracy?.target ?? 0).toBe(0);
    expect(counterOf(apply(state, r), "B")).toBeUndefined();
  });
});
