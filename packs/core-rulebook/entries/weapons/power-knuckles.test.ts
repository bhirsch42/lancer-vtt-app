/**
 * Entry test — `mw_power_knuckles`, on a crit: "Your target must succeed on a Hull save or be
 * knocked Prone." Modeled as an on-crit `force_save` (Hull, vs the attacker's frozen `saveTarget`)
 * whose fail lands Prone until the end of the target's next turn.
 *
 * Follows the `tg_inaccurate` shape (TESTING.md):
 *   1. Load the SHIPPED pure data, schema-gate it.
 *   2. Setup: a fixture attacker (saveTarget 13) with a Power Knuckles fixture profile vs
 *      a plain target (save 0).
 *   3. Scripted dice forcing a CRIT (d20=20) + a FAILED Hull save (d20=1: 1+0=1 < 13).
 *   4. End-state assertion: the resolved steps carry a failed Hull save + Prone landing.
 *   5. Control: the same fixture WITHOUT the shipped entry in the overlay resolves the
 *      attack with no save/status at all — isolating the effect to the authored content.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type SaveStep,
  type StatusAddStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

/** Power Knuckles as a frozen weapon profile (fixture stats — no core LCP is vendored). */
const POWER_KNUCKLES: WeaponProfile = {
  id: "mw_power_knuckles",
  name: "Power Knuckles",
  damage: { count: 1, sides: 3, bonus: 1, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, weapons: [POWER_KNUCKLES], ...over },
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

const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_power_knuckles", accuracy: 0 };

describe("mw_power_knuckles — on_crit Hull save or Prone", () => {
  const shipped = loadEntry("mw_power_knuckles");

  test("the shipped entry schema-validates and is the on_crit force_save→Prone rider", () => {
    expect(shipped).toEqual({
      id: "mw_power_knuckles",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", crit: true },
          effect: [
            {
              op: "force_save",
              stat: "hull",
              actor: "target",
              // the RAW "Hull save or knocked Prone" is
              // exactly one of the two force_save.cause values ms_stable_structure's saveScope.cause
              // scopes its +1 Accuracy boon against — see systems/stable-structure.test.ts's
              // "PRODUCER PROOF" describe for the real end-to-end proof this authoring enables.
              cause: "prone",
              on_fail: [{ op: "add_status", status: "Prone", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
            },
          ],
        },
      ],
    });
  });

  test("a CRIT + FAILED Hull save lands Prone on the target", () => {
    const state = arena(mech("A"), mech("B"));
    // to-hit d20=20 -> crit (>=20). damage 1d3+1: draw two dice for the crit pool, keep one (3), +1 = 4.
    // on_crit save d20=1 -> 1+0=1 < saveTarget 13 -> fail -> Prone.
    const r = resolved(
      resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 3, 1, 1])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, mw_power_knuckles: shipped } } }),
    );
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "hull", result: "fail" });
    const add = r.steps.find((s): s is StatusAddStep => s.op === "status_add");
    expect(add).toMatchObject({ status: "Prone", expiry: { kind: "turn", edge: "end", who: "target" }, target: "B" });
  });

  test("control: without the shipped entry in the overlay, the SAME crit fires no save/status at all", () => {
    const state = arena(mech("A"), mech("B"));
    const r = resolved(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 3, 1])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }));
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });
});
