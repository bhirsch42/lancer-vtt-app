/**
 * Smart tests (RAW Core p.105): "all attacks
 * with this weapon — including melee and ranged attacks — use the target's E-DEFENSE instead
 * of EVASION. Targets with no E-DEFENSE count as having 8 E-DEFENSE."
 *
 * Smart is a two-line branch extension of the existing tech-attack defense selection
 * (`resolve/toHit.ts`'s `drawToHit`, which holds `isSmart`/`vs`/`defense`) — NOT a tech attack. It must NOT inherit
 * tech-immunity, INVADE routing, or the tech cover exemption: only the defense stat the
 * to-hit roll checks flips. Cover, damage, and crit math all stay on the ordinary weapon-
 * attack path (`resolve.cover.test.ts` proves the tech exemption separately; this file proves
 * Smart does NOT ride it).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
  customTerrainCell,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";

const GM = "gm";

/** A Smart ranged rifle — single-target, Range 10. */
const SMART_RIFLE: WeaponProfile = {
  id: "w_smart_rifle",
  name: "Smart Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  smart: true,
  range: [{ kind: "range", val: 10 }],
};

/** A Smart melee whip — Threat 3, no ranged range entry (the Nanobot Whip's real shape). */
const SMART_WHIP: WeaponProfile = {
  id: "w_smart_whip",
  name: "Smart Whip",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  smart: true,
  range: [{ kind: "threat", val: 3 }],
};

/** A plain rifle carrying NO Smart tag — the common case, must resolve vs Evasion as before. */
const PLAIN_RIFLE: WeaponProfile = {
  id: "w_plain_rifle",
  name: "Plain Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** {@link placed}'s optional 3rd arg (weapons + a configurable evasion/edef), bundled to stay under max-params-3. */
type PlacedOptions = { weapons?: WeaponProfile[]; evasion?: number; edef?: number };

/** A placed Size-1 mech: attackBonus 0 (the d20 face IS the to-hit total), configurable evasion/edef. */
function placed(id: string, pos: Cell, opts: PlacedOptions = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: opts.evasion ?? 8,
      edef: opts.edef ?? 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons: opts.weapons ?? [],
      allegiance: "pc",
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A square arena with the given combatants + optional terrain (`{cell, cover}` pairs). */
function arena(cs: Combatant[], terrain: Array<{ cell: Cell; cover: "soft" | "hard" }> = []): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  for (const t of terrain) {
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: t.cell, terrain: customTerrainCell({ cover: t.cover }) })).state;
  }
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHit(r: Resolved, target = "B"): ToHitStep {
  const s = r.steps.find((x): x is ToHitStep => x.op === "to_hit" && x.target === target);
  if (!s) throw new Error(`no to_hit step against ${target}`);
  return s;
}

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon,
  accuracy: 0,
  ...over,
});

describe("Smart — ranged, resolves vs E-Defense not Evasion", () => {
  test("a Smart ranged weapon rolls vs the target's edef; the SAME total misses vs evasion but hits vs the (higher) edef", () => {
    // evasion 6, edef 12 — a wide split so the branch choice is the smoking gun.
    const s = arena([placed("A", squareCell(0, 0), { weapons: [SMART_RIFLE] }), placed("B", squareCell(2, 0), { evasion: 6, edef: 12 })]);
    const r = resolved(resolve({ state: s, intent: ATTACK("w_smart_rifle"), input: diceInputSource(scriptedDiceSource([10, 4])) }));
    const t = toHit(r);
    expect(t.vs).toBe("edef");
    expect(t.defense).toBe(12); // NOT evasion's 6
    expect(t.total).toBe(10);
    expect(t.result).toBe("miss"); // 10 < edef 12 (would have been a HIT vs evasion 6)
  });

  test("a non-Smart weapon at the identical stats resolves vs Evasion (the branch genuinely flipped, not a fixture accident)", () => {
    const s = arena([placed("A", squareCell(0, 0), { weapons: [PLAIN_RIFLE] }), placed("B", squareCell(2, 0), { evasion: 6, edef: 12 })]);
    const r = resolved(resolve({ state: s, intent: ATTACK("w_plain_rifle"), input: diceInputSource(scriptedDiceSource([10, 4])) }));
    const t = toHit(r);
    expect(t.vs).toBe("evasion");
    expect(t.defense).toBe(6);
    expect(t.result).toBe("hit"); // 10 >= evasion 6
  });
});

