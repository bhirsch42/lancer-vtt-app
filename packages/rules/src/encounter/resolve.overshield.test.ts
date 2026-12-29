/**
 * Overshield pipeline tests (RAW Core p.105: "Damage is dealt
 * to OVERSHIELD first, then HP … It can't benefit from healing but otherwise benefits normally
 * from anything that would affect HP and damage") — the damage-pipeline stop driven end-to-end
 * through `resolve()`/`resolveBurnTick()`:
 *
 *   - the stop sits AFTER `mitigate` (armor applies before the shield) and BEFORE `hp_delta`
 *     (a fully-absorbed hit leaves HP untouched);
 *   - overflow past the shield reaches HP correctly;
 *   - burn IS absorbed (initial burn hit + the turn-boundary tick), heat is NOT;
 *   - undo restores shield AND HP through the ordinary command inverse;
 *   - the RUNNING shield value threads across emissions within one resolution batch (the AoE
 *     fan-out + protector-split proof — the double-spend bug class `resolveHeatCascade` exists
 *     to prevent).
 *
 * The keep-highest grant helper is unit-tested in `overshield.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  OVERSHIELD_RESOURCE,
  type Combatant,
  type EncounterState,
  type HpDeltaStep,
  type ResourceDeltaStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, resolveBurnTick, diceInputSource, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

/**
 * "Argonaut Shield" lives in `packs/core-rulebook`; this is a byte-identical local literal, kept
 * here so this Overshield test stays hermetic (it exercises the ENGINE mechanism, not content
 * faithfulness — that's the pack's own `statuses/argonaut-shield.test.ts`'s job). Attached
 * directly to a fixture combatant (bypassing the planting action), so only the STATUS entry is
 * needed.
 */
const ARGONAUT_SHIELD_ENTRY: OverlayEntry = {
  id: "Argonaut Shield",
  effects: [
    { kind: "modifier", mod: { resistance: "all" } },
    { kind: "triggered", on: "damage", effect: [{ op: "split_pending_damage" }] },
  ],
};
const OVERLAY_WITH_ARGONAUT = { ...SEED_OVERLAY, [ARGONAUT_SHIELD_ENTRY.id]: ARGONAUT_SHIELD_ENTRY };

