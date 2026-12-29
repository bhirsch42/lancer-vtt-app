/**
 * The resolver rider loop: the hit-damage stage (`resolve/damageApply.ts`'s `applyHitDamage`,
 * which `resolveSingleTarget` calls on a hit) resolves
 * `[weapon.damage, ...(weapon.riders ?? [])]` as sequential per-instance damage, each with its own
 * dtype routing (`routeFinalDamage`), its own resistance/immunity mitigation and its share of the
 * packet's one Armor (BC-071), its own `DamageStep`, in deterministic source order. This file
 * proves the whole rider loop end-to-end through `resolve()` (not a direct unit call) — Armor
 * once per packet, crit doubling
 * rider dice, the Reliable-miss floor staying primary-only, the reaction window moved to AFTER
 * every instance's dice (and its summed/breakdown incoming-damage preview + per-instance
 * halving), per-instance immunity, the AoE shared-pool extension to riders (Napalm Bomb Blast 1),
 * and — the riskiest single property in the phase — that a rider attack's dice REPLAY
 * byte-identically across a `needs_decision` pause/answer round-trip rather than re-drawing.
 *
 * Real fixture shapes (tier-1 values, `weaponProfile.test.ts`'s v3-pack proofs):
 *   - Aegis Light Laser: Energy 3 primary (armored) + Burn 2 rider (armor-ignored, marks burn).
 *   - Pyro Napalm Bomb: Burn 3 primary + Heat 2 rider, Blast 1 — the area-path fixture.
 * Both are `{count:0,sides:0,bonus:N}` flat NPC damage (every shipping rider is flat — the data
 * survey found zero diced riders), so the diced-rider fixtures (crit-doubling, replay) are
 * synthetic, proving the seam for when one ships.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Cell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { GridMode, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource, recordingDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { LoadedOverlay, OverlayEntry } from "./effects";

// ── fixtures ──────────────────────────────────────────────────────────────────────

/** Aegis Light Laser, tier 1 (`weaponProfile.test.ts`'s real v3-pack proof): Energy 3 + Burn 2. */
const AEGIS_LIGHT_LASER: WeaponProfile = {
  id: "npcf_light_laser_aegis",
  name: "Aegis Light Laser",
  damage: { count: 0, sides: 0, bonus: 3, type: "energy" },
  riders: [{ count: 0, sides: 0, bonus: 2, type: "burn" }],
  ap: false,
  overkill: false,
  reliable: 0,
};

/** Pyro Napalm Bomb, tier 1 (`weaponProfile.test.ts`): Burn 3 primary + Heat 2 rider, Blast 1. */
const NAPALM_BOMB: WeaponProfile = {
  id: "npcf_napalm_bomb_pyro",
  name: "Pyro Napalm Bomb",
  damage: { count: 0, sides: 0, bonus: 3, type: "burn" },
  riders: [{ count: 0, sides: 0, bonus: 2, type: "heat" }],
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }, { kind: "blast", val: 1 }],
};

