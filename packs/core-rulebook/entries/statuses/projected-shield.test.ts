/**
 * Entry test — "Projected Shield" (status marker, migrated from seedEntries.ts's
 * PROJECTED_SHIELD const — `sidecar-runtime-loading` Phase 2). Planted by the
 * `ms_type_3_projected_shield` Protocol (GMS): "all ranged or melee attacks that they
 * make against you or that you make against them gain +2 Difficulty..." Modeled as two
 * condition-gated +-2 Difficulty modifiers covering BOTH directions of the pair, via
 * `target_is`/`attacker_is` identity predicates resolved against the instance's own
 * bound `partner`.
 *
 * Name-keyed status marker. Mirrors
 * `packages/rules/src/encounter/resolve.p3.test.ts`'s "Type-3 Projected Shield" worked
 * shape.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const PLAIN: WeaponProfile = { id: "mw_plain", name: "Plain Weapon", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

function combatant(id: string, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [PLAIN] },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

type ToHitOfArgs = { attacker: string; target: string; overlay: Record<string, OverlayEntry>; state: EncounterState; tech?: boolean };
function toHitOf(args: ToHitOfArgs): ToHitStep {
  const { attacker, target, overlay, state, tech } = args;
  const intent: RequestAttack = { type: "request_attack", attacker, target: { kind: "unit", id: target }, accuracy: 0, ...(tech ? { tech: true } : {}) };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 3, 3])), actorId: "authority", effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!toHit) throw new Error("no to_hit step");
  return toHit;
}

describe('entry test: "Projected Shield" — +-2 Difficulty in both directions of the nominated pair', () => {
  const shipped = loadEntry("Projected Shield");

  test("the shipped entry schema-validates and is the target_is/attacker_is pair", () => {
    expect(shipped).toEqual({
      id: "Projected Shield",
      effects: [
        { kind: "modifier", condition: { op: "target_is", who: "partner" }, match: { family: "attack", tech: false }, mod: { attackerAccuracy: -2 } },
        { kind: "modifier", condition: { op: "attacker_is", who: "partner" }, match: { family: "attack", tech: false }, mod: { targetAccuracy: -2 } },
      ],
    });
  });

  test("direction 1 — the NOMINEE's own attack against the Protocol user gets -2 attacker accuracy", () => {
    const nominee = combatant("N", [{ name: "Projected Shield", expiry: { kind: "turn", edge: "start", who: "source" }, partner: "P" }]);
    const state = arena(nominee, combatant("P"));
    const overlay = { ...SEED_OVERLAY, "Projected Shield": shipped };
    const toHit = toHitOf({ attacker: "N", target: "P", overlay, state });
    expect(toHit.statusAccuracy?.attacker).toBe(-2);
  });

  test("direction 2 — the Protocol user's OWN attack against the nominee gets -2 target accuracy", () => {
    const nominee = combatant("N", [{ name: "Projected Shield", expiry: { kind: "turn", edge: "start", who: "source" }, partner: "P" }]);
    const state = arena(combatant("P"), nominee);
    const overlay = { ...SEED_OVERLAY, "Projected Shield": shipped };
    const toHit = toHitOf({ attacker: "P", target: "N", overlay, state });
    expect(toHit.statusAccuracy?.target).toBe(-2);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
  });

  test("control: a THIRD party attacking the nominee is unaffected — the pair-gate only fires for the bound partner", () => {
    const nominee = combatant("N", [{ name: "Projected Shield", expiry: { kind: "turn", edge: "start", who: "source" }, partner: "P" }]);
    const state = arena(combatant("C"), nominee);
    const overlay = { ...SEED_OVERLAY, "Projected Shield": shipped };
    const toHit = toHitOf({ attacker: "C", target: "N", overlay, state });
    expect(toHit.statusAccuracy?.attacker).toBe(0);
  });

  test("RAW p.121 names ranged or melee attacks only — a TECH attack between the pair takes no Difficulty, either direction", () => {
    const nominee = combatant("N", [{ name: "Projected Shield", expiry: { kind: "turn", edge: "start", who: "source" }, partner: "P" }]);
    const state = arena(nominee, combatant("P"));
    const overlay = { ...SEED_OVERLAY, "Projected Shield": shipped };
    const nomineeInvades = toHitOf({ attacker: "N", target: "P", overlay, state, tech: true });
    expect(nomineeInvades.statusAccuracy?.attacker ?? 0).toBe(0);
    const userInvades = toHitOf({ attacker: "P", target: "N", overlay, state, tech: true });
    expect(userInvades.statusAccuracy?.target ?? 0).toBe(0);
  });
});
