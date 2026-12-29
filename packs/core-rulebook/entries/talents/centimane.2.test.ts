/**
 * Entry test — `t_centimane:2` (Centimane rank 2 "Expose Weakness").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_centimane.ranks[1]): "When you consume Lock
 * On as part of an attack with a Nexus or Drone and perform a critical hit, your target
 * becomes Shredded until the start of your next turn." A `triggered` clause at `on: "attack"`
 * with `match: { family: "attack", crit: true, weaponType: "Nexus" }` (the identical hard gate
 * t_centimane:1 already ships, same weapon-class taxonomy) plus `consumes: "Lock On"` (the
 * wielder's pre-roll consume answer; it was `has_status(target, "Lock On")` until
 * `pc-content-sweep` 2026-09-25, which fired for an attacker who KEPT Lock On), landing `add_status { status: "Shredded",
 * until: { kind: "turn", edge: "start", who: "source" }, target: "target" }` directly (no save — RAW has none here,
 * unlike rank 1). No `consumeResourceOnApply` — unlike rank 1, this rank's RAW carries no
 * "1/round" language.
 *
 * **Honest partial (see the module doc and its `attack_system_type_match` demand):** the "or Drone" half of
 * the weapon/system gate does NOT ship — "Drone" is a SYSTEM-class value
 * (lancer-data synergies[0].system_types), not a member of the closed weapon-class taxonomy
 * `match.weaponType` draws from, and gating on the attacking combatant's own `kind==="drone"`
 * is out per the playbook's own no-classify-by-kind doctrine (and would be RAW-wrong besides —
 * the synergy ties Drone-ness to the system used, not the pilot's own combatant kind). Nexus-
 * only is a strict subset of RAW's actual gate (an honest under-grant, `decisions/0083`'s
 * sanctioned direction), not an over-grant. No player Drone attack in the engine rolls (Turret
 * Drones' Turret Attack is flat damage stacked on an ally's hit; Assault Drone, the one rolled one,
 * is unauthored), so the developer's ruling defers the Drone half until one is authored
 * (`ll1-readiness` Accepted approximations). The control test pins that a Turret Attack on a crit
 * does not Shred.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type StatusAddStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, TO_HIT_ACCEPT_OPTION, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_centimane:2";

/** A Nexus-classed weapon (mirrors t_centimane:1's own fixture). */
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
  opts: { weapons?: WeaponProfile[]; statuses?: Combatant["statuses"]; pilotEffectIds?: string[] } = {},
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
      weapons: opts.weapons ?? [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: opts.statuses ?? [],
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
const LOCK_ON_STATUS: Combatant["statuses"][number] = { name: "Lock On", expiry: { kind: "until_removed" } };

describe("t_centimane:2 — consume Lock On + crit with a Nexus: target becomes Shredded until the start of your next turn", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the Lock-On-gated on-crit Shredded trigger", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", crit: true, weaponType: "Nexus", consumes: "Lock On" },
          effect: [{ op: "add_status", status: "Shredded", until: { kind: "turn", edge: "start", who: "source" }, target: "target" }],
        },
      ],
    });
  });

  test("a CRIT with a Nexus, TARGET carrying Lock On: Shredded lands on the target, expiring at the source's next turn start", () => {
    const state = arena(mech("A", { weapons: [NEXUS_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { statuses: [LOCK_ON_STATUS] }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // to-hit d20=20 -> crit (total well over 20 regardless of the accuracy add). Lock On's
    // targetAccuracy:1 draws ONE extra accuracy d6 (RAW: a net-accuracy stack rolls a d6, not a
    // flat +1) BEFORE the damage roll: [d20, accuracy-d6, then two crit-pool damage draws (3,1),
    // keep higher (3), +1 bonus = 4].
    const r = resolved(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 2, 3, 1])), actorId: "authority", effects: { overlay } }));
    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds).toEqual([{ op: "status_add", target: "B", status: "Shredded", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" }]);
  });

  test("control: a CRIT with a Nexus but the target does NOT carry Lock On — no Shredded (the consume-gate blocks it)", () => {
    const state = arena(mech("A", { weapons: [NEXUS_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B"));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // no Lock On on B -> no accuracy-d6 draw: [d20, then two crit-pool damage draws].
    const r = resolved(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 3, 1])), actorId: "authority", effects: { overlay } }));
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
  });

  test("control: a CRIT with a Nexus whose attacker KEEPS Lock On — no Shredded, and the lock stays", () => {
    const state = arena(mech("A", { weapons: [NEXUS_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { statuses: [LOCK_ON_STATUS] }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // Keeping forgoes Lock On's +1, so no accuracy-d6: [d20, then two crit-pool damage draws].
    const intent = { ...ATTACK, choices: { "consume:Lock On": "keep" } };
    const r = resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([20, 3, 1])), actorId: "authority", effects: { overlay } }));
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "crit" });
    expect(r.steps.some((s) => s.op === "status_add" || s.op === "status_remove")).toBe(false);
  });

  test("control: a HIT that is NOT a crit, target carries Lock On — no Shredded (the crit gate blocks it)", () => {
    const state = arena(mech("A", { weapons: [NEXUS_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { statuses: [LOCK_ON_STATUS] }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // to-hit d20=10, +2 attackBonus, +accuracy-d6 magnitude(2) = 14: >= evasion(8) so a hit,
    // but < 20 so NOT a crit. Non-crit damage draws only ONE die (no crit-pool doubling):
    // [d20, accuracy-d6, one damage draw].
    const r = resolved(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([10, 2, 3])), actorId: "authority", effects: { overlay } }));
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
  });

  test("control: a CRIT with the WRONG weapon class (Rifle, not Nexus), target carries Lock On — no Shredded (the weaponType gate blocks it)", () => {
    const state = arena(mech("A", { weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { statuses: [LOCK_ON_STATUS] }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolved(
      resolve({ state, intent: { ...ATTACK, weapon: "mw_plain_rifle" }, input: diceInputSource(scriptedDiceSource([20, 2, 3, 1])), actorId: "authority", effects: { overlay } }),
    );
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
  });

  test("control: without the shipped entry in the overlay, the SAME qualifying crit lands no Shredded at all", () => {
    const state = arena(mech("A", { weapons: [NEXUS_WEAPON] }), mech("B", { statuses: [LOCK_ON_STATUS] }));
    const r = resolved(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 2, 3, 1])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }));
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta", "status_remove"]);
  });

  test("control: a Turret Drone's Turret Attack on an ally's Lock-On crit is not an attack with a Drone — the turret's 3 lands, no Shredded", () => {
    // D (Centimane 2, Turret Drones, turret T live) backs ally A, whose Nexus crits B and consumes Lock On.
    const turret = "ms_turret_drones";
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [turret]: loadEntry(turret) };
    const placed = (c: Combatant, x: number): Combatant => ({ ...c, pos: squareCell(x, 0) });
    const deployer = mech("D", { pilotEffectIds: [ENTITY_ID] });
    const state = unwrap(
      applyEncounter(
        arena(
          placed(mech("A", { weapons: [NEXUS_WEAPON] }), 4),
          placed({ ...mech("B", { statuses: [LOCK_ON_STATUS] }), kind: "npc", base: { ...mech("B").base, allegiance: "npc" } }, 6),
          placed({ ...deployer, base: { ...deployer.base, equippedSystems: [{ id: turret, instanceId: "system:0", name: "Turret Drones" }] } }, 0),
          { ...placed(mech("T"), 2), kind: "object", objectGroupId: "D:turret_drones" },
        ),
        { type: "activate_unit", actorId: "gm", combatantId: "A" },
      ),
    ).state;
    const r = resolved(resolve({ state, intent: { ...ATTACK, choices: { "D#B#0:D": TO_HIT_ACCEPT_OPTION } }, input: diceInputSource(scriptedDiceSource([20, 2, 3, 1])), actorId: "authority", effects: { overlay } }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "crit" });
    expect(r.steps.filter((x) => x.op === "damage").map((x) => (x as { bonus: number }).bonus)).toContain(3);
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
  });
});