/** A synthetic two-ARMORABLE-entry weapon — pins "armor applies once per packet" (no shipping weapon exercises it). */
const TWO_ARMORABLE: WeaponProfile = {
  id: "w_two_armorable",
  name: "Twin Cannon",
  damage: { count: 0, sides: 0, bonus: 6, type: "kinetic" },
  riders: [{ count: 0, sides: 0, bonus: 6, type: "energy" }],
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A synthetic DICED primary + DICED rider — the crit-doubling / dice-replay fixture. */
const DICED_RIDER: WeaponProfile = {
  id: "w_diced_rider",
  name: "Twin Blaster",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  riders: [{ count: 1, sides: 6, bonus: 0, type: "energy" }],
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A Kinetic Reliable-3 primary + a Burn rider — the "riders are hit-only" fixture. */
const RELIABLE_WITH_RIDER: WeaponProfile = {
  id: "w_reliable_rider",
  name: "Reliable Twin",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  riders: [{ count: 0, sides: 0, bonus: 5, type: "burn" }],
  ap: false,
  overkill: false,
  reliable: 3,
};

function unit(
  id: string,
  opts: { kind?: Combatant["kind"]; base?: Partial<Combatant["base"]>; weapons?: WeaponProfile[]; pos?: Cell } = {},
): Combatant {
  const { kind = "mech", base = {}, weapons = [AEGIS_LIGHT_LASER], pos } = opts;
  return {
    id,
    kind,
    name: id,
    ...(pos ? { pos } : {}),
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons,
      // No call site in this file overrides `kind`, so the
      // generic mech/pilot-vs-else mapping is exact (and any future override still needs
      // its own `base.allegiance` via `...base`, mirroring how it already re-derives `kind`).
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
      ...base,
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(grid: GridMode, ...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", grid);
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** An arena with the attacker mid-turn — reactions (Brace) only fire during sequenced combat. */
function combat(attacker: Combatant, target: Combatant): EncounterState {
  const s = arena("2d-square", attacker, target);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: attacker.id })).state;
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

function damageSteps(r: Resolved): DamageStep[] {
  return r.steps.filter((s): s is DamageStep => s.op === "damage");
}

// ── 1. Aegis Light Laser: Energy (armored) THEN Burn (armor-ignored, marks burn) ──────

describe("sequential per-instance resolution — Aegis Light Laser (real fixture)", () => {
  test("a hit applies Energy (armored) THEN Burn (armor-ignored, marks burn) — two damage steps in order", () => {
    const state = arena("2d-square", unit("A"), unit("B", { base: { armor: 1 } }));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8])) }));

    const dmg = damageSteps(r);
    expect(dmg).toHaveLength(2);
    expect(dmg[0]).toMatchObject({ dtype: "energy", preMitigation: 3, ap: false, armor: 1, final: 2 });
    expect(dmg[1]).toMatchObject({ dtype: "burn", preMitigation: 2, armor: 0, final: 2 }); // armor ignored

    // Order in the FULL step list: to_hit, energy damage, its hp_delta, burn damage, its hp_delta + burn_set.
    const ops = r.steps.map((s) => s.op);
    expect(ops).toEqual(["to_hit", "damage", "hp_delta", "damage", "hp_delta", "burn_set"]);
    expect(r.steps.find((s) => s.op === "burn_set")).toMatchObject({ target: "B", burn: 2, prev: 0 });

    const after = unwrap(applyEncounter(state, r.command)).state;
    expect(after.combatants.B!.current.hp).toBe(16); // 20 - 2 (energy) - 2 (burn)
  });
});

// ── 2. Napalm Bomb Blast 1: two targets each take Burn (HP+mark) AND Heat (heat track) ─

describe("AoE shared-pool extension to riders — Pyro Napalm Bomb Blast 1 (real fixture)", () => {
  test("each caught target takes Burn to HP+mark AND Heat to its own heat track, from the once-rolled shared pools", () => {
    const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });
    const state = arena(
      "2d-square",
      unit("A", { weapons: [NAPALM_BOMB], pos: sq(0, 0) }),
      unit("V1", { pos: sq(5, 5) }), // the aimed cell
      unit("V2", { pos: sq(6, 5) }), // Chebyshev 1 from the aim — inside Blast 1
    );
    const blastAttack: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "cell", cell: sq(5, 5) },
      weapon: "npcf_napalm_bomb_pyro",
      accuracy: 0,
    };
    // No damage dice at all (both instances are flat count:0) — just the two to-hits.
    const r = resolved(resolve({ state, intent: blastAttack, input: diceInputSource(scriptedDiceSource([12, 13])) }));

    const toHitTargets = r.steps.filter((s): s is ToHitStep => s.op === "to_hit").map((s) => s.target);
    expect(new Set(toHitTargets)).toEqual(new Set(["V1", "V2"]));

    // Per-target damage: the FULL printed burn 3 + heat 2. Area mode halves nothing — these flat
    // addends are the weapon's listed damage, not RAW's BONUS DAMAGE
    // (which RAW additionally bars from ever being burn or heat, Core p.67).
    const burnSteps = damageSteps(r).filter((s) => s.dtype === "burn");
    const heatSteps = damageSteps(r).filter((s) => s.dtype === "heat");
    expect(burnSteps).toHaveLength(2);
    expect(heatSteps).toHaveLength(2);
    for (const b of burnSteps) expect(b).toMatchObject({ final: 3, armor: 0 });
    for (const h of heatSteps) expect(h).toMatchObject({ final: 2, armor: 0 });

    expect(r.steps.filter((s) => s.op === "burn_set")).toHaveLength(2);
    expect(r.steps.filter((s) => s.op === "heat_delta")).toHaveLength(2);

    const after = unwrap(applyEncounter(state, r.command)).state;
    expect(after.combatants.V1!.current.hp).toBe(17); // 20 - 3 (burn)
    expect(after.combatants.V1!.current.heat).toBe(2);
    expect(after.combatants.V2!.current.hp).toBe(17);
    expect(after.combatants.V2!.current.heat).toBe(2);
  });
});

// ── 3. Armor applies ONCE per packet (R2, BC-071; the synthetic two-armorable-entry pin) ─────

