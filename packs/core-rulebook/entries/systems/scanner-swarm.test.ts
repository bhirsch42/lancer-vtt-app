/**
 * Entry test — `ms_scanner_swarm`: "You gain +1 accuracy on tech attacks against adjacent
 * characters."
 *
 * **Carrier vector.** A system clause injected through `pilotEffectIds` proves the atom works while
 * the real carrier (`base.equippedSystems`) might not reach it; this exact clause once read +1 via
 * `pilotEffectIds` and 0 via `equippedSystems`. So every fixture below carries the entry only in
 * `base.equippedSystems`, like `ms_stable_structure`'s test and `reachableModifierFacets.pin.test.ts`.
 *
 * **Adjacency reads the live map.** The condition is `adjacent_to { who: "self", relativeTo:
 * "target" }` (an unplaced combatant reads false), so every fixture places A at the origin and B
 * either 1 cell away (adjacent) or 3 (not) — the same placement bar as `pg_patch`'s test.
 *
 * **Every fact isolated** — four fixtures, each changing one of the clause's independent facts:
 *   1. equipped + adjacent + tech → the bonus LANDS.
 *   2. NOT equipped (same adjacency, same tech attack) → 0 — the carrier-vector negative.
 *   3. equipped + tech, but NOT adjacent → 0 — the adjacency condition discriminates.
 *   4. equipped + adjacent, but NOT a tech attack → 0 — the `tech: true` match discriminates.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type EffectsConfig, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_scanner_swarm";

const WEAPON: WeaponProfile = {
  id: "mw_test_scanner_swarm_probe",
  name: "Test Tech Probe",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A mech carrying Scanner Swarm in its frozen `base.equippedSystems` — WHERE A MECH SYSTEM REALLY LIVES, never `pilotEffectIds`. */
function mechWithScannerSwarm(id: string): Combatant {
  return {
    id,
    pos: squareCell(0, 0),
    kind: "mech",
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      allegiance: "pc",
      weapons: [WEAPON],
      equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Scanner Swarm" }],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** The carrier-vector negative control: no `equippedSystems` at all. */
function mechWithoutScannerSwarm(id: string): Combatant {
  const c = mechWithScannerSwarm(id);
  return { ...c, base: { ...c.base, equippedSystems: undefined } };
}

function target(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    pos,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 5, edef: 5, speed: 4, size: 1, attackBonus: 2, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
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

function toHitOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

/**
 * Fires an attack from "A" (at the origin) at "B" — 1 cell away when `adjacent`, else 3. `tech`/`adjacent`
 * vary per case; carrier presence is the caller's fixture choice.
 */
function fireAt(args: {
  attacker: Combatant;
  tech: boolean;
  adjacent: boolean;
  overlay: Record<string, OverlayEntry>;
}): Resolved {
  const state = arena(args.attacker, target("B", squareCell(args.adjacent ? 1 : 3, 0)));
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: "A",
    target: { kind: "unit", id: "B" },
    weapon: WEAPON.id,
    accuracy: 0,
    tech: args.tech,
  };
  const effects: EffectsConfig = { overlay: args.overlay };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 5, 4])), actorId: "authority", effects });
  return resolved(r);
}

describe("ms_scanner_swarm — +1 Accuracy on tech attacks against adjacent characters", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as the RAW-matching compound modifier", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          match: { family: "attack", tech: true },
          condition: { op: "adjacent_to", who: "self", relativeTo: "target" },
          mod: { attackerAccuracy: 1 },
        },
      ],
    });
  });

  test("equipped + adjacent + tech attack: the +1 Accuracy LANDS on the real to_hit step", () => {
    const r = fireAt({ attacker: mechWithScannerSwarm("A"), tech: true, adjacent: true, overlay });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(toHit.accuracy).toBeGreaterThan(0);
  });

  test("NEGATIVE (carrier vector): the SAME adjacent tech attack with Scanner Swarm NOT equipped gets no bonus", () => {
    const r = fireAt({ attacker: mechWithoutScannerSwarm("A"), tech: true, adjacent: true, overlay });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("NEGATIVE (adjacency discriminator): equipped + tech attack, but the target is NOT adjacent — no bonus", () => {
    const r = fireAt({ attacker: mechWithScannerSwarm("A"), tech: true, adjacent: false, overlay });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("NEGATIVE (match discriminator): equipped + adjacent, but the attack is NOT tech — no bonus", () => {
    const r = fireAt({ attacker: mechWithScannerSwarm("A"), tech: false, adjacent: true, overlay });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("control: without the entity in the overlay at all, a matching adjacent tech attack gets nothing (honest degrade)", () => {
    const r = fireAt({ attacker: mechWithScannerSwarm("A"), tech: true, adjacent: true, overlay: { ...SEED_OVERLAY } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
  });
});
