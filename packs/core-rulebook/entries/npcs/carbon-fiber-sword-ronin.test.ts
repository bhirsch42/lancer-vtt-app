/**
 * Entry test — `npcf_carbon_fiber_sword_ronin` (Ronin, BASE Weapon: Main Melee, +2/+4/+6, +1
 * Accuracy, [Threat 2][6 kinetic]). Core p.310, the weapon's own printed rider:
 *
 *   "On Critical Hits: Deal +1d6 Kinetic damage."
 *
 * One clause: `triggered` / `on: "attack"` / `match: { family: "attack", crit: true }` →
 * `extra_damage { dice: 1d6, dtype: "kinetic", target: "target" }`. No condition — see below.
 *
 * ── THE CARRIER VECTOR, and why this entry test's shape is not the other NPC entry tests' shape ──
 *
 * This is one of the pack's first TWO `Weapon`-typed NPC feature entries — its sibling
 * `npcf_chain_axe_berserker` (Berserker, Core p.293) carries a structurally identical crit-matched, weapon-carried clause. A Weapon-typed feature
 * does NOT ride the vector every previously shipped `npcf_*` entry rides. `spawnNpc` (`spawn/npc.ts`)
 * routes each merged feature through `isNpcWeaponFeature` FIRST: a Weapon freezes via
 * `freezeNpcWeapon` into `base.weapons[]` and never reaches `displayFeatures`, so its id lands
 * in NEITHER `base.equippedSystems` (`SYSTEM_VECTOR`) NOR `base.npcFeatureEffectIds`
 * (`PILOT_EFFECT_VECTOR`). Its live vector is `loader.ts`'s `gatherHandlers` —
 * `overlay[weapon.id]`, keyed on the FIRING weapon — which works because `freezeNpcWeapon` sets
 * `WeaponProfile.id = feature.id` verbatim. That gather is wired at every attack-family fire
 * point, so `on: "attack"` here is genuinely live. The Chain Axe above is the same-category
 * sibling; `mw_power_knuckles` is the mech-weapon structural precedent (weapon-carried,
 * crit-matched, no condition).
 *
 * That is also why the clause carries no `condition`: `gatherHandlers` is only ever called with
 * the ATTACKER's own firing weapon and stamps `source: attackerId`, so "the Ronin, attacking
 * with THIS sword" is already the gate. (`Weakness Analyzer Primed` needs an explicit
 * `attacker_is: "self"` because it is STATUS-carried and the miss-side fire gathers target-side
 * statuses too; nothing analogous can reach a weapon entry.)
 *
 * **`verifyEntryCarrier`'s `npc_feature` arm accepts `base.weapons` as its third leg**, beside
 * `npcFeatureEffectIds` and `equippedSystems`, keeping the exactly-one-of double-gather
 * rejection. The positive reachability evidence is still the real one: the clause is observed
 * FIRING on a real `spawnNpc` Ronin two tests down.
 *
 * ── p.281 AND WHY NOTHING SUPPRESSES DOUBLING HERE ──
 *
 * Core p.64 doubles all damage dice from each source on a crit, and a rider is its own source —
 * but p.281 carves NPCs out of that mechanic ("If an NPC performs a critical hit, it usually
 * adds damage or has a different effect, *instead of* rolling damage twice and choosing the
 * higher"). This rider IS that substitute. `decisions/0172` is the ruling; the enforcement is
 * `interpretExtraDamage`'s own gate (`Combatant.kind !== "npc"`), NOT anything authored in this
 * entry. Authoring a suppression on top would have been the double-dip in the other direction.
 *
 * Every crit script below is `[…, 2, 6]` — LOW DIE FIRST, and that is the whole discriminator.
 * An undoubled rider draws once and takes the 2; a doubled one draws both and keeps the 6. The
 * two readings differ by a visible NUMBER, not by a stream-starvation throw. The final test
 * proves the script really does distinguish them, by running the SAME shipped clause and the
 * SAME script against a non-NPC attacker and watching it come out 6.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { weaponInstanceKey, type Combatant, type DamageStep, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type OverlayEntry,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_carbon_fiber_sword_ronin";

/** The purchased v3 NPC fixture — the same pack every other NPC entry test in this dir spawns from. */
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

function toHitOf(r: Resolved): ToHitStep {
  const s = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!s) throw new Error("no to_hit step");
  return s;
}

function damageStepsOf(r: Resolved): DamageStep[] {
  return r.steps.filter((s): s is DamageStep => s.op === "damage");
}

/**
 * Spawn a REAL tier-1 Ronin through `spawnNpc`, Veteran-templated.
 *
 * **Both arguments are load-bearing:**
 * - `templateIds: ["npct_veteran"]` — Veteran is one of the two ids in `spawn/npc.ts`'s
 *   `NOCRIT_CLEAR_TEMPLATES`, so the spawn leaves `base.noCrits` UNSET and `toHit.ts`'s
 *   `isCrit = isHit && total >= 20 && !noCrits` can fire at all. A base or Elite Ronin has
 *   `noCrits: true` and can never crit, so it would witness nothing about an on-crit rider.
 * - No `optionalFeatureIds` — the Carbon Fiber Sword is `"base": true` in the v3 data, so every
 *   Ronin fields it unconditionally. (Measured; the preconditions test below pins it.)
 */
