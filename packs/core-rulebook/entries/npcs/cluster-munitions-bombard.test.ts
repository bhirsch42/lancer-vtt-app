/**
 * Entry test — `npcf_cluster_munitions_bombard` (Bombard, Trait), Core p.294.
 *
 * RAW: "[rules text omitted]."
 *
 * ONE clause: an on-hit `extra_damage` rider whose flat magnitude is the PRODUCT of two bindings —
 * the carrier's frozen NPC tier (`{ tier: [2, 3, 4] }`) in the multiplier slot of the firing
 * attack's settled target count (`{ targetCount: "beyond_first" }`). Every number below is driven
 * through a REAL `resolve()` area attack made by a REAL `spawnNpc`'d Bombard off the purchased v3
 * fixture, firing its own real Bombard Cannon (Superheavy Cannon, Blast 2, 5/7/8 explosive) at
 * real placed combatants. Nothing here hand-builds an `EffectContext`, and nothing here injects
 * the entry into `pilotEffectIds`.
 *
 * **What each test is allowed to prove, and what would break it.** A `{TARGET_COUNT}` entry test is
 * exactly the shape that reads green while proving nothing (a constant rider passes a single
 * positive case), so every scaling assertion below is paired with a case where the SAME clause
 * must produce a DIFFERENT number:
 *
 *   - 3 targets @ T1 ⇒ +4 to every target … vs. 2 targets @ T1 ⇒ +2 (the count half moves)
 *   - 3 targets @ T1 ⇒ +4 … vs. 3 targets @ T3 ⇒ +8 (the tier half moves)
 *   - 1 target ⇒ no rider step AT ALL (RAW's "beyond the first" floor), with the 2-target case
 *     immediately above it as the positive control that this vector does reach the clause
 *   - the entry stripped from `base.npcFeatureEffectIds` ⇒ no rider (the CARRIER VECTOR is
 *     load-bearing, not incidental), and the entry absent from the overlay ⇒ no rider
 *   - `bonusDamage: true` spliced onto the same clause ⇒ +4 becomes +2 (the flag is live on this
 *     exact firing, so the shipped entry's omission of it is a decision this file pins, not an
 *     accident — the entry's doc comment carries the p.67 ruling)
 *
 * **Real carrier, not an injection.** `npcf_cluster_munitions_bombard` is `type: "Trait"` in the
 * purchased v3 fixture, so a real `spawnNpc`'d Bombard carries it in `base.npcFeatureEffectIds`
 * and never in `base.equippedSystems` (the double-gather exclusion) — the
 * vector `fireHitTriggers` reads via `seedPilotHandlers`/`combatantEffectIds`, and the one
 * `verifyEntryCarrier`'s `npc_feature` arm accepts. The `{TARGET_COUNT}` binding's own engine
 * tests (`packages/rules/src/encounter/resolve.targetCountBinding.test.ts`) hang their clause off
 * a WEAPON overlay entry, a different gather entirely, so reachability from the feature vector is
 * re-proved here rather than inherited.
 *
 * Needs live geometry (the Blast 2 fan-out enumerates real cells), so this file carries its own
 * hex-placed helpers rather than the shared `_helpers/test-helpers.ts` `arena()` (square grid, no
 * positions) — mirroring its two Bombard siblings, `npcf_siege_armor_bombard` and
 * `npcf_earthshaker_shells_bombard`.
 *
 * **Dice, measured against the real resolver rather than assumed.** The Bombard Cannon's damage
 * is a flat 5/7/8 (`{count: 0, sides: 0, bonus: 5}` on the spawned profile — NPC weapons roll no
 * damage dice), and its printed `accuracy: -1` means every to-hit draws a d20 AND one difficulty
 * d6. So a Blast catching N targets consumes exactly `[d20, d6] × N`, in combatant-id-ascending
 * order. The rider is a flat `amount` with no `dice` of its own and draws nothing.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  weaponInstanceKey,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type ToHitStep,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type OverlayEntry,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_cluster_munitions_bombard";
const REPEATER = "npcf_repeater_cannon_bombard";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Bombard off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealBombard(combatantId: string, tier: 1 | 2 | 3 = 1, optionalFeatureIds: string[] = []): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const bombardClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_bombard");
  if (!bombardClass) throw new Error("npcc_bombard not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: bombardClass, tier, compendium, optionalFeatureIds });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_bombard: ${r.error}`);
  return r.value;
}

/** A bare hostile (pc-side) mech with no weapons. `evasion` defaults to 0 so every shot lands. */
function hostileMech(id: string, pos: Combatant["pos"], opts: { armor?: number; evasion?: number } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 40,
      maxHeat: 6,
      armor: opts.armor ?? 0,
      evasion: opts.evasion ?? 0,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
    },
    current: { hp: 40, heat: 0 },
    statuses: [],
    pos,
  };
}

