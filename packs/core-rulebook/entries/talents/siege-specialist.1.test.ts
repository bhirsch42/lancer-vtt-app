/**
 * Entry test — `t_siege_specialist:1` (Siege Specialist rank 1, "Jackhammer").
 *
 * RAW (talents.json t_siege_specialist ranks[0]): "If you have a Cannon, as a quick
 * action, you can fire a jackhammer round from an underslung launcher, automatically
 * dealing 10 AP Kinetic damage to a Size 1 section of any object within Range (e.g.,
 * cover, deployable equipment, buildings, or terrain). Any characters adjacent to
 * your target are knocked back from it by 2 spaces and take 2 Kinetic damage."
 *
 * Mechanized: the primary strike (flat 10 Kinetic against the struck `intent.target`
 * object, `ap: true`; the 2 Kinetic splash pays Armor, BC-019)
 * and the adjacent-character splash (a `for_each` Blast-1-from-`site` disk, each
 * caught character pushed 2 away from the site + takes 2 Kinetic). NOW FULLY
 * mechanized (LL0 DSL Primitives III, P2 pack re-author): the "If you have a Cannon"
 * loadout-eligibility gate is `loadout_has_weapon_type` (`who:"self"`,
 * `value:"Cannon"`) on the action clause's own `condition` — `resolveActivate`
 * evaluates it BEFORE interpreting the effect, refusing (no steps, a warning) when
 * the pilot carries no Cannon-type weapon.
 *
 * `target` (the struck object) and `site` (the SAME cell) are both supplied on the
 * intent, mirroring the Blast-Knockback weapon precedent (`resolve.blast-knockback.
 * test.ts`) — `away_from: "site"` survives the `for_each` interpreter's per-target
 * rebinding of the `target` actor ref, while a bare `target` ref would not.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  type Combatant,
  type EncounterState,
  type ForcedMoveStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolveActivate,
  ResolveError,
  scriptedDiceSource,
  SEED_OVERLAY,
  type EffectsConfig,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const CANNON_WEAPON: WeaponProfile = {
  id: "mw_test_cannon",
  name: "Test Cannon",
  type: "Cannon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function mech(id: string, pos: ReturnType<typeof hexCell> | null, opts: { weapons?: WeaponProfile[] } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 13, attackBonus: 2, weapons: opts.weapons ?? [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

/** An object combatant fixture — armored, to prove the strike bypasses armor (RAW's "AP" qualifier). */
function object(opts: { id: string; pos: ReturnType<typeof hexCell> | null; maxHp: number; armor: number }): Combatant {
  const { id, pos, maxHp, armor } = opts;
  return {
    id,
    kind: "object",
    name: id,
    base: { allegiance: "npc", maxHp, armor, evasion: 5, edef: 0, speed: 0, size: 1},
    current: { hp: maxHp, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("t_siege_specialist:1 — Jackhammer Round (10 Kinetic to the struck object, adjacent characters knocked back 2 + 2 Kinetic)", () => {
  const shipped = loadEntry("t_siege_specialist:1");

  test("the shipped entry schema-validates and is the Cannon-gated target-strike + site-anchored adjacent-splash action", () => {
    expect(shipped).toEqual({
      id: "t_siege_specialist:1",
      effects: [
        {
          kind: "action",
          activation: "quick",
          condition: { op: "loadout_has_weapon_type", who: "self", value: "Cannon" },
          effect: [
            { op: "extra_damage", amount: 10, dtype: "kinetic", target: "target", ap: true },
            {
              op: "for_each",
              in: { shape: "disk", size: 1, origin: "site", select: "character" },
              as: "target",
              effect: [
                { op: "forced_move", dist: 2, target: "target", away_from: "site" },
                { op: "extra_damage", amount: 2, dtype: "kinetic", target: "target" },
              ],
            },
          ],
        },
      ],
    });
  });

  test("strikes the targeted object for 10 (armor-bypassing), knocks back + damages adjacent characters, leaves a far character untouched (firer carries a Cannon)", () => {
    const objPos = hexCell(2, 0, -2);
    const state = arena(
      mech("A", hexCell(0, 0, 0), { weapons: [CANNON_WEAPON] }), // the firer — far from the blast, untouched
      object({ id: "OBJ", pos: objPos, maxHp: 10, armor: 5 }), // the struck Size-1 object: 10 HP, armor 5 — the strike must bypass it
      mech("ADJ1", hexCell(1, 0, -1)), // adjacent to OBJ (distance 1) — caught
      mech("ADJ2", hexCell(3, 0, -3)), // adjacent to OBJ (distance 1) — caught
      mech("FAR", hexCell(6, 0, -6)), // outside Blast 1 — untouched
    );
    const intent: RequestActivate = {
      type: "request_activate",
      actor: "A",
      action: "t_siege_specialist:1",
      target: "OBJ",
      site: objPos,
    };
    const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, "t_siege_specialist:1": shipped } };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

    const hpDeltas = r.steps.filter((s) => s.op === "hp_delta") as { target: string; delta: number }[];
    expect(hpDeltas.find((h) => h.target === "OBJ")?.delta).toBe(-10); // full 10, armor 5 ignored — AP
    expect(hpDeltas.find((h) => h.target === "ADJ1")?.delta).toBe(-2);
    expect(hpDeltas.find((h) => h.target === "ADJ2")?.delta).toBe(-2);
    expect(hpDeltas.some((h) => h.target === "A")).toBe(false);
    expect(hpDeltas.some((h) => h.target === "FAR")).toBe(false);

    const forcedMoves = r.steps.filter((s): s is ForcedMoveStep => s.op === "forced_move");
    const fm1 = forcedMoves.find((s) => s.target === "ADJ1");
    const fm2 = forcedMoves.find((s) => s.target === "ADJ2");
    expect(fm1).toMatchObject({ op: "forced_move", from: hexCell(1, 0, -1), distance: 2 });
    expect(fm2).toMatchObject({ op: "forced_move", from: hexCell(3, 0, -3), distance: 2 });
    // Radially AWAY from the site (2,0,-2), not from the firer at (0,0,0) — opposite directions.
    expect(fm1?.to).not.toBeNull();
    expect(fm2?.to).not.toBeNull();
    expect(fm1?.to).not.toEqual(fm2?.to);
    expect(forcedMoves.some((s) => s.target === "FAR")).toBe(false);
    expect(forcedMoves.some((s) => s.target === "A")).toBe(false);
  });

  test("control: a firer with NO Cannon in its loadout — the condition gate refuses, no steps emitted (the RAW eligibility check holds)", () => {
    const objPos = hexCell(2, 0, -2);
    const state = arena(
      mech("A", hexCell(0, 0, 0)), // no weapons at all — no Cannon
      object({ id: "OBJ", pos: objPos, maxHp: 10, armor: 5 }),
      mech("ADJ1", hexCell(1, 0, -1)),
    );
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "t_siege_specialist:1", target: "OBJ", site: objPos };
    const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, "t_siege_specialist:1": shipped } };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.filter((s) => s.op === "hp_delta" || s.op === "forced_move")).toEqual([]);
    expect(r.warnings.some((w) => w.includes("condition unmet"))).toBe(true);
  });

  test("control: a firer with a non-Cannon weapon (a Rifle) is STILL refused — the gate checks weapon TYPE, not merely 'has any weapon'", () => {
    const objPos = hexCell(2, 0, -2);
    const rifle: WeaponProfile = { ...CANNON_WEAPON, id: "mw_test_rifle", type: "Rifle" };
    const state = arena(mech("A", hexCell(0, 0, 0), { weapons: [rifle] }), object({ id: "OBJ", pos: objPos, maxHp: 10, armor: 5 }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "t_siege_specialist:1", target: "OBJ", site: objPos };
    const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, "t_siege_specialist:1": shipped } };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.filter((s) => s.op === "hp_delta")).toEqual([]);
  });

  test("control: the SAME arena/intent with NO t_siege_specialist:1 overlay entry throws (not free-floating engine behavior)", () => {
    const objPos = hexCell(2, 0, -2);
    const state = arena(mech("A", hexCell(0, 0, 0)), object({ id: "OBJ", pos: objPos, maxHp: 10, armor: 5 }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "t_siege_specialist:1", target: "OBJ", site: objPos };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(ResolveError);
  });
});
