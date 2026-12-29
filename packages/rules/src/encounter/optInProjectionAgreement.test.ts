/**
 * The PROJECTION/ENGINE AGREEMENT proof: the set the projection advertises must match what the
 * engine actually
 * gates." `previewOptInRiders.test.ts` proves enumeration alone; `resolve.optIn.test.ts` proves
 * application alone. Neither proves the two AGREE on which weapon is eligible — a projection that
 * lists a rider for a weapon the engine's own `match` would never let fire (or the reverse: a
 * weapon the engine WOULD fire for, silently missing from the projection) is exactly the kind of
 * two-mirrored-implementations divergence this file exists to catch. It drives BOTH
 * `previewOptInRiders` and a real `resolve()` attack over the SAME fixture/weapon pair and asserts
 * they land on the same verdict for each.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { previewOptInRiders, resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

const TALENT_ID = "t_test_optin_talent:1";
const RIDER_NAME = "test_optin_launcher_rider";
const TALENT_ENTRY: OverlayEntry = {
  id: TALENT_ID,
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true, weaponType: "Launcher" },
      requiresOptIn: true,
      name: RIDER_NAME,
      effect: [{ op: "add_status", status: "Prone", until: { kind: "until_removed" }, target: "target" }],
    },
  ],
};
const OVERLAY = { ...SEED_OVERLAY, [TALENT_ID]: TALENT_ENTRY };
const EFFECTS: EffectsConfig = { overlay: OVERLAY };

// `family.ts`'s `AttackMatchPreRollKey` classification proof: `actionId` names a granted
// action's composite id (e.g. `"ms_markerlight:0"`),
// never an ordinary weapon's own compendium id — so a rider gated on it must be invisible to
// BOTH the projection and the engine for an ordinary weapon attack, same as the weaponType
// case above but discriminating on a different pre-roll-knowable facet.
const ACTION_TALENT_ID = "t_test_optin_action_talent:1";
const ACTION_RIDER_NAME = "test_optin_action_rider";
const GRANTED_ACTION_ID = "ms_markerlight:0";
const ACTION_TALENT_ENTRY: OverlayEntry = {
  id: ACTION_TALENT_ID,
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true, actionId: GRANTED_ACTION_ID },
      requiresOptIn: true,
      name: ACTION_RIDER_NAME,
      effect: [{ op: "add_status", status: "Prone", until: { kind: "until_removed" }, target: "target" }],
    },
  ],
};
const ACTION_OVERLAY = { ...SEED_OVERLAY, [ACTION_TALENT_ID]: ACTION_TALENT_ENTRY };
const ACTION_EFFECTS: EffectsConfig = { overlay: ACTION_OVERLAY };

const LAUNCHER: WeaponProfile = {
  id: "mw_test_launcher",
  name: "Test Launcher",
  type: "Launcher",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};
const RIFLE: WeaponProfile = {
  id: "mw_test_rifle",
  name: "Test Rifle",
  type: "Rifle",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

function mech(id: string, weapons: WeaponProfile[], pilotEffectIds: string[] = [TALENT_ID]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc",
      weapons,
      pilotEffectIds,
    },
    current: { hp: 20, heat: 0 },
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

const firedRider = (steps: readonly { op: string }[]) => steps.some((s) => s.op === "status_add" && (s as { status?: string }).status === "Prone");

// d20=15 + attackBonus 2 = 17 >= evasion 5 → hit, and not a natural 20 → not a crit.
const HIT_DICE = [15, 4];

describe("previewOptInRiders vs the real engine gate — agreement (optional-effect-prompts Phase 2)", () => {
  test("ELIGIBLE weapon: projected AND, when accepted, actually fires through resolve()", () => {
    const s = arena(mech("A", [LAUNCHER, RIFLE]), mech("B", [RIFLE]));

    const riders = previewOptInRiders({ state: s, attackerId: "A", weapon: LAUNCHER.id, overlay: OVERLAY });
    expect(riders.map((r) => r.name)).toEqual([RIDER_NAME]);

    const attack: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: LAUNCHER.id,
      accuracy: 0,
      choices: { [riders[0]!.key]: "true" },
    };
    const r = resolved(resolve({ state: s, intent: attack, input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.some((st) => st.op === "to_hit" && (st as { result?: string }).result === "hit")).toBe(true);
    expect(firedRider(r.steps)).toBe(true);
  });

  test("INELIGIBLE weapon: NOT projected, and even a forged accepted answer never fires it — the engine's own weaponType match agrees with the projection's silence", () => {
    const s = arena(mech("A", [LAUNCHER, RIFLE]), mech("B", [RIFLE]));

    const riders = previewOptInRiders({ state: s, attackerId: "A", weapon: RIFLE.id, overlay: OVERLAY });
    expect(riders).toEqual([]);

    // Forge the answer key anyway (as if a stale/malicious client sent it) — the engine's own
    // `match.weaponType` gate, not just the absence of a checkbox, is what keeps this from firing.
    const attack: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: RIFLE.id,
      accuracy: 0,
      choices: { [`optIn:${RIDER_NAME}`]: "true" },
    };
    const r = resolved(resolve({ state: s, intent: attack, input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.some((st) => st.op === "to_hit" && (st as { result?: string }).result === "hit")).toBe(true);
    expect(firedRider(r.steps)).toBe(false);
  });

  test("actionId-gated rider: NOT projected for an ORDINARY weapon attack, and even a forged accepted answer never fires it — closes the enumeration-layer over-grant `AttackMatchPreRollKey` guards against", () => {
    // The carrier holds the actionId-gated talent but no granted action produces
    // `GRANTED_ACTION_ID` here — the point is that an ORDINARY weapon attack's own resolved
    // id (`LAUNCHER.id`, via `attackHandlerId`'s fallback) never equals a granted-action
    // composite id, so the rider must be invisible whether or not the carrier ever actually
    // gets the granted action.
    const s = arena(mech("A", [LAUNCHER, RIFLE], [ACTION_TALENT_ID]), mech("B", [RIFLE]));

    const riders = previewOptInRiders({ state: s, attackerId: "A", weapon: LAUNCHER.id, overlay: ACTION_OVERLAY });
    expect(riders).toEqual([]);

    // Forge the answer key anyway (as if a stale/malicious client sent it) — the engine's own
    // `match.actionId` gate, not just the absence of a checkbox, is what keeps this from firing.
    const attack: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: LAUNCHER.id,
      accuracy: 0,
      choices: { [`optIn:${ACTION_RIDER_NAME}`]: "true" },
    };
    const r = resolved(resolve({ state: s, intent: attack, input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "atk", effects: ACTION_EFFECTS }));
    expect(r.steps.some((st) => st.op === "to_hit" && (st as { result?: string }).result === "hit")).toBe(true);
    expect(firedRider(r.steps)).toBe(false);
  });
});