function hexArena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/**
 * The standing fixture: the Bombard at the hex origin, `v1` 10 spaces out (the aimed unit), and
 * `v2`/`v3` adjacent to `v1` — all three inside the cannon's own Blast 2, none within reach of the
 * Bombard itself. Pass fewer victims to shrink the caught set; the aimed unit is always `v1`.
 */
function fixture(bombard: Combatant, ...victims: Combatant[]): EncounterState {
  return hexArena({ ...bombard, pos: hexCell(0, 0, 0) }, ...victims);
}

const V1 = hexCell(10, 0, -10);
const V2 = hexCell(11, 0, -11);
const V3 = hexCell(11, -1, -10);

const CANNON_SHOT: RequestAttack = { type: "request_attack", attacker: "bombard", target: { kind: "unit", id: "v1" }, accuracy: 0 };

/** `[d20, difficulty d6] × N` — the exact draw a Bombard Cannon Blast over N targets consumes. */
const shots = (n: number): number[] => Array.from({ length: n }, () => [15, 1]).flat();

/**
 * Every `damage` step attributed to one target, in step order: the weapon's own instance first,
 * then any rider an on-hit trigger fired. A `damage` step carries no `target` of its own, so the
 * enclosing `to_hit` says whose damage it is — the same attribution the engine's own area tests
 * use (`resolve.aoe.test.ts`, `resolve.targetCountBinding.test.ts`).
 */
function damageStepsFor(r: { steps: readonly { op: string }[] }, target: string): DamageStep[] {
  const out: DamageStep[] = [];
  let seen = false;
  for (const s of r.steps) {
    if (s.op === "to_hit") seen = (s as ToHitStep).target === target;
    if (s.op === "damage" && seen) out.push(s as DamageStep);
  }
  return out;
}

/** The RIDER's `final` for one target (the second `damage` step), or `undefined` when none fired. */
function riderFor(r: { steps: readonly { op: string }[] }, target: string): number | undefined {
  return damageStepsFor(r, target)[1]?.final;
}