describe("Smart — melee also resolves vs E-Defense (RAW: 'including melee and ranged attacks')", () => {
  test("a Smart melee (Threat-only) weapon rolls vs edef, not evasion", () => {
    const s = arena([placed("A", squareCell(0, 0), { weapons: [SMART_WHIP] }), placed("B", squareCell(1, 0), { evasion: 5, edef: 15 })]);
    const r = resolved(resolve({ state: s, intent: ATTACK("w_smart_whip"), input: diceInputSource(scriptedDiceSource([14, 3, 4])) }));
    const t = toHit(r);
    expect(t.vs).toBe("edef");
    expect(t.defense).toBe(15);
    expect(t.result).toBe("miss"); // 14 < edef 15 (would have been a crit-range hit vs evasion 5)
  });
});

describe("Smart — 'no E-Defense counts as 8' (decision 11), Smart branch only", () => {
  test("a target whose frozen edef is 0 counts as edef 8 for a Smart attack", () => {
    const s = arena([placed("A", squareCell(0, 0), { weapons: [SMART_RIFLE] }), placed("B", squareCell(2, 0), { evasion: 3, edef: 0 })]);
    const r = resolved(resolve({ state: s, intent: ATTACK("w_smart_rifle"), input: diceInputSource(scriptedDiceSource([10, 4])) }));
    const t = toHit(r);
    expect(t.vs).toBe("edef");
    expect(t.defense).toBe(8); // NOT 0 — the "absent E-Defense" fallback
    expect(t.result).toBe("hit"); // 10 >= the fallback 8
  });

  test("a tech attack vs an edef-0 target reads the raw 0 — the Smart fallback does NOT leak onto the tech path", () => {
    // Same weapon carries BOTH smart:true and the attack is also intent.tech:true — the tech
    // path is completely untouched: tech wins the vs-edef selection through its OWN
    // branch, and its defense read is the raw frozen edef, never the Smart-only 8-fallback.
    const s = arena([placed("A", squareCell(0, 0), { weapons: [SMART_RIFLE] }), placed("B", squareCell(2, 0), { evasion: 3, edef: 0 })]);
    const r = resolved(resolve({ state: s, intent: ATTACK("w_smart_rifle", { tech: true }), input: diceInputSource(scriptedDiceSource([1])) }));
    const t = toHit(r);
    expect(t.vs).toBe("edef");
    expect(t.defense).toBe(0); // the raw value, not 8 — the Smart fallback never generalizes to tech
    expect(t.result).toBe("hit"); // 1 >= 0
  });
});

describe("Smart — cover still applies to a ranged Smart attack (NOT the tech cover exemption)", () => {
  test("a hard-cover cell folds -2 Difficulty into a Smart ranged attack, exactly like an ordinary weapon attack", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), { weapons: [SMART_RIFLE] }), placed("B", squareCell(2, 0), { evasion: 8, edef: 8 })],
      [{ cell: squareCell(1, 0), cover: "hard" }],
    );
    const r = resolved(resolve({ state: s, intent: ATTACK("w_smart_rifle"), input: diceInputSource(scriptedDiceSource([15, 3, 6, 4])) }));
    const t = toHit(r);
    expect(t.vs).toBe("edef"); // still Smart's defense selection
    expect(t.cover).toBe("hard"); // cover DID apply — unlike a real tech attack (resolve.cover.test.ts)
    expect(t.statusAccuracy?.cover).toBe(-2);
    expect(t.accuracy).toBe(-6);
    expect(t.total).toBe(9);
  });
});

describe("Smart — damage/on-hit unchanged (skipWeaponDamage stays keyed on intent.tech only)", () => {
  test("a Smart weapon's hit still emits a damage step (NOT skipped like a tech attack)", () => {
    const s = arena([placed("A", squareCell(0, 0), { weapons: [SMART_RIFLE] }), placed("B", squareCell(2, 0), { evasion: 8, edef: 8 })]);
    const r = resolved(resolve({ state: s, intent: ATTACK("w_smart_rifle"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const t = toHit(r);
    expect(t.result).toBe("hit");
    const dmg = r.steps.find((s) => s.op === "damage");
    expect(dmg).toMatchObject({ op: "damage", dtype: "kinetic", final: 4 });
  });

  test("a real tech attack (for contrast) skips weapon damage entirely — Smart must never behave this way", () => {
    const s = arena([placed("A", squareCell(0, 0), { weapons: [SMART_RIFLE] }), placed("B", squareCell(2, 0), { evasion: 8, edef: 8 })]);
    const r = resolved(resolve({ state: s, intent: ATTACK("w_smart_rifle", { tech: true }), input: diceInputSource(scriptedDiceSource([12])) }));
    expect(r.steps.some((x) => x.op === "damage")).toBe(false);
  });
});
