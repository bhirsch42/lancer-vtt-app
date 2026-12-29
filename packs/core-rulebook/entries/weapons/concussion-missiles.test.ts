/**
 * Entry test — `mw_concussion_missiles`: "The target must succeed on a Hull save or become Impaired
 * until the end of their next turn." Modeled as an on-hit `force_save` (Hull, vs the attacker's
 * frozen `saveTarget`) whose fail lands Impaired until the end of the target's next turn.
 *
 * Follows the `tg_inaccurate` shape (TESTING.md): shipped-data load, a fixture attack, scripted
 * dice, end-state assertion, and a no-overlay control.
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

const CONCUSSION_MISSILES: WeaponProfile = {
  id: "mw_concussion_missiles",
  name: "Concussion Missiles",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, weapons: [CONCUSSION_MISSILES], ...over },
    current: { hp: 15, heat: 0 },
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

const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_concussion_missiles", accuracy: 0 };

describe("mw_concussion_missiles — on_hit Hull save or Impaired", () => {
  const shipped = loadEntry("mw_concussion_missiles");

  test("the shipped entry schema-validates and is the on_hit force_save→Impaired rider", () => {
    expect(shipped).toEqual({
      id: "mw_concussion_missiles",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
          effect: [
            {
              op: "force_save",
              stat: "hull",
              actor: "target",
              on_fail: [{ op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
            },
          ],
        },
      ],
    });
  });

  test("a HIT + FAILED Hull save lands Impaired on the target", () => {
    const state = arena(mech("A"), mech("B"));
    // to-hit d20=10 -> total 12 >= evasion 8, hit not crit. damage d6=3. save d20=1 -> 1+0=1 < 13 -> fail.
    const r = resolved(
      resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, mw_concussion_missiles: shipped } } }),
    );
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "hull", result: "fail" });
    const add = r.steps.find((s): s is StatusAddStep => s.op === "status_add");
    expect(add).toMatchObject({ status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, target: "B" });
  });

  test("control: without the shipped entry in the overlay, the SAME hit fires no save/status at all", () => {
    const state = arena(mech("A"), mech("B"));
    const r = resolved(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }));
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });
});
