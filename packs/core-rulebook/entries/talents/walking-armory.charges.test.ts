/**
 * Walking Armory's Ammo Case charges. RAW: the Case is Limited 6; THUMPER, SHOCK and MAG cost 1
 * charge, rank 2's HELLFIRE, JAGER and SABOT cost 2 ("each of which costs two charges rather than
 * one").
 *
 * A real spawn freezes the Case's pool (`freezeLimitedSystemPools`); picking a round spends its
 * cost on the pool's ledger slot (`expend_charges`, settled into an `affordance_use_set`); a round the Case
 * can't pay for is not offered (`limited_charges`).
 */
import { describe, expect, test } from "bun:test";
import type { AffordanceUseSetStep, WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type EffectsConfig } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { spawnEverest } from "../_helpers/spawn-mech";
import { ammoCase, arena, combatant, loadEntry } from "../_helpers/test-helpers";

const RIFLE: WeaponProfile = {
  id: "mw_test_rifle",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  mount: "Main",
  ap: false,
  overkill: false,
  reliable: 0,
};
const RANK2 = ["t_walking_armory:1", "t_walking_armory:2"];
const CASE2 = "ms_walking_armory_2";
const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, "t_walking_armory:1": loadEntry("t_walking_armory:1"), "t_walking_armory:2": loadEntry("t_walking_armory:2") } };

/** A rank-2 pilot with Ammo Case II, `spent` charges already used, firing at B with `choices`. */
function fire(args: { spent: number; choices: Record<string, string>; interactive?: boolean }) {
  const state = arena(
    combatant("A", { weapons: [RIFLE], pilotEffectIds: RANK2, ...ammoCase(CASE2), ...(args.spent > 0 ? { affordanceState: { [CASE2]: { uses: args.spent } } } : {}) }),
    combatant("B", { allegiance: "npc", save: 0 }),
  );
  const intent = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RIFLE.id, accuracy: 0, choices: args.choices } as RequestAttack;
  return resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 3, 15])), actorId: "atk", effects: { ...EFFECTS, interactive: args.interactive ?? false } });
}

const spends = (r: ReturnType<typeof fire>) => (r.kind === "resolved" ? r.steps.filter((s): s is AffordanceUseSetStep => s.op === "affordance_use_set") : []);
const OPT_IN = { "optIn:walking_armory_expend": "true" };

describe("Walking Armory — the Ammo Case's Limited 6 charges", () => {
  test("a real rank-2 spawn freezes Ammo Case II's pool of 6", () => {
    const mech = spawnEverest({ id: "wa", talents: { t_walking_armory: 2 } });
    expect(mech.base.affordances).toContainEqual({ key: CASE2, source: { kind: "effect", entityId: CASE2 }, limited: { max: 6, pool: CASE2 } });
  });

  test("THUMPER spends 1 charge; SABOT spends 2", () => {
    expect(spends(fire({ spent: 0, choices: { ...OPT_IN, "walking_armory:ammo": "thumper" } }))).toEqual([{ op: "affordance_use_set", target: "A", key: CASE2, uses: 1 }]);
    expect(spends(fire({ spent: 2, choices: { ...OPT_IN, "walking_armory:ammo": "sabot" } }))).toEqual([{ op: "affordance_use_set", target: "A", key: CASE2, uses: 4, prev: 2 }]);
  });

  test("declining the opt-in spends nothing", () => {
    expect(spends(fire({ spent: 0, choices: { "optIn:walking_armory_expend": "false", "walking_armory:ammo": "thumper" } }))).toEqual([]);
  });

  test("with 1 charge left, the prompt offers only the 1-charge rounds", () => {
    const r = fire({ spent: 5, choices: OPT_IN, interactive: true });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") return;
    expect(r.options.map((o) => o.id)).toEqual(["thumper", "shock", "mag"]);
  });

  test("with 2 left, all six are offered", () => {
    const r = fire({ spent: 4, choices: OPT_IN, interactive: true });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.options.map((o) => o.id)).toEqual(["thumper", "shock", "mag", "hellfire", "jager", "sabot"]);
  });

  test("an empty Case spends nothing and applies no round", () => {
    const r = fire({ spent: 6, choices: { ...OPT_IN, "walking_armory:ammo": "thumper" } });
    expect(spends(r)).toEqual([]);
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect((r.steps.find((s) => s.op === "damage") as { dtype: string }).dtype).toBe("kinetic");
  });
});