const KINETIC_1D6: WeaponProfile = {
  id: "w_kinetic",
  name: "Kinetic 1d6",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

const BURN_1D6: WeaponProfile = {
  id: "w_burn",
  name: "Burn 1d6",
  damage: { count: 1, sides: 6, bonus: 0, type: "burn" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** Heat (Self) 2 — fires cost the WIELDER 2 heat; the wielder's own shield must ignore it. */
const HOT_1D6: WeaponProfile = {
  id: "w_hot",
  name: "Hot 1d6",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  selfHeat: 2,
  range: [{ kind: "range", val: 10 }],
};

/** A 2d6 Blast 1 — the AoE fan-out for the running-value proof. */
const BLAST_2D6: WeaponProfile = {
  id: "w_blast",
  name: "Blast 2d6",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [
    { kind: "range", val: 10 },
    { kind: "blast", val: 1 },
  ],
};

function unit(
  id: string,
  opts: {
    x?: number;
    y?: number;
    base?: Partial<Combatant["base"]>;
    statuses?: Combatant["statuses"];
    resources?: Record<string, number>;
    burn?: number;
    weapons?: WeaponProfile[];
  } = {},
): Combatant {
  const { x, y, base = {}, statuses = [], resources, burn, weapons = [KINETIC_1D6] } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc", ...base },
    current: { hp: 20, heat: 0, ...(resources ? { resources } : {}), ...(burn !== undefined ? { burn } : {}) },
    statuses,
    ...(x !== undefined && y !== undefined ? { pos: squareCell(x, y) } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** An arena with A mid-turn — the reaction window (Brace/split gather) only fires during "acting". */
function combat(...cs: Combatant[]): EncounterState {
  const s = arena(...cs);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  accuracy: 0,
  ...over,
});

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

/** All overshield `resource_delta`s in a resolution, optionally narrowed to one combatant. */
function shieldDeltas(r: Resolved, target?: string): ResourceDeltaStep[] {
  return r.steps.filter(
    (s): s is ResourceDeltaStep =>
      s.op === "resource_delta" && s.key === OVERSHIELD_RESOURCE && (target === undefined || s.target === target),
  );
}

function hpDeltas(r: Resolved, target: string): HpDeltaStep[] {
  return r.steps.filter((s): s is HpDeltaStep => s.op === "hp_delta" && s.target === target);
}

const shielded = (n: number) => unit("B", { resources: { [OVERSHIELD_RESOURCE]: n } });

describe("Overshield — the damage-pipeline stop (decision 12)", () => {
  test("Overshield 5 absorbs a 3-damage hit ENTIRELY — resource_delta -3, NO hp_delta, HP untouched", () => {
    const state = arena(unit("A"), shielded(5));
    // d20=8 hits evasion 8 exactly; 1d6=3 damage.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 3])) }));
    expect(shieldDeltas(r, "B").map((s) => s.delta)).toEqual([-3]);
    expect(hpDeltas(r, "B")).toEqual([]);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(20);
    expect(applied.combatants.B!.current.resources?.[OVERSHIELD_RESOURCE]).toBe(2);
  });

  test("overflow reaches HP correctly: shield 2 vs 6 damage → delta -2, hp_delta -4", () => {
    const state = arena(unit("A"), unit("B", { resources: { [OVERSHIELD_RESOURCE]: 2 } }));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 6])) }));
    expect(shieldDeltas(r, "B").map((s) => s.delta)).toEqual([-2]);
    expect(hpDeltas(r, "B").map((s) => s.delta)).toEqual([-4]);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(16);
    expect(applied.combatants.B!.current.resources?.[OVERSHIELD_RESOURCE]).toBe(0);
  });

  test("the stop sits AFTER mitigate — armor reduces the hit BEFORE the shield absorbs (RAW: benefits normally from armor)", () => {
    // Armor 2 vs 6 rolled: mitigated to 4, shield 5 absorbs all 4 (not the raw 6) — shield left 1.
    const state = arena(unit("A"), unit("B", { base: { armor: 2 }, resources: { [OVERSHIELD_RESOURCE]: 5 } }));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 6])) }));
    expect(shieldDeltas(r, "B").map((s) => s.delta)).toEqual([-4]);
    expect(hpDeltas(r, "B")).toEqual([]);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.resources?.[OVERSHIELD_RESOURCE]).toBe(1);
  });

  test("a miss with no Reliable floor never touches the shield", () => {
    const state = arena(unit("A"), shielded(5));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])) }));
    expect(shieldDeltas(r)).toEqual([]);
  });

  test("Reliable-on-miss damage IS absorbed (the floor is still damage)", () => {
    const reliableWeapon: WeaponProfile = { ...KINETIC_1D6, id: "w_rel", reliable: 2 };
    const state = arena(unit("A", { weapons: [reliableWeapon] }), shielded(5));
    const r = resolved(
      resolve({ state, intent: ATTACK({ weapon: "w_rel" }), input: diceInputSource(scriptedDiceSource([1])) }),
    );
    expect(shieldDeltas(r, "B").map((s) => s.delta)).toEqual([-2]);
    expect(hpDeltas(r, "B")).toEqual([]);
  });

  test("undo restores shield AND HP through the ordinary command inverse", () => {
    const state = arena(unit("A"), unit("B", { resources: { [OVERSHIELD_RESOURCE]: 2 } }));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 6])) }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(16);
    expect(applied.state.combatants.B!.current.resources?.[OVERSHIELD_RESOURCE]).toBe(0);
    const undone = unwrap(applyEncounter(applied.state, applied.inverse)).state;
    expect(undone.combatants.B!.current.hp).toBe(20);
    expect(undone.combatants.B!.current.resources?.[OVERSHIELD_RESOURCE]).toBe(2);
  });
});

describe("Overshield — burn absorbed, heat not (decision 13)", () => {
  test("a burn-type HIT is absorbed by the shield, but the burn MARK still lands in full (marking is not damage)", () => {
    const state = arena(unit("A", { weapons: [BURN_1D6] }), shielded(5));
    const r = resolved(
      resolve({ state, intent: ATTACK({ weapon: "w_burn" }), input: diceInputSource(scriptedDiceSource([8, 3])) }),
    );
    expect(shieldDeltas(r, "B").map((s) => s.delta)).toEqual([-3]);
    expect(hpDeltas(r, "B")).toEqual([]);
    const burnMark = r.steps.find((s) => s.op === "burn_set");
    expect(burnMark).toMatchObject({ target: "B", burn: 3, prev: 0 });
  });

  test("the turn-boundary burn TICK (failed save) is absorbed before HP (checkbox 4.3)", () => {
    // save bonus 0, d20=5 vs DC 10 → fail → the 3 marked burn becomes damage → shield absorbs it all.
    const state = arena(unit("B", { base: { }, resources: { [OVERSHIELD_RESOURCE]: 5 }, burn: 3 }));
    const r = resolveBurnTick({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([5])) });
    expect(r).not.toBeNull();
    expect(shieldDeltas(r!, "B").map((s) => s.delta)).toEqual([-3]);
    expect(hpDeltas(r!, "B")).toEqual([]);
    const applied = unwrap(applyEncounter(state, r!.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(20);
    expect(applied.combatants.B!.current.resources?.[OVERSHIELD_RESOURCE]).toBe(2);
    expect(applied.combatants.B!.current.burn).toBe(3); // the mark persists on a failed save
  });

  test("a burn tick OVERFLOWING the shield reaches HP with the remainder", () => {
    const state = arena(unit("B", { base: { }, resources: { [OVERSHIELD_RESOURCE]: 2 }, burn: 5 }));
    const r = resolveBurnTick({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([5])) });
    expect(shieldDeltas(r!, "B").map((s) => s.delta)).toEqual([-2]);
    expect(hpDeltas(r!, "B").map((s) => s.delta)).toEqual([-3]);
  });

  test("a passed burn save clears the mark and never touches the shield", () => {
    const state = arena(unit("B", { base: { }, resources: { [OVERSHIELD_RESOURCE]: 5 }, burn: 3 }));
    const r = resolveBurnTick({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([15])) });
    expect(shieldDeltas(r!)).toEqual([]);
    expect(r!.steps.some((s) => s.op === "burn_set" && s.burn === 0)).toBe(true);
  });

  test("heat is NOT absorbed: the wielder's own Overshield ignores Heat (Self) — heat_delta lands, shield untouched", () => {
    const state = arena(unit("A", { weapons: [HOT_1D6], resources: { [OVERSHIELD_RESOURCE]: 5 } }), unit("B"));
    const r = resolved(
      resolve({ state, intent: ATTACK({ weapon: "w_hot" }), input: diceInputSource(scriptedDiceSource([8, 3])) }),
    );
    expect(shieldDeltas(r, "A")).toEqual([]); // the shield never sees heat (decision 13)
    const heat = r.steps.find((s) => s.op === "heat_delta" && s.target === "A");
    expect(heat).toMatchObject({ delta: 2 });
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.A!.current.heat).toBe(2);
    expect(applied.combatants.A!.current.resources?.[OVERSHIELD_RESOURCE]).toBe(5);
  });
});