describe("armor applies once across a weapon's own instances (Core p.67 — synthetic pin)", () => {
  test("a target's armor is subtracted from the packet's armorable instances in order, once", () => {
    const state = arena("2d-square", unit("A", { weapons: [TWO_ARMORABLE] }), unit("B", { base: { armor: 2 } }));
    const r = resolved(resolve({ state, intent: ATTACK({ weapon: "w_two_armorable" }), input: diceInputSource(scriptedDiceSource([8])) }));
    const dmg = damageSteps(r);
    expect(dmg).toHaveLength(2);
    // RAW Core p.67: "ARMOR reduces all incoming damage from a single source", subtracted "from the
    // total". The first instance pays the whole rating (6-2=4); the second pays none (6). Before
    // BC-071 each paid 2 (4 and 4).
    expect(dmg[0]).toMatchObject({ dtype: "kinetic", preMitigation: 6, armor: 2, final: 4 });
    expect(dmg[1]).toMatchObject({ dtype: "energy", preMitigation: 6, armor: 0, final: 6 });
  });
});

// ── 4. Crit doubles rider dice too ────────────────────────────────────────────────────

describe("crit doubles rider dice too (decision 5 — the SAME keepHighest machinery)", () => {
  test("a crit rolls DOUBLE dice for EVERY instance, keeping the higher half of each", () => {
    const state = arena("2d-square", unit("A", { weapons: [DICED_RIDER] }), unit("B"));
    // d20=20 → crit (evasion 8, attackBonus 0). Primary crit pair [6,2] keeps 6; rider crit pair
    // [1,5] keeps 5 — proving the rider ALSO drew its own double-and-keep-highest pool.
    const r = resolved(resolve({ state, intent: ATTACK({ weapon: "w_diced_rider" }), input: diceInputSource(scriptedDiceSource([20, 6, 2, 1, 5])) }));
    const dmg = damageSteps(r);
    expect(dmg).toHaveLength(2);
    expect(dmg[0]).toMatchObject({ dtype: "kinetic", crit: true, dice: [6], final: 6 });
    expect(dmg[1]).toMatchObject({ dtype: "energy", crit: true, dice: [5], final: 5 });
  });
});

// ── 5. Riders are hit-only — the Reliable-miss floor stays PRIMARY only ──────────────

describe("riders are hit-only (decision 4) — a Reliable miss deals ONLY the primary's floor", () => {
  test("a miss on a Reliable+rider weapon emits exactly ONE damage step (the primary's floor), no rider step at all", () => {
    const state = arena("2d-square", unit("A", { weapons: [RELIABLE_WITH_RIDER] }), unit("B", { base: { evasion: 20 } }));
    // d20=1 → total 1, well under evasion 20 → a guaranteed miss.
    const r = resolved(resolve({ state, intent: ATTACK({ weapon: "w_reliable_rider" }), input: diceInputSource(scriptedDiceSource([1])) }));
    const dmg = damageSteps(r);
    expect(dmg).toHaveLength(1);
    expect(dmg[0]).toMatchObject({ dtype: "kinetic", dice: [], bonus: 3, final: 3 }); // the Reliable-3 floor
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    // No burn step, no burn_set — the rider never fired on a miss.
    expect(r.steps.some((s) => s.op === "burn_set")).toBe(false);
  });
});

// ── 6. Brace: summed both-ways preview + per-instance halving ────────────────────────

