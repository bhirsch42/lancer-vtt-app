/**
 * Entry test — `t_centimane:1` (Centimane rank 1 "Ten Thousand Teeth").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_centimane.ranks[0]): "1/round, when you perform
 * a critical hit with a Nexus, your target must pass a Systems save or become Impaired and Slowed
 * until the end of their next turn." A `triggered` clause at `on: "attack"` with
 * `match: { family: "attack", crit: true, weaponType: "Nexus" }` (`trigger-event-families`
 * native shape — the retired `on_crit` point + `{ op: "weapon_type" }` predicate collapse into
 * one attack-family match), carrying `consumeResourceOnApply: { key: "t_centimane:1", max: 1 }`
 * (the automatic 1/round cap). The effect is `force_save` (Systems, vs the attacker's frozen
 * `saveTarget`) whose `on_fail` lands BOTH `Impaired` and `Slowed`, each `until:
 * "target_next_turn_end"` — the exact combo + duration `act_invade`'s FRAGMENT SIGNAL branch
 * already seeds (`seedEntries.ts`'s `INVADE`), and the same `force_save`→`on_fail`→`add_status`
 * shape `mw_concussion_missiles`/`mw_power_knuckles` use (here gated on `crit: true`, like Power
 * Knuckles, not `hit: true`).
 *
 * **The mechanism (verified before writing this entry test):** `weaponType` reaches a `triggered`
 * clause's `match` since the engine-follow-up (`interpret.test.ts`'s "trigger bus (D8)" describe
 * block, the `weaponType`-gated crit case is the direct precedent). `TriggeredEffect.
 * consumeResourceOnApply` is gated+consumed inside `fireTrigger` (`triggerBus.ts`), pinned by
 * `resourceCap.test.ts`'s pure unit floor (its crit-match case is the direct precedent, using the
 * SAME `"centimane_crit"`-style key naming this entry test's real key echoes) — this entry test proves it
 * end-to-end through the real `resolve()` pipeline, mirroring `weapons/power-knuckles.test.ts`'s
 * crit-dice sequencing (`[20, <2 crit-pool draws>, <save d20>]`) for a `count:1,sides:3` weapon.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  resourceCapKey,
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

const ENTITY_ID = "t_centimane:1";
const CAP_KEY = resourceCapKey(ENTITY_ID);

/** A Nexus-classed weapon, same damage profile as `mw_power_knuckles`'s fixture (1d3+1) so the crit-pool dice sequencing matches its proven entry test. */
const NEXUS_WEAPON: WeaponProfile = {
  id: "mw_plain_nexus",
  name: "Plain Nexus Weapon",
  type: "Nexus",
  damage: { count: 1, sides: 3, bonus: 1, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** Same damage profile, WRONG class (Rifle, not Nexus) — isolates the `weaponType` match field. */
const RIFLE_WEAPON: WeaponProfile = {
  id: "mw_plain_rifle",
  name: "Plain Rifle",
  type: "Rifle",
  damage: { count: 1, sides: 3, bonus: 1, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function mech(
  id: string,
  opts: { weapons?: WeaponProfile[]; save?: number; saveTarget?: number; resources?: Record<string, number>; pilotEffectIds?: string[] } = {},
): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      saveTarget: opts.saveTarget ?? 13,
      weapons: opts.weapons ?? [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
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

const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_plain_nexus", accuracy: 0 };

describe("t_centimane:1 — 1/round, on-crit with a Nexus: Systems save or Impaired+Slowed", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the capped on-crit force_save→debuff trigger", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", crit: true, weaponType: "Nexus" },
          consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          effect: [
            {
              op: "force_save",
              stat: "systems",
              actor: "target",
              on_fail: [
                { op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
                { op: "add_status", status: "Slowed", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
              ],
            },
          ],
        },
      ],
    });
  });

  test("a CRIT with a Nexus + FAILED Systems save lands BOTH Impaired and Slowed, and spends the cap", () => {
    const state = arena(mech("A", { weapons: [NEXUS_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { save: 0 }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // to-hit d20=20 -> crit. damage 1d3+1: two crit-pool draws (3, 1), keep higher (3), +1 = 4
    // (mirrors mw_power_knuckles' own entry test — identical damage profile). on_crit save d20=1 ->
    // 1+0=1 < saveTarget 13 -> fail -> Impaired + Slowed.
    const r = resolved(
      resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 3, 1, 1])), actorId: "authority", effects: { overlay } }),
    );
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "systems", result: "fail" });
    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds).toEqual([
      { op: "status_add", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
      { op: "status_add", target: "B", status: "Slowed", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
    ]);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("control: a CRIT with a Nexus + PASSED Systems save — no status lands, but the cap IS still spent (the clause fired)", () => {
    const state = arena(mech("A", { weapons: [NEXUS_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { save: 20 }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // save d20=20 -> 20+20=40 >= saveTarget 13 -> pass -> no status.
    const r = resolved(
      resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 3, 1, 20])), actorId: "authority", effects: { overlay } }),
    );
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "systems", result: "pass" });
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("control: a CRIT with a WRONG weapon class (Rifle, not Nexus) — the trigger never fires, nothing consumed", () => {
    const state = arena(mech("A", { weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { save: 0 }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolved(
      resolve({
        state,
        intent: { ...ATTACK, weapon: "mw_plain_rifle" },
        input: diceInputSource(scriptedDiceSource([20, 3, 1])),
        actorId: "authority",
        effects: { overlay },
      }),
    );
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap: the 1/round budget already spent this round REFUSES the (2nd) crit's trigger entirely — no save, no status, nothing further consumed", () => {
    const state = arena(mech("A", { weapons: [NEXUS_WEAPON], resources: { [CAP_KEY]: 1 }, pilotEffectIds: [ENTITY_ID] }), mech("B", { save: 0 }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolved(
      resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 3, 1])), actorId: "authority", effects: { overlay } }),
    );
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap resets next round: with the counter back at 0 (mirroring the fired round_start sweep), the on-crit clause fires again", () => {
    const state = arena(mech("A", { weapons: [NEXUS_WEAPON], resources: { [CAP_KEY]: 0 }, pilotEffectIds: [ENTITY_ID] }), mech("B", { save: 0 }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolved(
      resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 3, 1, 1])), actorId: "authority", effects: { overlay } }),
    );
    expect(r.steps.some((s) => s.op === "save")).toBe(true);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("control: without the shipped entry in the overlay, the SAME crit fires no save/status at all", () => {
    const state = arena(mech("A", { weapons: [NEXUS_WEAPON] }), mech("B", { save: 0 }));
    const r = resolved(
      resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 3, 1])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    );
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });
});