describe("Overshield — the RUNNING shield value within one batch (Gotcha; resolveHeatCascade precedent)", () => {
  test("an AoE catching a combatant as target AND protector drains its shield SEQUENTIALLY — never a pre-resolution re-read", () => {
    // A Blast 1 at B catches B (5,0) and D (6,0). B carries Argonaut Shield bound to D
    // so B's sub-resolution ALSO hands D ceil(pre/2) as the
    // protector's share — D takes damage TWICE in this ONE resolution batch. D's Overshield 5
    // must drain across both emissions off the RUNNING value: total absorbed exactly 5, never
    // 5-per-emission (the double-spend `resolveHeatCascade` exists to prevent for heat).
    //
    // Shared pool 2d6 = [3,4] → 7 pre-mitigation per target (crit-ext draws [1,1] unused);
    // both d20s = 8 hit evasion 8 exactly. B's hit: split → D 4, B keeps 3, B's own Argonaut
    // Resistance → ceil(3/2) = 2 to B's HP. D's own hit: 7, no resistance. D's total incoming
    // 11, shield absorbs 5, HP takes 6 — regardless of which sub-resolution runs first.
    const state = combat(
      unit("A", { x: 0, y: 0, weapons: [BLAST_2D6] }),
      unit("B", { x: 5, y: 0, statuses: [{ name: "Argonaut Shield", expiry: { kind: "until_removed" }, partner: "D" }] }),
      unit("D", { x: 6, y: 0, resources: { [OVERSHIELD_RESOURCE]: 5 } }),
    );
    const r = resolved(
      resolve({
        state,
        intent: ATTACK({ weapon: "w_blast", choices: { "brace:B": "decline", "brace:D": "decline" } }),
        input: diceInputSource(scriptedDiceSource([3, 4, 1, 1, 8, 8])),
        effects: { interactive: false, overlay: OVERLAY_WITH_ARGONAUT },
      }),
    );
    const totalAbsorbed = shieldDeltas(r, "D").reduce((a, s) => a - s.delta, 0);
    expect(totalAbsorbed).toBe(5); // the whole shield, exactly once — no double-spend
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.D!.current.hp).toBe(14); // 20 - (4 + 7 - 5)
    expect(applied.combatants.D!.current.resources?.[OVERSHIELD_RESOURCE]).toBe(0);
    expect(applied.combatants.B!.current.hp).toBe(18); // remainder 3, Argonaut Resistance → 2
  });

  test("undo of the whole batch restores BOTH the threaded shield and every HP touched (one inverse)", () => {
    const state = combat(
      unit("A", { x: 0, y: 0, weapons: [BLAST_2D6] }),
      unit("B", { x: 5, y: 0, statuses: [{ name: "Argonaut Shield", expiry: { kind: "until_removed" }, partner: "D" }] }),
      unit("D", { x: 6, y: 0, resources: { [OVERSHIELD_RESOURCE]: 5 } }),
    );
    const r = resolved(
      resolve({
        state,
        intent: ATTACK({ weapon: "w_blast", choices: { "brace:B": "decline", "brace:D": "decline" } }),
        input: diceInputSource(scriptedDiceSource([3, 4, 1, 1, 8, 8])),
        effects: { interactive: false, overlay: OVERLAY_WITH_ARGONAUT },
      }),
    );
    const applied = unwrap(applyEncounter(state, r.command));
    const undone = unwrap(applyEncounter(applied.state, applied.inverse)).state;
    expect(undone.combatants.D!.current.hp).toBe(20);
    expect(undone.combatants.D!.current.resources?.[OVERSHIELD_RESOURCE]).toBe(5);
    expect(undone.combatants.B!.current.hp).toBe(20);
  });
});