describe("the reaction window (decision 7): summed incomingDamage preview + per-instance Brace halving", () => {
  test("interactive + unanswered ⇒ needs_decision with a SUMMED preview and a per-instance breakdown", () => {
    const state = combat(unit("A"), unit("B", { base: { armor: 1 } }));
    const r = resolve({
      state,
      intent: ATTACK(),
      input: diceInputSource(scriptedDiceSource([8])),
      effects: { interactive: true },
    });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.who).toBe("B");
    expect(r.promptId).toBe("brace:B");
    // Energy (armored): rolled 3, declined 3-1=2, reacted ceil(2/2)=1.
    // Burn (armor-ignored): rolled 2, declined 2, reacted ceil(2/2)=1.
    expect(r.incomingDamage).toMatchObject({
      type: "energy",
      rolled: 5, // 3 + 2
      ifDeclined: 4, // 2 + 2
      ifReacted: 2, // 1 + 1
      breakdown: [
        { type: "energy", rolled: 3, ifDeclined: 2, ifReacted: 1 },
        { type: "burn", rolled: 2, ifDeclined: 2, ifReacted: 1 },
      ],
    });
  });

  test("a recorded 'brace' answer halves EACH resistable instance independently (via Resistance, after its own armor)", () => {
    const state = combat(unit("A"), unit("B", { base: { armor: 1 } }));
    const r = resolved(
      resolve({
        state,
        intent: ATTACK({ choices: { "brace:B": "brace" } }),
        input: diceInputSource(scriptedDiceSource([8])),
      }),
    );
    const dmg = damageSteps(r);
    expect(dmg).toHaveLength(2);
    // Energy: 3 - armor 1 = 2, then Resistance halves (round up) → 1.
    expect(dmg[0]).toMatchObject({ dtype: "energy", resisted: true, final: 1 });
    // Burn: armor ignored, 2, then Resistance halves → 1.
    expect(dmg[1]).toMatchObject({ dtype: "burn", resisted: true, final: 1 });
    // ONE reaction window for the whole attack — one Braced status, one reaction spent.
    expect(r.steps.filter((s) => s.op === "status_add" && s.status === "Braced")).toHaveLength(1);
    expect(r.reactionSpentBy).toEqual([{ combatantId: "B", name: "brace" }]);
  });
});

// ── 7. Immune-to-one-type target no-ops ONLY that instance ───────────────────────────

describe("per-instance Immunity (decision 3/6) — immune to ONE type no-ops only that instance", () => {
  const BURN_IMMUNE_OVERLAY: LoadedOverlay = {
    "Burn-Immune": { id: "Burn-Immune", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "damage", types: ["burn"] }] } }] },
  };

  test("a target immune to Burn still takes the Energy primary in full — only the Burn rider no-ops", () => {
    const target = unit("B", { base: { armor: 0 } });
    target.statuses = [{ name: "Burn-Immune", expiry: { kind: "until_removed" } }];
    const state = arena("2d-square", unit("A"), target);
    const r = resolved(
      resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8])), effects: { overlay: BURN_IMMUNE_OVERLAY } }),
    );
    const dmg = damageSteps(r);
    expect(dmg).toHaveLength(2);
    expect(dmg[0]).toMatchObject({ dtype: "energy", final: 3 });
    expect(dmg[0]!.immune).toBeUndefined();
    expect(dmg[1]).toMatchObject({ dtype: "burn", immune: true });
    // hp_delta ONLY from the Energy primary (-3); nothing from the immune Burn rider; no burn_set.
    const hpDeltas = r.steps.filter((s) => s.op === "hp_delta");
    expect(hpDeltas).toHaveLength(1);
    expect(hpDeltas[0]).toMatchObject({ target: "B", delta: -3 });
    expect(r.steps.some((s) => s.op === "burn_set")).toBe(false);
    expect(r.warnings.some((w) => w.includes("IMMUNE"))).toBe(true);
  });
});

// ── 8. Replay byte-identity on a rider attack (the determinism proof) ────────────────

