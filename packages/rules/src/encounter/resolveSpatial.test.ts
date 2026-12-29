/**
 * **Live-map geometry end-to-end through `resolve`**, with a Thresher Maul-shaped fixture
 * (`mw_thresher_maul` — an on-hit rider gated on `adjacent_to(target, self)`):
 *
 *   1. **No map positions** — an unplaced combatant reads `adjacent_to` `false`; the Prone
 *      rider stays DARK.
 *   2. **Placed adjacent** — the predicate reads the live map, `true`; the rider FIRES.
 *   3. **Placed apart** — the map answers `false`; the rider stays dark.
 *
 * (The recorded-boolean `spatial` op and its pre-answer seam were deleted; a fact the map
 * can't model is a `gm_ruling` now, so the old "recorded input answers it with no map" case
 * has no counterpart here.)
 *
 * Plus the Knockback `forced_move` path: a knockback-tagged weapon emits a real `forced_move`
 * step whose destination the answerer computed from the live positions.
 */

import { describe, expect, test } from "bun:test";
import {
  hexCell,
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

/**
 * `mw_thresher_maul` lives in `packs/core-rulebook`; this byte-identical local literal is kept
 * here so this geometry test stays hermetic (it exercises the ENGINE mechanism, not
 * content faithfulness — that's the pack's own entry test's job).
 */
const THRESHER_MAUL_ENTRY: OverlayEntry = {
  id: "mw_thresher_maul",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      effect: [
        {
          op: "if",
          cond: { op: "adjacent_to", who: "target", relativeTo: "self" },
          then: [
            {
              op: "force_save",
              stat: "hull",
              actor: "target",
              on_fail: [{ op: "add_status", status: "Prone", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
            },
          ],
        },
      ],
    },
  ],
};
const OVERLAY_WITH_THRESHER = { ...SEED_OVERLAY, [THRESHER_MAUL_ENTRY.id]: THRESHER_MAUL_ENTRY };
const EFFECTS: EffectsConfig = { overlay: OVERLAY_WITH_THRESHER }; // opt into the effects engine with the seed overlay + local Thresher Maul fixture.

/** The Thresher Maul as a frozen melee weapon profile. */
const THRESHER_WEAPON: WeaponProfile = {
  id: "mw_thresher_maul",
  name: "Thresher Maul",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/**
 * A plain weapon carrying ONLY a Knockback 2 tag (the forced_move path in isolation — a
 * weapon id with no on-hit save of its own, so the tag-borne `forced_move` is the only
 * triggered effect, keeping the scripted dice deterministic).
 */
const KNOCKBACK_WEAPON: WeaponProfile = {
  id: "mw_plain_knockback",
  name: "Knockback Cannon",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  tags: [{ id: "tg_knockback", val: 2 }],
};

type MechArgs = {
  id: string;
  pos: Combatant["pos"];
  over?: Partial<Combatant["base"]>;
  weapons?: WeaponProfile[];
};
function mech(args: MechArgs): Combatant {
  const { id, pos, over = {}, weapons = [] } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 13, attackBonus: 2, weapons, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
    ...over,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon,
  accuracy: 0,
  ...over,
});

// to-hit d20=10 → 12 hit; damage d6=3; (then the save d20=1 → 1+0 = 1 < 13 → FAIL if the rider fires).
const DICE_HIT_FAIL = () => diceInputSource(scriptedDiceSource([10, 3, 1]));
// No save is rolled when the rider stays dark — only to-hit + damage draws.
const DICE_HIT_NOSAVE = () => diceInputSource(scriptedDiceSource([10, 3]));

describe("adjacent_to off the live map — Thresher Maul's adjacency-gated rider", () => {
  test("1. NO map positions → adjacent_to reads false, rider DARK", () => {
    const s = arena(mech({ id: "A", pos: null, over: {}, weapons: [THRESHER_WEAPON] }), mech({ id: "B", pos: null }));
    const r = resolved(resolve({ state: s, intent: ATTACK("mw_thresher_maul"), input: DICE_HIT_NOSAVE(), actorId: "atk", effects: EFFECTS }));
    const ops = r.steps.map((x) => x.op);
    expect(ops).toEqual(["to_hit", "damage", "hp_delta"]); // no save, no status — the gated rider didn't fire
  });

  test("2. placed adjacent → the live map answers true, rider FIRES", () => {
    // A at origin, B one cell east → adjacent.
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0), over: {}, weapons: [THRESHER_WEAPON] }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(resolve({ state: s, intent: ATTACK("mw_thresher_maul"), input: DICE_HIT_FAIL(), actorId: "atk", effects: EFFECTS }));
    const ops = r.steps.map((x) => x.op);
    expect(ops).toEqual(["to_hit", "damage", "hp_delta", "save", "status_add"]);
    expect(r.steps.find((x) => x.op === "status_add")).toMatchObject({ status: "Prone" });
  });

  test("3. placed three cells apart → the live map answers false, rider DARK", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0), over: {}, weapons: [THRESHER_WEAPON] }), mech({ id: "B", pos: hexCell(3, 0, -3) }));
    const r = resolved(resolve({ state: s, intent: ATTACK("mw_thresher_maul"), input: DICE_HIT_NOSAVE(), actorId: "atk", effects: EFFECTS }));
    const ops = r.steps.map((x) => x.op);
    expect(ops).toEqual(["to_hit", "damage", "hp_delta"]); // rider stays dark
  });
});

describe("Knockback → forced_move (destination computed off the live map)", () => {
  test("a knockback-tagged hit emits a forced_move step whose destination the map computed", () => {
    // B one cell east of A; Knockback 2 pushes B to q=3 (two more cells east along the line).
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0), over: {}, weapons: [KNOCKBACK_WEAPON] }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(resolve({ state: s, intent: ATTACK("mw_plain_knockback"), input: DICE_HIT_NOSAVE(), actorId: "atk", effects: EFFECTS }));
    const fm = r.steps.find((x) => x.op === "forced_move");
    expect(fm).toMatchObject({
      op: "forced_move",
      target: "B",
      from: hexCell(1, 0, -1),
      to: hexCell(3, 0, -3),
      distance: 2,
    });
  });

  test("no map positions → forced_move records to:null (honest no-op) + a deferral warning", () => {
    const s = arena(mech({ id: "A", pos: null, over: {}, weapons: [KNOCKBACK_WEAPON] }), mech({ id: "B", pos: null }));
    const r = resolved(resolve({ state: s, intent: ATTACK("mw_plain_knockback"), input: DICE_HIT_NOSAVE(), actorId: "atk", effects: EFFECTS }));
    const fm = r.steps.find((x) => x.op === "forced_move");
    expect(fm).toMatchObject({ op: "forced_move", target: "B", to: null, distance: 2 });
    expect(r.warnings.some((w) => w.includes("forced_move") && w.includes("no map answer"))).toBe(true);
  });
});
