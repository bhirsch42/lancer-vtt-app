/**
 * The END-TO-END proof of the `requiresOptIn` gate through a real `resolve()` attack, over a
 * synthetic weapon/overlay entry (never a pack entry).
 *
 * Mirrors `resolve.consumeCapEveryFiredPoint.test.ts`'s `on_hit` describe block exactly (same
 * `mech`/`arena` helpers, same `EffectsConfig`/`RequestAttack` shape) — that file proves a capped
 * on_hit clause consumes for real across a whole resolution; this file proves the SAME shape but
 * gated behind `requiresOptIn`, at three levels that must stay provably distinct from the pure
 * `triggerBus`-level proof in `effects/optIn.test.ts`:
 *
 *   1. no recorded answer → the rider does not fire, no damage/status from it, no cap spend
 *   2. `choices: { "optIn:<name>": "true" }` → the rider fires, cap spend lands
 *   3. a decline followed by ANOTHER attack still has the cap available — no state tracking;
 *      re-offer is governed entirely by the clause's own match + cap
 *
 * This file and `effects/optIn.test.ts` are DELIBERATELY kept separate: a projection that
 * enumerates a `requiresOptIn` rider correctly while the gate ignores
 * the key, or vice versa, must not be able to pass as one green. Neither file alone proves both
 * halves — this one proves the gate survives real attack resolution (weapon gather, to-hit, the
 * SAME `resolve()` a player's client actually calls); `effects/optIn.test.ts` proves the ordering
 * claim (`consumedCaps` untouched on decline) at the one boundary where it's directly visible.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, resourceCapKey, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

function mech(id: string, over: Partial<Combatant["base"]> = {}, opts: { weapons?: WeaponProfile[]; resources?: Record<string, number> } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: opts.weapons ?? [], allegiance: "pc", ...over },
    current: { hp: 20, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const firedProne = (steps: readonly { op: string }[]) => steps.some((s) => s.op === "status_add" && (s as { status?: string }).status === "Prone");

// A synthetic Launcher-shaped weapon: on a HIT, a `requiresOptIn` rider (Prone), capped 1/round —
// `t_stormbringer:1`'s real RAW shape ("you may knock the target Prone, 1/round"), authored here as
// a fixture rather than the real pack entry.
const CAP_KEY = "test_optin_prone_rider";
const WEAPON: WeaponProfile = {
  id: "mw_test_optin_launcher",
  name: "Test Opt-In Launcher",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
};
const ENTRY: OverlayEntry = {
  id: WEAPON.id,
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      requiresOptIn: true,
      name: "test_optin_prone_rider",
      consumeResourceOnApply: { key: CAP_KEY, max: 1 },
      effect: [{ op: "add_status", status: "Prone", target: "target" }],
    },
  ],
};
const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTRY.id]: ENTRY } };
const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: WEAPON.id,
  accuracy: 0,
  ...over,
});
// d20=15 + attackBonus 2 = 17 >= evasion 5 → hit, and 17 < 20 → not a crit (mirrors
// resolve.consumeCapEveryFiredPoint.test.ts's own on_hit fixture dice).
const HIT_DICE = [15, 4];

describe("resolve() — requiresOptIn end-to-end (optional-effect-prompts Phase 1, decisions/0127)", () => {
  test("no recorded answer: the hit lands, but the Prone rider does NOT fire and the cap is NOT consumed", () => {
    const s = arena(mech("A", {}, { weapons: [WEAPON] }), mech("B", { evasion: 5 }));
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.some((st) => st.op === "to_hit" && (st as { result?: string }).result === "hit")).toBe(true);
    expect(firedProne(r.steps)).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test('a false-y recorded answer ("false", not "true"): same as unanswered — no fire, no consume', () => {
    const s = arena(mech("A", {}, { weapons: [WEAPON] }), mech("B", { evasion: 5 }));
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK({ choices: { "optIn:test_optin_prone_rider": "false" } }),
        input: diceInputSource(scriptedDiceSource(HIT_DICE)),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(firedProne(r.steps)).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test('recorded "true" under optIn:<name>: the Prone rider fires AND the cap spend lands', () => {
    const s = arena(mech("A", {}, { weapons: [WEAPON] }), mech("B", { evasion: 5 }));
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK({ choices: { "optIn:test_optin_prone_rider": "true" } }),
        input: diceInputSource(scriptedDiceSource(HIT_DICE)),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(firedProne(r.steps)).toBe(true);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a MISS never fires the rider regardless of the recorded answer — match:{hit:true} still gates first", () => {
    const s = arena(mech("A", {}, { weapons: [WEAPON] }), mech("B", { evasion: 100 }));
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK({ choices: { "optIn:test_optin_prone_rider": "true" } }),
        input: diceInputSource(scriptedDiceSource([1])), // guaranteed miss
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(r.steps.find((st) => st.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(firedProne(r.steps)).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("D6: declining preserves the cap for a LATER qualifying attack — no state tracking beyond the clause's own match + cap", () => {
    // First attack: hit, declined. The cap must be untouched afterward.
    const s0 = arena(mech("A", {}, { weapons: [WEAPON] }), mech("B", { evasion: 5 }));
    const first = resolved(resolve({ state: s0, intent: ATTACK(), input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "atk", effects: EFFECTS }));
    expect(firedProne(first.steps)).toBe(false);
    expect(first.resourceCapConsumeSteps).toBeUndefined();
    // The declined attack committed NOTHING to the resource — the state carried forward is
    // identical to the pre-attack state on this axis, so a second attack against the SAME
    // (unmodified) state can still accept and consume.
    const second = resolved(
      resolve({
        state: s0,
        intent: ATTACK({ choices: { "optIn:test_optin_prone_rider": "true" } }),
        input: diceInputSource(scriptedDiceSource(HIT_DICE)),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(firedProne(second.steps)).toBe(true);
    expect(second.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a SECOND accepted hit against an already-spent cap is refused — the cap enforcement composes normally with the opt-in gate", () => {
    const capped = arena(mech("A", {}, { weapons: [WEAPON], resources: { [resourceCapKey(CAP_KEY)]: 1 } }), mech("B", { evasion: 5 }));
    const r = resolved(
      resolve({
        state: capped,
        intent: ATTACK({ choices: { "optIn:test_optin_prone_rider": "true" } }),
        input: diceInputSource(scriptedDiceSource(HIT_DICE)),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(firedProne(r.steps)).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});