describe("dice-replay stability across the prompt round-trip, extended to riders (decision 7's draw-order pin)", () => {
  // Draw order before Brace's post-dice pause: [d20, primary-die, rider-die].
  // d20=10 hits (evasion 8) but doesn't crit (<20); primary Kinetic 1d6=4; rider Energy 1d6=5.
  const PAUSE_DRAWS = [10, 4, 5] as const;

  test("leg 1: the resolution pauses with needs_decision AFTER drawing primary AND rider dice", () => {
    const rec = recordingDiceSource([], scriptedDiceSource([...PAUSE_DRAWS]));
    const state = combat(unit("A", { weapons: [DICED_RIDER] }), unit("B"));
    const leg1 = resolve({
      state,
      intent: ATTACK({ weapon: "w_diced_rider" }),
      input: diceInputSource(rec),
      actorId: "A",
      effects: { interactive: true },
    });
    expect(leg1.kind).toBe("needs_decision");
    if (leg1.kind !== "needs_decision") return;
    expect(leg1.promptId).toBe("brace:B");
    // Every draw before the pause (d20 + BOTH instances' dice) was recorded — proving the rider's
    // die was drawn (not deferred) before the reaction window opened.
    expect(rec.log()).toEqual([...PAUSE_DRAWS]);
  });

  test("leg 2: the answered re-run REPLAYS the recorded prefix — same to-hit + BOTH instances' dice, despite a totally different fresh stream", () => {
    const state = combat(unit("A", { weapons: [DICED_RIDER] }), unit("B"));
    const rec1 = recordingDiceSource([], scriptedDiceSource([...PAUSE_DRAWS]));
    const leg1 = resolve({
      state,
      intent: ATTACK({ weapon: "w_diced_rider" }),
      input: diceInputSource(rec1),
      actorId: "A",
      effects: { interactive: true },
    });
    expect(leg1.kind).toBe("needs_decision");
    const recordedDice = rec1.log();

    // Re-run with the brace answer recorded AND the dice replayed over a COMPLETELY different
    // fresh stream (99s) — the recorded prefix must win for ALL three draws.
    const rec2 = recordingDiceSource(recordedDice, scriptedDiceSource([99, 99, 99, 99]));
    const leg2 = resolve({
      state,
      intent: ATTACK({ weapon: "w_diced_rider", choices: { "brace:B": "decline" }, recordedDice }),
      input: diceInputSource(rec2),
      actorId: "A",
      effects: { interactive: true },
    });
    expect(leg2.kind).toBe("resolved");
    if (leg2.kind !== "resolved") return;

    const toHit = leg2.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.d20).toBe(10); // replayed, NOT the fresh 99

    const dmg = damageSteps(leg2);
    expect(dmg).toHaveLength(2);
    expect(dmg[0]).toMatchObject({ dtype: "kinetic", dice: [4] }); // replayed primary die
    expect(dmg[1]).toMatchObject({ dtype: "energy", dice: [5] }); // replayed RIDER die — the pin
  });

  test("contrast: WITHOUT the recorded prefix, the re-run re-rolls the rider's die too — the exact defect the seam removes", () => {
    const state = combat(unit("A", { weapons: [DICED_RIDER] }), unit("B"));
    const reRolled = recordingDiceSource([], scriptedDiceSource([9, 3, 6])); // fresh, unrelated stream
    const r = resolve({
      state,
      intent: ATTACK({ weapon: "w_diced_rider", choices: { "brace:B": "decline" } }),
      input: diceInputSource(reRolled),
      actorId: "A",
      effects: { interactive: true },
    });
    expect(r.kind).toBe("resolved");
    if (r.kind !== "resolved") return;
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.d20).toBe(9); // re-rolled — proves replay (leg 2 above) is load-bearing, not a no-op
  });
});

// ── extra_damage rider provenance via the trigger bus (`resolution-narration` 1.2) ─────
//
// A DIFFERENT rider mechanism from the whole file above: `WeaponProfile.riders` (Aegis Light
// Laser, Napalm Bomb) is the weapon's OWN multi-instance damage, resolved entirely inside
// `damageApply.ts`'s per-instance loop and always stamped `source.kind: "weapon"`. This block
// proves the OTHER kind — a talent/system's `extra_damage` atom firing through the trigger bus
// (Hunter Lock, Crack Shot) — is stamped `source.kind: "rider"`, named off the carrying
// entity's id (`loader.ts`'s `handlersFromRefs` widening, `Handler.name`), end to end through a
// real `resolve()` attack, not just the atom-level unit test in `effects/interpret.test.ts`.
describe("extra_damage rider provenance via the trigger bus — a system's on-hit rider", () => {
  const SIMPLE_WEAPON: WeaponProfile = {
    id: "w_simple",
    name: "Simple Cannon",
    damage: { count: 0, sides: 0, bonus: 2, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
  };
  const SYSTEM_ID = "sys_test_rider";
  const OVERLAY = {
    ...SEED_OVERLAY,
    [SYSTEM_ID]: {
      id: SYSTEM_ID,
      effects: [
        {
          kind: "triggered" as const,
          on: "attack" as const,
          match: { family: "attack" as const, hit: true },
          effect: [{ op: "extra_damage" as const, amount: 3, dtype: "kinetic" as const, target: "target" as const }],
        },
      ],
    },
  };

  test("a system's own on-hit rider is stamped source.kind 'rider', named off the system id, with NO carrier (it's the attacker's own)", () => {
    const state = combat(
      unit("A", { weapons: [SIMPLE_WEAPON], base: { equippedSystems: [{ id: SYSTEM_ID, instanceId: "A:sys:0", name: "Test Rider System" }] } }),
      unit("B"),
    );
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8])), effects: { overlay: OVERLAY } }));
    const dmg = damageSteps(r);
    expect(dmg).toHaveLength(2); // the weapon's own hit, then the system's rider.
    expect(dmg[0]).toMatchObject({ target: "B", source: { kind: "weapon", name: "Simple Cannon", id: "w_simple" } });
    expect(dmg[1]).toMatchObject({ target: "B", source: { kind: "rider", name: SYSTEM_ID } });
    expect((dmg[1] as DamageStep).source).not.toHaveProperty("carrier");
  });
});
