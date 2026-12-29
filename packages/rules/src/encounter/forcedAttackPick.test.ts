/**
 * The weapon-picked `forced_attack` (`ll1-granted-reactions` 2.1, seam S3): a damage-window offer
 * whose effect carries `weapon: { pick }` offers one option per eligible weapon plus Decline, no
 * offer when none is eligible, and the answer binds the weapon the queued attack fires.
 *
 * The clause is test-authored on a pilot effect (the vector Return Fire rides), so each assertion
 * isolates the seam; `t_gunslinger:2`'s entry test proves the shipped talent.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, loadedResourceKey, squareCell, weaponInstanceKey, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { parseOverlayEntry, SEED_OVERLAY, type OverlayEntry } from "./effects";
import { refereeIntent, type GenericResolutionIntent } from "./referee/refereeIntent";
import { diceInputSource, resolve, type NeedsDecision, type Resolved } from "./resolve";

const ranged = (id: string, mount: string, opts: { reach: number; bonus?: number }): WeaponProfile => ({
  id,
  name: id,
  mount,
  damage: { count: 1, sides: 6, bonus: opts.bonus ?? 0, type: "kinetic" },
  range: [{ kind: "range", val: opts.reach }],
  ap: false,
  overkill: false,
  reliable: 0,
});

const AUX_A = ranged("aux_a", "Auxiliary", { reach: 5 });
const AUX_B = ranged("aux_b", "Auxiliary", { reach: 8, bonus: 10 });
const AUX_SHORT = ranged("aux_short", "Auxiliary", { reach: 2 });
const MAIN_RIFLE = ranged("main_rifle", "Main", { reach: 10 });
const AUX_KNIFE: WeaponProfile = { ...AUX_A, id: "aux_knife", name: "aux_knife", range: [{ kind: "threat", val: 5 }] };
const AUX_LOADING: WeaponProfile = { ...AUX_A, id: "aux_loading", name: "aux_loading", loading: true };
const AUX_NO_ATTACK: WeaponProfile = { ...AUX_A, id: "aux_no_attack", name: "aux_no_attack", noAttack: true };

const PICK_PROBE: OverlayEntry = {
  id: "Pick Probe",
  effects: [
    {
      kind: "triggered",
      on: "damage",
      match: { family: "damage", ranged: true, hit: true },
      optional: true,
      effect: [{ op: "forced_attack", weapon: { pick: { mount: "Auxiliary", ranged: true, reach: "range" } }, target: "attacker" }],
    },
  ],
};
const overlay = { ...SEED_OVERLAY, [PICK_PROBE.id]: PICK_PROBE };

const R = "reactor";
const H = "hostile";
const PROMPT = `${R}#0:${R}`;
const NO_BRACE = { [`brace:${R}`]: "decline", [`brace:${H}`]: "decline" };

function mech(id: string, opts: { x: number; weapons: WeaponProfile[]; probe?: boolean; resources?: Record<string, number> }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 30, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: opts.weapons, ...(opts.probe ? { pilotEffectIds: [PICK_PROBE.id] } : {}) },
    current: { hp: 30, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: [],
    pos: squareCell(opts.x, 0),
  };
}

/** The reactor at x=0 with `weapons`; the hostile 4 away with a rifle, its turn in progress. */
function fight(weapons: WeaponProfile[], resources?: Record<string, number>): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of [mech(R, { x: 0, weapons, probe: true, ...(resources ? { resources } : {}) }), mech(H, { x: 4, weapons: [MAIN_RIFLE] })]) {
    state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: H })).state;
}

const intent = (choices: Record<string, string>): RequestAttack => ({ type: "request_attack", attacker: H, target: { kind: "unit", id: R }, weapon: MAIN_RIFLE.id, accuracy: 0, choices });

/** The hostile hits (d20 10 vs Evasion 8), 5 damage. */
function attack(state: EncounterState, choices: Record<string, string>, interactive = true): Resolved | NeedsDecision {
  return resolve({ state, intent: intent({ ...NO_BRACE, ...choices }), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive, overlay } });
}

function offer(state: EncounterState): NeedsDecision {
  const r = attack(state, {});
  if (r.kind !== "needs_decision") throw new Error(`expected the pick offer, got ${r.kind}`);
  expect(r.promptId).toBe(PROMPT);
  expect(r.who).toBe(R);
  return r;
}

describe("forced_attack weapon pick (S3)", () => {
  test("the schema accepts the pick form and rejects an unknown reach", () => {
    expect(parseOverlayEntry(PICK_PROBE).success).toBe(true);
    const bad = { ...PICK_PROBE, effects: [{ ...PICK_PROBE.effects[0]!, effect: [{ op: "forced_attack", weapon: { pick: { reach: "sensors" } } }] }] };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("two eligible weapons give two options plus Decline, labelled by name and keyed by instance key", () => {
    const r = offer(fight([AUX_A, AUX_B]));
    expect(r.options).toEqual([
      { id: weaponInstanceKey(AUX_A), label: "aux_a" },
      { id: weaponInstanceKey(AUX_B), label: "aux_b" },
      { id: "decline", label: "Decline" },
    ]);
  });

  test("a weapon out of range, the wrong mount, a melee weapon, an unloaded one and a reaction-only one are excluded", () => {
    const unloaded = { [loadedResourceKey(weaponInstanceKey(AUX_LOADING))]: 0 };
    const r = offer(fight([AUX_SHORT, MAIN_RIFLE, AUX_KNIFE, AUX_LOADING, AUX_NO_ATTACK, AUX_B], unloaded));
    expect(r.options.map((o) => o.id)).toEqual([weaponInstanceKey(AUX_B), "decline"]);
  });

  test("zero eligible weapons give no offer: the interactive attack resolves without halting", () => {
    const r = attack(fight([AUX_SHORT, MAIN_RIFLE]), {});
    expect(r.kind).toBe("resolved");
    expect((r as Resolved).forcedAttacks).toBeUndefined();
  });

  test("the answer binds the weapon on the queued request; Decline queues nothing", () => {
    const state = fight([AUX_A, AUX_B]);
    const picked = attack(state, { [PROMPT]: weaponInstanceKey(AUX_B) }, false) as Resolved;
    expect(picked.forcedAttacks).toEqual([{ attacker: R, target: H, weapon: weaponInstanceKey(AUX_B) }]);
    const declined = attack(state, { [PROMPT]: "decline" }, false) as Resolved;
    expect(declined.forcedAttacks).toBeUndefined();
  });

  test("an answer naming an ineligible weapon is not taken: the offer prompts again", () => {
    const r = attack(fight([AUX_A, AUX_SHORT]), { [PROMPT]: weaponInstanceKey(AUX_SHORT) });
    expect(r.kind).toBe("needs_decision");
    expect((r as NeedsDecision).promptId).toBe(PROMPT);
  });

  test("the recorded answer replays the same weapon through the referee: the nested attack fires it", () => {
    const state = fight([AUX_A, AUX_B]);
    const choices = { ...NO_BRACE, [PROMPT]: weaponInstanceKey(AUX_B) };
    const run = () =>
      refereeIntent(state, intent(choices) as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([10, 5, 10, 2]), overlay, checkpointConsumers: [] });
    for (const plan of [run(), run()]) {
      expect(plan.rejection).toBeUndefined();
      expect(plan.needsDecision).toBeUndefined();
      // AUX_B's +10 bonus is the witness: AUX_A would deal 2.
      const final = plan.finalState;
      expect(final.combatants[H]!.current.hp).toBe(30 - 12);
      expect(final.combatants[R]!.current.hp).toBe(30 - 5);
    }
  });
});