function spawnVeteranRonin(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const ronin = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ronin");
  if (!ronin) throw new Error("npcc_ronin not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId: "R", npcClass: ronin, tier: 1, compendium, templateIds: ["npct_veteran"] });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_ronin: ${r.error}`);
  return r.value;
}

/** The instance key of `c`'s weapon with compendium id `id` — what an attack names (`selectWeapon` matches on it). */
const keyOf = (c: Combatant, id: string): string => weaponInstanceKey(c.base.weapons!.find((w) => w.id === id)!);
/** Swing the spawned Ronin's Carbon Fiber Sword at B, scripting the whole draw sequence. */
function swing(overlay: Record<string, OverlayEntry>, dice: number[]): { r: Resolved; ronin: Combatant } {
  const ronin = spawnVeteranRonin();
  const state = arena(ronin, combatant("B", { evasion: 0 }));
  const intent: RequestAttack = { type: "request_attack", attacker: "R", target: { kind: "unit", id: "B" }, weapon: keyOf(ronin, ENTITY_ID), accuracy: 0 };
  return { r: resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { overlay } })), ronin };
}

describe("npcf_carbon_fiber_sword_ronin — Core p.310, +1d6 kinetic on a critical hit", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped sidecar entry is exactly the crit-matched 1d6-kinetic rider, with no `bonusDamage` flag", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", crit: true },
          effect: [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", target: "target" }],
        },
      ],
    });
    // `bonusDamage` marks that the entry's own RAW prints the DEFINED TERM "bonus damage"
    // (`decisions/0051` D2, restated in `decisions/0172`'s "why the flag is not the gate").
    // p.310 says "Deal +1d6 Kinetic damage" — it never prints the term — so the flag must stay
    // off, exactly as it is off on `Weakness Analyzer Primed`'s structurally identical rider.
    // Consequence: the p.67 area bonus-damage halving does not touch this rider.
    const atom = shipped.effects[0]!;
    if (atom.kind !== "triggered") throw new Error("clause 0 is not triggered");
    expect(atom.effect[0]).not.toHaveProperty("bonusDamage");
  });

  test("fixture preconditions: a real Veteran Ronin is kind 'npc', can crit, and fields the sword frozen at [Threat 2][6 kinetic] flat", () => {
    const ronin = spawnVeteranRonin();
    // The discriminator `interpretExtraDamage`'s p.281 gate actually reads (`decisions/0172`)
    // — NOT `noCrits`, NOT `allegiance`. Pinned so a spawn-adapter change that stopped stamping
    // `kind: "npc"` fails loudly instead of silently turning the carve-out case into a
    // doubling test that still reads green.
    expect(ronin.kind).toBe("npc");
    // If Veteran ever stopped clearing this, every crit case below would go vacuous.
    expect(ronin.base.noCrits).toBeUndefined();
    expect(ronin.templateIds).toEqual(["npct_veteran"]);
    const sword = (ronin.base.weapons ?? []).find((w) => w.id === ENTITY_ID);
    expect(sword).toBeDefined();
    // `freezeNpcWeapon` freezes an NPC's own damage FLAT ({count:0,sides:0,bonus:N}) — p.281's
    // first bullet, honoured with no code. So the weapon path draws NOTHING, and every die in
    // the scripts below after the d20 and the accuracy die belongs to the rider.
    expect(sword!.damage).toMatchObject({ count: 0, sides: 0, bonus: 6, type: "kinetic" });
    // The printed +1◆: one accuracy die is drawn on every swing (`toHit.ts`'s `weaponAccuracy`).
    expect(sword!.accuracy).toBe(1);
  });

  test("carrier vector: the id rides base.weapons on a real spawn — the third leg of verifyEntryCarrier's npc_feature arm, and neither of the other two", () => {
    const ronin = spawnVeteranRonin();
    const state = arena(ronin, combatant("B", { evasion: 0 }));
    // THE REAL VECTOR. `gatherHandlers` looks up `overlay[weapon.id]` for the firing weapon, and
    // `freezeNpcWeapon` set that id to the feature id — so carrying it here IS reachability.
    expect((ronin.base.weapons ?? []).map((w) => w.id)).toContain(ENTITY_ID);
    // ...and it rides NEITHER of the other two npc_feature carrier fields, which is correct for a
    // Weapon-typed feature (`spawnNpc` excludes weapons from both) and is exactly the shape the
    // arm's exactly-one-of rule wants: one vector, never two.
    expect(ronin.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect((ronin.base.equippedSystems ?? []).map((s) => s.id)).not.toContain(ENTITY_ID);

    const verdict = verifyEntryCarrier({ state, combatantId: "R", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
    // The arm still REJECTS the injection shortcut, so this pass is not a widened-into-uselessness
    // one: the same id hand-stuffed into `npcFeatureEffectIds` while it also rides `base.weapons`
    // is the double-gather shape, and fails.
    const doubled = { ...state, combatants: { ...state.combatants, R: { ...ronin, base: { ...ronin.base, npcFeatureEffectIds: [ENTITY_ID] } } } };
    const bad = verifyEntryCarrier({ state: doubled, combatantId: "R", entryId: ENTITY_ID });
    expect(bad.ok).toBe(false);
    expect(bad.ok === false ? bad.reason : "").toContain("MORE THAN ONE");
  });

  test("POSITIVE: a real Veteran Ronin's natural 20 adds +1d6 kinetic as its OWN damage source — exactly one extra step", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // Draw order: d20=20, the weapon's own +1◆ accuracy die (=4), then the rider's 1d6. The
    // sword's own damage is frozen flat, so it draws nothing. Total 20 + attackBonus 2 + 4 = 26,
    // a genuine crit. The rider script is [2, 6] LOW FIRST — see the header: an undoubled rider
    // takes the 2 and never touches the 6.
    const { r } = swing(overlay, [20, 4, 2, 6]);
    const toHit = toHitOf(r);
    expect(toHit.result).toBe("crit"); // never let this pass vacuously on a plain hit

    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(2);
    const [weapon, rider] = damages;
    // The sword's own flat 6 kinetic, untouched by any of this.
    expect(weapon).toMatchObject({ dtype: "kinetic", dice: [], bonus: 6, final: 6 });
    // The rider, as its own separate source: 1d6 kinetic, no flat component.
    expect(rider!.dice).toHaveLength(1);
    expect(rider).toMatchObject({ dtype: "kinetic", bonus: 0 });
  });

  test("NEGATIVE: the same Ronin, same sword, a plain HIT and not a crit — no rider step at all", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // d20=5 + attackBonus 2 + accuracy die 4 = 11: a hit against Evasion 0, nowhere near 20.
    // Only two draws are budgeted, so a rider that fired here would starve the stream and throw
    // — this arm cannot pass by accident.
    const { r } = swing(overlay, [5, 4]);
    const toHit = toHitOf(r);
    expect(toHit.result).toBe("hit");
    expect(damageStepsOf(r)).toHaveLength(1);
  });

  test("control: without the entry in the overlay, the same crit degrades honestly to the sword's flat damage alone", () => {
    const { r } = swing(SEED_OVERLAY, [20, 4]);
    expect(toHitOf(r).result).toBe("crit");
    expect(damageStepsOf(r)).toHaveLength(1);
  });

  test("THE CARVE-OUT (Core p.281): the NPC's crit adds the rider ONCE — one die, the LOW one, `crit: false` on the rider's own step", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const { r } = swing(overlay, [20, 4, 2, 6]);
    expect(toHitOf(r).result).toBe("crit");
    const rider = damageStepsOf(r)[1]!;
    // ONE die, and it is the FIRST one off the stream. A doubled rider would have drawn both and
    // kept the 6. `decisions/0172`: an NPC's crit does not use the doubling mechanic; this rider
    // is p.281's substitute FOR that mechanic, delivered exactly once.
    expect(rider.dice).toEqual([2]);
    expect(rider).toMatchObject({ dtype: "kinetic", final: 2, crit: false });
  });

  test("THE DISCRIMINATOR: the identical shipped clause and the identical script, fired by a NON-NPC attacker, DOES double to 6 — so [2, 6] really does separate the two readings", () => {
    // A mechanism control, not a play scenario: no mech fields a Ronin's sword. Its only job is
    // to prove that the previous test's `dice: [2]` is a BEHAVIOURAL fact about attacker kind,
    // and not an artifact of the script or of the clause being inert. The profile mirrors the
    // frozen NPC one exactly (flat 6 kinetic, +1 accuracy) so the dice budget is identical draw
    // for draw — the ONLY difference between the two tests is `Combatant.kind`.
    const asMechWeapon: WeaponProfile = {
      id: ENTITY_ID,
      name: "Carbon Fiber Sword",
      type: "Melee",
      damage: { count: 0, sides: 0, bonus: 6, type: "kinetic" },
      accuracy: 1,
      ap: false,
      overkill: false,
      reliable: 0,
      range: [{ kind: "threat", val: 2 }],
    };
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(combatant("M", { weapons: [asMechWeapon] }), combatant("B", { evasion: 0 }));
    expect(state.combatants.M!.kind).toBe("mech"); // the one fact that differs from the case above
    const intent: RequestAttack = { type: "request_attack", attacker: "M", target: { kind: "unit", id: "B" }, weapon: ENTITY_ID, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([20, 4, 2, 6])), actorId: "authority", effects: { overlay } }));
    expect(toHitOf(r).result).toBe("crit");
    const rider = damageStepsOf(r)[1]!;
    // p.64 in full: draw 2, keep the highest 1.
    expect(rider.dice).toEqual([6]);
    expect(rider).toMatchObject({ dtype: "kinetic", final: 6, crit: true });
  });
});