describe("npcf_cluster_munitions_bombard — +{2/3/4} explosive to ALL targets for each target beyond the first", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as an on-hit extra_damage whose amount is target-count × tier", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
          effect: [
            {
              op: "extra_damage",
              amount: { targetCount: "beyond_first", mult: { tier: [2, 3, 4] } },
              dtype: "explosive",
              target: "target",
            },
          ],
        },
      ],
    });
    // RAW prints no BONUS DAMAGE flag here and this entry deliberately does not set one — the
    // p.67 halving would otherwise apply on 100% of this feature's firings (it is nonzero only
    // when the attack targets more than one character), making the printed +2/+3/+4 unreachable
    // at every tier. The entry's doc comment carries the ruling; the live discrimination is the last test here.
    const clause = shipped.effects[0] as { effect: { bonusDamage?: boolean }[] };
    expect(clause.effect[0]!.bonusDamage).toBeUndefined();
  });

  test("reachability convention: a REAL spawned Bombard carries the feature in base.npcFeatureEffectIds (never equippedSystems — the double-gather exclusion), and verifyEntryCarrier ACCEPTS it", () => {
    const bombard = spawnRealBombard("bombard");
    expect(bombard.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(bombard.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect(bombard.tier).toBe(1); // the frozen tier `{ tier: [2, 3, 4] }` indexes.
    const state = fixture(bombard, hostileMech("v1", V1));
    expect(verifyEntryCarrier({ state, combatantId: "bombard", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("THE FEATURE: a tier-1 Bombard Cannon Blast catching THREE targets adds +4 explosive to EVERY one of them (2 beyond the first × the T1 bracket of 2)", () => {
    const state = fixture(spawnRealBombard("bombard"), hostileMech("v1", V1), hostileMech("v2", V2), hostileMech("v3", V3));
    const r = resolvedOrThrow(
      resolve({ state, intent: CANNON_SHOT, input: diceInputSource(scriptedDiceSource(shots(3))), actorId: "authority", effects: { interactive: false, overlay } }),
    );

    expect(r.steps.filter((s): s is ToHitStep => s.op === "to_hit").map((s) => s.target)).toEqual(["v1", "v2", "v3"]);
    for (const v of ["v1", "v2", "v3"]) {
      const [weapon, rider] = damageStepsFor(r, v);
      expect(weapon!.final).toBe(5); // the cannon's own flat T1 explosive.
      expect(rider).toBeDefined();
      expect(rider!.final).toBe(4); // NOT 2 — see the bonus-damage discrimination test below.
      expect(rider!.dtype).toBe("explosive"); // authored, not inherited (Core p.67 + the fixture's own weapon types).
      expect(rider!.dice).toEqual([]); // a FLAT rider: nothing for a crit to double (decisions/0172 is vacuous here).
      // The rider carries no Armor of its own, and these targets have no explosive Resistance.
      expect(rider!.armor).toBe(0);
      expect(rider!.resisted).toBe(false);
    }

    const applied = unwrap(applyEncounter(state, r.command)).state;
    for (const v of ["v1", "v2", "v3"]) expect(applied.combatants[v]!.current.hp).toBe(40 - 5 - 4);
  });

  test("DISCRIMINATION (the count half moves): the SAME clause, the SAME tier, TWO targets ⇒ +2, not +4", () => {
    const state = fixture(spawnRealBombard("bombard"), hostileMech("v1", V1), hostileMech("v2", V2));
    const r = resolvedOrThrow(
      resolve({ state, intent: CANNON_SHOT, input: diceInputSource(scriptedDiceSource(shots(2))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(r.steps.filter((s) => s.op === "to_hit").length).toBe(2);
    expect(riderFor(r, "v1")).toBe(2);
    expect(riderFor(r, "v2")).toBe(2);
  });

  test("DISCRIMINATION (the tier half moves): the SAME three-target fan-out off a TIER 3 Bombard ⇒ +8, not +4", () => {
    const state = fixture(spawnRealBombard("bombard", 3), hostileMech("v1", V1), hostileMech("v2", V2), hostileMech("v3", V3));
    const r = resolvedOrThrow(
      resolve({ state, intent: CANNON_SHOT, input: diceInputSource(scriptedDiceSource(shots(3))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    for (const v of ["v1", "v2", "v3"]) {
      expect(damageStepsFor(r, v)[0]!.final).toBe(8); // the cannon's own T3 flat explosive, for contrast.
      expect(riderFor(r, v)).toBe(8); // 2 beyond the first × the T3 bracket of 4.
    }
  });

  test("RAW's floor: a Blast that catches exactly ONE target emits NO rider step at all — zero targets beyond the first, and no advisory warning either", () => {
    const state = fixture(spawnRealBombard("bombard"), hostileMech("v1", V1));
    const r = resolvedOrThrow(
      resolve({ state, intent: CANNON_SHOT, input: diceInputSource(scriptedDiceSource(shots(1))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(damageStepsFor(r, "v1").length).toBe(1); // the cannon's own instance, and nothing else.
    expect(riderFor(r, "v1")).toBeUndefined();
    // The clause DOES fire and DOES read a real count here (the two-target test above is the
    // positive control that this vector reaches it) — it resolves to 0 and `interpretExtraDamage`
    // returns before emitting. No `target_count_magnitude` advisory: the count is genuinely
    // present at the resolved-phase fire, which is why the clause is authored `hit: true` rather
    // than `phase: "declared"`.
    expect(r.warnings.filter((w) => w.includes("target count"))).toEqual([]);
  });

  test("RAW counts TARGETS, not HITS: a two-target Blast where one target is MISSED still scales by 2 for the one that was hit, and the missed target takes nothing", () => {
    const state = fixture(spawnRealBombard("bombard"), hostileMech("v1", V1), hostileMech("v2", V2, { evasion: 30 }));
    const r = resolvedOrThrow(
      resolve({ state, intent: CANNON_SHOT, input: diceInputSource(scriptedDiceSource(shots(2))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    const hits = r.steps.filter((s): s is ToHitStep => s.op === "to_hit");
    expect(hits.map((s) => [s.target, s.result])).toEqual([["v1", "hit"], ["v2", "miss"]]);
    expect(riderFor(r, "v1")).toBe(2); // count is 2 (targets), even though only one landed.
    expect(damageStepsFor(r, "v2")).toEqual([]); // a miss deals nothing at all, rider included.
  });

  test("ALL the Bombard's attacks, not just the Cannon: the optional Repeater Cannon (Cone 5, a DIFFERENT weapon) carries the same rider — the clause is scoped to the carrier, never to a weapon", () => {
    const bombard = spawnRealBombard("bombard", 1, [REPEATER]);
    expect(bombard.base.weapons?.map((w) => w.id)).toEqual(["npcf_bombard_cannon_bombard", REPEATER]);
    const repeater = bombard.base.weapons!.find((w) => w.id === REPEATER)!;
    // The Repeater is a Cone 5 off the Bombard itself, so the victims stand close and the cone is
    // aimed down the same axis. `intent.weapon` is a weapon INSTANCE key, not a compendium id —
    // naming the bare id silently falls back to `weapons[0]` (the Cannon) and proves nothing.
    const state = fixture(bombard, hostileMech("v1", hexCell(2, 0, -2)), hostileMech("v2", hexCell(3, 0, -3)));
    const intent: RequestAttack = { ...CANNON_SHOT, weapon: weaponInstanceKey(repeater), toward: hexCell(4, 0, -4) };
    const r = resolvedOrThrow(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 15])), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(r.steps.filter((s) => s.op === "to_hit").length).toBe(2);
    expect(damageStepsFor(r, "v1")[0]!.final).toBe(3); // the Repeater's own T1 explosive 3/4/5 — a different weapon.
    expect(riderFor(r, "v1")).toBe(2);
    expect(riderFor(r, "v2")).toBe(2);
  });

  test("CARRIER-VECTOR CONTROL: the identical three-target shot from a Bombard whose base.npcFeatureEffectIds has been emptied fires no rider — the Trait vector is load-bearing, not incidental", () => {
    const raw = spawnRealBombard("bombard");
    const stripped: Combatant = { ...raw, base: { ...raw.base, npcFeatureEffectIds: [] } };
    const state = fixture(stripped, hostileMech("v1", V1), hostileMech("v2", V2), hostileMech("v3", V3));
    const r = resolvedOrThrow(
      resolve({ state, intent: CANNON_SHOT, input: diceInputSource(scriptedDiceSource(shots(3))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    for (const v of ["v1", "v2", "v3"]) expect(damageStepsFor(r, v).length).toBe(1);
  });

  test("OVERLAY CONTROL: without the entry in the overlay, the same three-target shot deals the cannon's damage and nothing more", () => {
    const state = fixture(spawnRealBombard("bombard"), hostileMech("v1", V1), hostileMech("v2", V2), hostileMech("v3", V3));
    const r = resolvedOrThrow(
      resolve({ state, intent: CANNON_SHOT, input: diceInputSource(scriptedDiceSource(shots(3))), actorId: "authority", effects: { interactive: false, overlay: SEED_OVERLAY } }),
    );
    for (const v of ["v1", "v2", "v3"]) {
      expect(damageStepsFor(r, v).length).toBe(1);
      expect(damageStepsFor(r, v)[0]!.final).toBe(5);
    }
  });

  test("THE bonusDamage RULING IS LIVE, not moot: splicing `bonusDamage: true` onto the SHIPPED clause halves the same +4 to +2 on this exact firing — the omission is a decision (Core p.67), not an oversight", () => {
    // `interpretExtraDamage` halves only when the atom opted in AND the resolution is an area
    // attack. A Blast fan-out sets `areaAttack: true`, so the flag is live on every firing this
    // feature can ever have (it is nonzero only when more than one character is targeted). This
    // test is what makes the shipped entry's silence on the flag a pinned ruling: flip the
    // decision and the +4 assertions above go red, rather than every Bombard shot quietly halving.
    const flagged: OverlayEntry = JSON.parse(JSON.stringify(shipped)) as OverlayEntry;
    const clause = flagged.effects[0] as { effect: { bonusDamage?: boolean }[] };
    clause.effect[0]!.bonusDamage = true;
    const state = fixture(spawnRealBombard("bombard"), hostileMech("v1", V1), hostileMech("v2", V2), hostileMech("v3", V3));
    const r = resolvedOrThrow(
      resolve({
        state,
        intent: CANNON_SHOT,
        input: diceInputSource(scriptedDiceSource(shots(3))),
        actorId: "authority",
        effects: { interactive: false, overlay: { ...SEED_OVERLAY, [ENTITY_ID]: flagged } },
      }),
    );
    for (const v of ["v1", "v2", "v3"]) expect(riderFor(r, v)).toBe(2); // ceil(4 / 2) — what the shipped entry deliberately does NOT do.
  });
});
