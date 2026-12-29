/**
 * The rider is the seam: `refereeIntent`'s primary-entry `broadcastRider`
 * (`ResolutionBroadcastRider`) is the drop point the whole warnings wire-through hangs off.
 * `resolve()`'s `Resolved.warnings` is asserted at the resolver tier
 * (`resolve.immunity.test.ts`); this test proves the stamp one level up — an IMMUNE
 * resolution's rider carries `resolution.warnings`, and a clean resolution's rider omits the
 * field entirely, never an empty array.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import type { LoadedOverlay } from "../effects";
import {
  isResolutionBroadcastRider,
  refereeIntent,
  type GenericResolutionIntent,
  type RefereeIntentCtx,
} from "./refereeIntent";

const KINETIC_2D6: WeaponProfile = {
  id: "w_kinetic",
  name: "Kinetic 2d6",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function unit(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [KINETIC_2D6], allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(attacker: Combatant, target: Combatant): EncounterState {
  let s = emptyEncounter("enc-warnings-rider", "Arena");
  for (const c of [attacker, target]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** Mirrors `resolve.immunity.test.ts`'s synthetic overlay — damage-scope Immunity, all types. */
const IMMUNE_OVERLAY: LoadedOverlay = {
  "All-Immune": { id: "All-Immune", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "damage" }] } }] },
};

const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };

function ctxWith(overlay: LoadedOverlay): RefereeIntentCtx {
  return { actorId: "A", dice: scriptedDiceSource([15, 4, 4]), overlay, checkpointConsumers: [] };
}

describe("refereeIntent's primary-entry broadcastRider carries resolver warnings (resolver-warnings-wire-through Phase 1)", () => {
  test("an IMMUNE resolution's rider carries resolution.warnings", () => {
    const target = unit("B");
    target.statuses = [{ name: "All-Immune", expiry: { kind: "until_removed" } }];
    const state = arena(unit("A"), target);

    const plan = refereeIntent(state, ATTACK as GenericResolutionIntent, ctxWith(IMMUNE_OVERLAY));
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    const primary = plan.entries[0];
    expect(primary).toBeDefined();
    const rider = primary!.broadcastRider;
    expect(isResolutionBroadcastRider(rider)).toBe(true);
    if (!isResolutionBroadcastRider(rider)) throw new Error("unreachable");
    expect(rider.resolution.warnings).toBeDefined();
    expect(rider.resolution.warnings!.some((w) => w.includes("IMMUNE"))).toBe(true);
  });

  test("a clean (non-immune) resolution's rider OMITS resolution.warnings entirely — never an empty array", () => {
    const state = arena(unit("A"), unit("B"));

    // The overlay exists but B carries no status granting it, so the resolution is clean.
    const plan = refereeIntent(state, ATTACK as GenericResolutionIntent, ctxWith(IMMUNE_OVERLAY));
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    const primary = plan.entries[0];
    expect(primary).toBeDefined();
    const rider = primary!.broadcastRider;
    expect(isResolutionBroadcastRider(rider)).toBe(true);
    if (!isResolutionBroadcastRider(rider)) throw new Error("unreachable");
    expect(rider.resolution.warnings).toBeUndefined();
    expect("warnings" in rider.resolution).toBe(false);
  });
});

// ── Blanket-immunity targeting gate (Stasis "can't be targeted") ──

const BLANKET_OVERLAY: LoadedOverlay = {
  Stasis: { id: "Stasis", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "all" }] } }] },
};

describe("refereeIntent — a blanket-immune target REJECTS a direct attack (Stasis \"can't be targeted\")", () => {
  test("a direct unit-target attack on a Stasis'd combatant is rejected before resolution", () => {
    const target = unit("B");
    target.statuses = [{ name: "Stasis", expiry: { kind: "turn", edge: "end", who: "target" } }];
    const state = arena(unit("A"), target);

    const plan = refereeIntent(state, ATTACK as GenericResolutionIntent, ctxWith(BLANKET_OVERLAY));
    expect(plan.rejection).toBeDefined();
    expect(plan.rejection!.message).toContain("can't be targeted");
    expect(plan.entries.length).toBe(0);
  });

  test("the SAME attack lands (no rejection) when B carries no blanket immunity — the control", () => {
    const state = arena(unit("A"), unit("B"));
    const plan = refereeIntent(state, ATTACK as GenericResolutionIntent, ctxWith(BLANKET_OVERLAY));
    expect(plan.rejection).toBeUndefined();
    expect(plan.entries.length).toBeGreaterThan(0);
  });
});

// ── The targeting-gate DIFFERENCE between Stasis's `{kind:"all"}` (rejects, above) and Stay of
// Execution's `{kind:"damage_and_effects"}` (does not) ──

const DAMAGE_AND_EFFECTS_OVERLAY: LoadedOverlay = {
  "Stay of Execution": { id: "Stay of Execution", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "damage_and_effects" }] } }] },
};

describe('refereeIntent — a `{kind:"damage_and_effects"}`-marked target does NOT reject targeting (differs from Stasis\'s `{kind:"all"}` above)', () => {
  test("a direct unit-target attack on a Stay-of-Execution'd combatant is NOT rejected — the attack still resolves (immunity blocks the damage/effect separately, never the targeting)", () => {
    const target = unit("B");
    target.statuses = [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }];
    const state = arena(unit("A"), target);

    const plan = refereeIntent(state, ATTACK as GenericResolutionIntent, ctxWith(DAMAGE_AND_EFFECTS_OVERLAY));
    expect(plan.rejection).toBeUndefined();
    expect(plan.entries.length).toBeGreaterThan(0);
  });
});
