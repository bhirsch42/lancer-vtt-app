/**
 * Entry test — `npcf_adhesive_secretions_monstrosity` (Monstrosity, Trait — an OPTIONAL MUTATION),
 * Core p.325.
 *
 * RAW: "[rules text omitted]
 * ."
 *
 * ONE clause, on the ATTACKER side: an on-hit `force_save` (ENGINEERING, the Monstrosity's own
 * per-tier save target as the DC) whose `on_fail` lands a scene-grain SLOWED, gated once per
 * cadence by `consumeResourceOnApply`. Every number below is driven through a REAL `resolve()`
 * made by a REAL `spawnNpc`'d Monstrosity off the purchased v3 fixture, firing its own real
 * weapons at real placed combatants. Nothing here hand-builds an `EffectContext`, and nothing
 * here injects the entry into `pilotEffectIds`.
 *
 * **What each test is allowed to prove, and what would break it.** A save-or-status entry test is
 * exactly the shape that reads green while proving nothing (one failed save, one status, done),
 * so every arm below is paired with a case where the SAME clause must produce a DIFFERENT
 * outcome:
 *
 *   - save FAILS (d20 3 vs DC 10) ⇒ SLOWED … vs. the identical shot with d20 19 ⇒ nothing
 *   - `stat: "engineering"` on a victim with ENG +0 / HULL +10 ⇒ fail … vs. the same clause
 *     re-spliced as `stat: "hull"` on the same shot ⇒ pass (the AXIS is load-bearing)
 *   - a TIER-1 Monstrosity's DC 10 ⇒ a d20 of 12 passes … vs. the same roll off a TIER-3
 *     Monstrosity's DC 15 ⇒ fails (the DC binds to the carrier, not to a frozen number)
 *   - the first hit of the cadence fires … vs. a second hit against an already-spent state,
 *     at a DIFFERENT victim, firing nothing (RAW's "the FIRST character")
 *   - a MISS fires nothing AND does not burn the charge (the trait stays armed)
 *   - the landed SLOWED survives the target's turn end, the Monstrosity's turn end and the
 *     ROUND end, and dies only at scene end (the expiry token is scene-grain, and this file
 *     drives those four real lifecycle events rather than reading the token off the JSON)
 *   - the entry stripped from `base.npcFeatureEffectIds` ⇒ nothing (the CARRIER VECTOR is
 *     load-bearing), and the entry absent from the overlay ⇒ nothing (which is also the
 *     TRAP-3 pin: the fixture's own `active_effects[0].add_status: [{id:"slow"}]` is inert
 *     display data that no engine code reads)
 *
 * **Real carrier, not an injection, and an OPTIONAL one.** `npcf_adhesive_secretions_monstrosity`
 * is `type: "Trait"` with no `base` flag in the purchased v3 fixture, so a real `spawnNpc`'d
 * Monstrosity carries it in `base.npcFeatureEffectIds` and never in
 * `base.equippedSystems` (the double-gather exclusion) — but ONLY when it is named in
 * `optionalFeatureIds`. A bare Monstrosity does not have this trait at all, and the reachability
 * test below asserts both halves so nothing here quietly assumes the mutation was taken.
 *
 * Needs live geometry (Claws is Threat 1 — the victim must really be adjacent), so this file
 * carries its own hex-placed helpers rather than the shared `_helpers/test-helpers.ts` `arena()`
 * (square grid, no positions), mirroring `npcf_cluster_munitions_bombard`'s entry test.
 *
 * **Dice, measured against the real resolver rather than assumed.** Claws is flat 6/8/12 kinetic
 * (`{count: 0, sides: 0, bonus: 6}` at T1 — NPC weapons roll no damage dice) with a printed
 * `accuracy: 1`, so its to-hit consumes `[d20, accuracy d6]`. Acid Spittle prints no accuracy, so
 * it consumes `[d20]` alone. The forced save then draws ONE d20 (no accuracy shift is authored
 * and the victims carry no save/check modifiers).
 *
 * **The cap spends when the clause FIRES, not when its `on_fail` applies** (`fireTrigger` in
 * `effects/triggerBus.ts` consumes the cap before `interpretEffect`). That is RAW-correct ("the
 * FIRST character DAMAGED", not "the first character SLOWED"): a victim who passes has still used
 * the trait up, and the arm "RAW's 'the FIRST character', the PASS half" pins it.
 *
 * Mutation checks this file is known to catch: flipping the `on_fail` expiry `{kind:"scene"}` →
 * `{kind:"end_of_round"}` reddens the schema arm, "THE FEATURE: a real Claws hit …", "THE EXPIRY
 * IS SCENE-GRAIN …" and "ALL the Monstrosity's attacks …"; deleting `consumeResourceOnApply`
 * reddens the schema arm and both "RAW's 'the FIRST character'" arms.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  resourceCapKey,
  weaponInstanceKey,
  type Combatant,
  type EncounterState,
  type SaveStep,
  type StatusAddStep,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  statusCleanupSteps,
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

const ENTITY_ID = "npcf_adhesive_secretions_monstrosity";
const SPITTLE = "npcf_acid_spittle_monstrosity";
const CLAWS = "npcf_claws_monstrosity";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Monstrosity off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealMonstrosity(
  combatantId: string,
  tier: 1 | 2 | 3 = 1,
  opts: { optionalFeatureIds?: string[]; templateIds?: string[] } = {},
): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!cls) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  const r = spawnNpc({
    combatantId,
    npcClass: cls,
    tier,
    compendium,
    templateIds: opts.templateIds ?? [],
    optionalFeatureIds: opts.optionalFeatureIds ?? [ENTITY_ID],
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  return r.value;
}

/**
 * A bare hostile (pc-side) mech. `evasion` defaults to 0 so every shot lands, and the two save
 * axes are set DELIBERATELY APART — `engineering: 0`, `hull: 10` — so that a clause naming the
 * wrong HASE axis lands on a visibly different total. `saveBonusFor` reads `base[axis]`.
 */
function hostileMech(id: string, pos: Combatant["pos"], opts: { evasion?: number; armor?: number } = {}): Combatant {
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
      engineering: 0,
      hull: 10,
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

const ADJACENT = hexCell(1, 0, -1);
const ALSO_ADJACENT = hexCell(0, 1, -1);
const DOWNRANGE = hexCell(6, 0, -6);

/** The standing fixture: the Monstrosity at the hex origin, victims placed by the caller. */
function fixture(monstrosity: Combatant, ...victims: Combatant[]): EncounterState {
  return hexArena({ ...monstrosity, pos: hexCell(0, 0, 0) }, ...victims);
}

const CLAW_SWIPE: RequestAttack = { type: "request_attack", attacker: "mon", target: { kind: "unit", id: "v1" }, accuracy: 0 };

/** `[to-hit d20, Claws' accuracy d6, the forced save's d20]` — the exact draw one claw swipe consumes. */
const swipe = (saveD20: number, toHit = 15): number[] => [toHit, 1, saveD20];

const saveSteps = (r: { steps: readonly { op: string }[] }): SaveStep[] => r.steps.filter((s): s is SaveStep => s.op === "save");
const statusAdds = (r: { steps: readonly { op: string }[] }): StatusAddStep[] => r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
const advisories = (r: { warnings: readonly string[] }): string[] => r.warnings.filter((w) => w.startsWith("ADHESIVE SECRETIONS:"));
const capAdvisory = (r: { warnings: readonly string[] }): string[] => advisories(r).filter((w) => w.includes("(1) TRIGGER"));
const healAdvisory = (r: { warnings: readonly string[] }): string[] => advisories(r).filter((w) => w.includes("regains any HP"));

describe("npcf_adhesive_secretions_monstrosity — first character HIT each cadence saves ENGINEERING or is SLOWED for the scene", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as an on-hit, once-per-cadence ENGINEERING force_save whose on_fail lands a SCENE-grain Slowed", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
          consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          effect: [
            { op: "advisory", message: expect.stringContaining("(1) TRIGGER") as unknown as string },
            {
              op: "force_save",
              stat: "engineering",
              actor: "target",
              cause: "adhesive_secretions",
              on_fail: [
                { op: "add_status", status: "Slowed", target: "target", until: { kind: "scene" } },
                { op: "advisory", message: expect.stringContaining("regains any HP") as unknown as string },
              ],
            },
          ],
        },
      ],
    });
    const clause = shipped.effects[0] as { effect: { on_pass?: unknown; dc?: unknown; accuracy?: unknown }[] };
    // RAW gives a SUCCESSFUL save nothing at all — unlike the Monstrosity's own CORROSIVE BITE
    // one column over ("succeed or fail, they become SHREDDED"). The absence is a ruling.
    expect(clause.effect[1]!.on_pass).toBeUndefined();
    // No hardcoded DC and no difficulty die: the DC falls back to the CARRIER's own per-tier
    // save target, and RAW prints no ◆ here (unlike Impale's "+1◆"). The tier test below is the
    // live discrimination for the first of those.
    expect(clause.effect[1]!.dc).toBeUndefined();
    expect(clause.effect[1]!.accuracy).toBeUndefined();
  });

  test("reachability convention: the OPTIONAL mutation must be taken — a bare Monstrosity does NOT carry it; one built with it carries it in base.npcFeatureEffectIds (never equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const bare = spawnRealMonstrosity("mon", 1, { optionalFeatureIds: [] });
    expect(bare.base.npcFeatureEffectIds).not.toContain(ENTITY_ID);

    const mon = spawnRealMonstrosity("mon");
    expect(mon.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(mon.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect(mon.base.saveTarget).toBe(10); // the T1 printed save target — the DC this clause omits and inherits.
    expect(mon.tier).toBe(1);
    const state = fixture(mon, hostileMech("v1", ADJACENT));
    expect(verifyEntryCarrier({ state, combatantId: "mon", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("THE FEATURE: a real Claws hit forces an ENGINEERING save at the Monstrosity's own DC 10; a failed save lands SLOWED for the SCENE, and both advisories reach the GM", () => {
    const state = fixture(spawnRealMonstrosity("mon"), hostileMech("v1", ADJACENT));
    const r = resolvedOrThrow(
      resolve({ state, intent: CLAW_SWIPE, input: diceInputSource(scriptedDiceSource(swipe(3))), actorId: "authority", effects: { interactive: false, overlay } }),
    );

    const saves = saveSteps(r);
    expect(saves.length).toBe(1);
    expect(saves[0]!.actor).toBe("v1");
    expect(saves[0]!.against).toBe("engineering");
    expect(saves[0]!.bonus).toBe(0); // `saveBonusFor(v1, "engineering")` — the victim's ENG axis, not its HULL 10.
    expect(saves[0]!.accuracy).toBe(0); // no authored ◆ and no carrier save/check modifiers.
    expect(saves[0]!.dc).toBe(10); // NOT hardcoded: `fireHitTriggers` seeds `attacker.base.saveTarget`.
    expect(saves[0]!.total).toBe(3);
    expect(saves[0]!.result).toBe("fail");

    const adds = statusAdds(r);
    expect(adds.length).toBe(1);
    expect(adds[0]!.target).toBe("v1");
    expect(adds[0]!.status).toBe("Slowed");
    expect(adds[0]!.expiry).toEqual({ kind: "scene" });
    expect(adds[0]!.source).toBe("mon");
    // A `turn`-kind expiry would have been stamped with an `appliedTurn`; a scene-grain one is not.
    expect(adds[0]!.appliedTurn).toBeUndefined();

    // The attack window COMPOSES warnings (unlike the damage window `npcf_aggression_berserker`
    // documents as swallowing them), so the honest half of this entry is genuinely loud.
    expect(capAdvisory(r).length).toBe(1);
    expect(healAdvisory(r).length).toBe(1);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.v1!.statuses.map((s) => s.name)).toEqual(["Slowed"]);
    expect(applied.combatants.v1!.statuses[0]!.expiry).toEqual({ kind: "scene" });
  });

  test("DISCRIMINATION (the save gate is live): the IDENTICAL shot with a passing d20 lands NO status, and does not push the heal-caveat advisory it would have no subject for", () => {
    const state = fixture(spawnRealMonstrosity("mon"), hostileMech("v1", ADJACENT));
    const r = resolvedOrThrow(
      resolve({ state, intent: CLAW_SWIPE, input: diceInputSource(scriptedDiceSource(swipe(19))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(saveSteps(r)[0]!.result).toBe("pass");
    expect(saveSteps(r)[0]!.total).toBe(19);
    expect(statusAdds(r)).toEqual([]);
    // The always-fires caveat still fires (the trait DID trigger); the on_fail one does not.
    expect(capAdvisory(r).length).toBe(1);
    expect(healAdvisory(r)).toEqual([]);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.v1!.statuses).toEqual([]);
  });

  test("DISCRIMINATION (the HASE axis is load-bearing): the victim is ENG +0 / HULL +10, so the SAME roll that fails the shipped ENGINEERING save PASSES when the clause is re-spliced as `stat: \"hull\"`", () => {
    const hullVariant: OverlayEntry = JSON.parse(JSON.stringify(shipped)) as OverlayEntry;
    const clause = hullVariant.effects[0] as { effect: { stat?: string }[] };
    clause.effect[1]!.stat = "hull";
    const state = fixture(spawnRealMonstrosity("mon"), hostileMech("v1", ADJACENT));
    const r = resolvedOrThrow(
      resolve({
        state,
        intent: CLAW_SWIPE,
        input: diceInputSource(scriptedDiceSource(swipe(3))),
        actorId: "authority",
        effects: { interactive: false, overlay: { ...SEED_OVERLAY, [ENTITY_ID]: hullVariant } },
      }),
    );
    expect(saveSteps(r)[0]!.against).toBe("hull");
    expect(saveSteps(r)[0]!.bonus).toBe(10);
    expect(saveSteps(r)[0]!.result).toBe("pass"); // 3 + 10 >= 10 — what the shipped `engineering` deliberately does NOT do.
    expect(statusAdds(r)).toEqual([]);
  });

  test("DISCRIMINATION (the DC binds to the CARRIER's tier, not to a frozen number): a d20 of 12 PASSES a tier-1 Monstrosity's DC 10 and FAILS a tier-3 Monstrosity's DC 15", () => {
    const t1 = fixture(spawnRealMonstrosity("mon", 1), hostileMech("v1", ADJACENT));
    const r1 = resolvedOrThrow(
      resolve({ state: t1, intent: CLAW_SWIPE, input: diceInputSource(scriptedDiceSource(swipe(12))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(saveSteps(r1)[0]!.dc).toBe(10);
    expect(saveSteps(r1)[0]!.result).toBe("pass");
    expect(statusAdds(r1)).toEqual([]);

    const t3 = fixture(spawnRealMonstrosity("mon", 3), hostileMech("v1", ADJACENT));
    const r3 = resolvedOrThrow(
      resolve({ state: t3, intent: CLAW_SWIPE, input: diceInputSource(scriptedDiceSource(swipe(12))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(saveSteps(r3)[0]!.dc).toBe(15); // the T3 printed save target.
    expect(saveSteps(r3)[0]!.result).toBe("fail");
    expect(statusAdds(r3)[0]!.status).toBe("Slowed");
  });

  test("RAW's \"the FIRST character\": the first hit SPENDS the charge (a real resourceCapConsumeSteps entry), and a second hit at a DIFFERENT victim against the already-spent state fires nothing at all", () => {
    const mon = spawnRealMonstrosity("mon");
    const first = fixture(mon, hostileMech("v1", ADJACENT), hostileMech("v2", ALSO_ADJACENT));
    const r1 = resolvedOrThrow(
      resolve({ state: first, intent: CLAW_SWIPE, input: diceInputSource(scriptedDiceSource(swipe(3))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(statusAdds(r1)[0]!.target).toBe("v1");
    expect(r1.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "mon", key: resourceCapKey(ENTITY_ID), delta: 1 }]);

    // The state the room commits after that spend lands. The cap is read off the CARRIER's own
    // `current.resources` by `fireTrigger`, so re-firing against it is the real second swing.
    const spent = fixture(
      { ...mon, current: { ...mon.current, resources: { [resourceCapKey(ENTITY_ID)]: 1 } } },
      hostileMech("v1", ADJACENT),
      hostileMech("v2", ALSO_ADJACENT),
    );
    const r2 = resolvedOrThrow(
      resolve({
        state: spent,
        intent: { ...CLAW_SWIPE, target: { kind: "unit", id: "v2" } },
        input: diceInputSource(scriptedDiceSource([15, 1])), // no save d20 is drawn — the clause never fires.
        actorId: "authority",
        effects: { interactive: false, overlay },
      }),
    );
    expect(saveSteps(r2)).toEqual([]);
    expect(statusAdds(r2)).toEqual([]);
    expect(advisories(r2)).toEqual([]);
    expect(r2.resourceCapConsumeSteps).toBeUndefined();
  });

  /**
   * **The half of the cadence gate the arm above does not reach.** RAW scopes this to "the FIRST
   * character damaged" — the clock starts on the hit, not on the save's outcome, so a victim who
   * PASSES has still used the trait up for the cadence and the next character the Monstrosity hits
   * gets nothing. `consumeResourceOnApply` really does behave that way: `fireTrigger`
   * (`effects/triggerBus.ts`) pushes the consumed cap when the clause FIRES, above
   * `interpretEffect`, so the spend is independent of whether `on_fail` ran. Nothing else in this
   * file observes it — the FIRST-character arm above spends on a FAILED save, and the pass arm
   * reads only statuses and advisories, so a spend-only-on-apply regression would leave both green
   * while a second PC ate a save RAW does not grant them.
   */
  test("RAW's \"the FIRST character\", the PASS half: a PASSED save still SPENDS the cadence charge, and the next victim hit against the spent state is not asked to save at all", () => {
    const mon = spawnRealMonstrosity("mon");
    const first = fixture(mon, hostileMech("v1", ADJACENT), hostileMech("v2", ALSO_ADJACENT));
    const r1 = resolvedOrThrow(
      resolve({ state: first, intent: CLAW_SWIPE, input: diceInputSource(scriptedDiceSource(swipe(19))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    // Non-vacuity: the trait really fired, and really landed nothing.
    expect(saveSteps(r1)[0]!.result).toBe("pass");
    expect(statusAdds(r1)).toEqual([]);
    expect(r1.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "mon", key: resourceCapKey(ENTITY_ID), delta: 1 }]);

    const spent = fixture(
      { ...mon, current: { ...mon.current, resources: { [resourceCapKey(ENTITY_ID)]: 1 } } },
      hostileMech("v1", ADJACENT),
      hostileMech("v2", ALSO_ADJACENT),
    );
    const r2 = resolvedOrThrow(
      resolve({
        state: spent,
        intent: { ...CLAW_SWIPE, target: { kind: "unit", id: "v2" } },
        input: diceInputSource(scriptedDiceSource([15, 1])), // no save d20 is drawn — the clause never fires.
        actorId: "authority",
        effects: { interactive: false, overlay },
      }),
    );
    expect(saveSteps(r2)).toEqual([]);
    expect(statusAdds(r2)).toEqual([]);
    expect(advisories(r2)).toEqual([]);
  });

  test("`hit: true` is load-bearing: a MISS forces no save, lands no status, and — RAW-correctly — does NOT burn the cadence charge, so the trait is still armed", () => {
    const state = fixture(spawnRealMonstrosity("mon"), hostileMech("v1", ADJACENT, { evasion: 30 }));
    const r = resolvedOrThrow(
      resolve({ state, intent: CLAW_SWIPE, input: diceInputSource(scriptedDiceSource([2, 1])), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(r.steps.some((s) => s.op === "to_hit" && (s as { result?: string }).result === "miss")).toBe(true);
    expect(saveSteps(r)).toEqual([]);
    expect(statusAdds(r)).toEqual([]);
    expect(advisories(r)).toEqual([]);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("THE EXPIRY IS SCENE-GRAIN, driven through REAL lifecycle events: the landed SLOWED survives the target's turn end, the Monstrosity's turn end AND the round end, and is swept only at scene end", () => {
    const state = fixture(spawnRealMonstrosity("mon"), hostileMech("v1", ADJACENT));
    const r = resolvedOrThrow(
      resolve({ state, intent: CLAW_SWIPE, input: diceInputSource(scriptedDiceSource(swipe(3))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.v1!.statuses.map((s) => s.name)).toEqual(["Slowed"]);

    // RAW: "for the rest of the scene". A `{kind:"turn", ...}` token would be swept by one of the
    // first two events, and `{kind:"end_of_round"}` by the third — this file advances all four
    // real duration-bus events rather than reading the token off the JSON, so a turn-edge or
    // round-edge mis-authoring cannot pass here.
    expect(statusCleanupSteps(applied, { kind: "turn_end", combatant: "v1", turnOrdinal: 1 })).toEqual([]);
    expect(statusCleanupSteps(applied, { kind: "turn_start", combatant: "v1", turnOrdinal: 2 })).toEqual([]);
    expect(statusCleanupSteps(applied, { kind: "turn_end", combatant: "mon", turnOrdinal: 2 })).toEqual([]);
    expect(statusCleanupSteps(applied, { kind: "round_end" })).toEqual([]);

    const atSceneEnd = statusCleanupSteps(applied, { kind: "scene_end" });
    expect(atSceneEnd.map((s) => [s.target, s.status])).toEqual([["v1", "Slowed"]]);
    // The un-mechanized half, pinned as a KNOWN GAP rather than left to be discovered: nothing
    // in the duration bus watches HP regain, so healing v1 does NOT clear the status. The day
    // `status_expiry_until_hp_regained` lands, this assertion goes red and names the entry.
    const healed = unwrap(
      applyEncounter(applied, { type: "apply_resolved", actorId: "gm", steps: [{ op: "hp_delta", target: "v1", delta: 5 }] }),
    ).state;
    expect(healed.combatants.v1!.current.hp).toBe(40 - 6 + 5);
    expect(healed.combatants.v1!.statuses.map((s) => s.name)).toEqual(["Slowed"]);
  });

  test("ALL the Monstrosity's attacks, not just Claws: the optional Acid Spittle (Range 10 Main Cannon, a DIFFERENT weapon) carries the same rider — the clause is scoped to the carrier, never to a weapon", () => {
    const mon = spawnRealMonstrosity("mon", 1, { optionalFeatureIds: [ENTITY_ID, SPITTLE] });
    expect(mon.base.weapons?.map((w) => w.id)).toEqual([CLAWS, SPITTLE]);
    const spittle = mon.base.weapons!.find((w) => w.id === SPITTLE)!;
    // `intent.weapon` is a weapon INSTANCE key, not a compendium id — naming the bare id
    // silently falls back to `weapons[0]` (Claws) and would prove nothing.
    const state = fixture(mon, hostileMech("v1", DOWNRANGE));
    const intent: RequestAttack = { ...CLAW_SWIPE, weapon: weaponInstanceKey(spittle) };
    const r = resolvedOrThrow(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(saveSteps(r)[0]!.against).toBe("engineering");
    expect(saveSteps(r)[0]!.dc).toBe(10);
    expect(saveSteps(r)[0]!.result).toBe("fail");
    expect(statusAdds(r)[0]!.status).toBe("Slowed");
    expect(statusAdds(r)[0]!.expiry).toEqual({ kind: "scene" });
  });

  test("CARRIER-VECTOR CONTROL: the identical hit from a Monstrosity whose base.npcFeatureEffectIds has been emptied forces no save — the Trait vector is load-bearing, not incidental", () => {
    const raw = spawnRealMonstrosity("mon");
    const stripped: Combatant = { ...raw, base: { ...raw.base, npcFeatureEffectIds: [] } };
    const state = fixture(stripped, hostileMech("v1", ADJACENT));
    const r = resolvedOrThrow(
      resolve({ state, intent: CLAW_SWIPE, input: diceInputSource(scriptedDiceSource([15, 1])), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(saveSteps(r)).toEqual([]);
    expect(statusAdds(r)).toEqual([]);
  });

  test("OVERLAY CONTROL, and the TRAP-3 pin: without this entry in the overlay the same hit applies NOTHING — the fixture's own `active_effects[0].add_status: [{id:\"slow\"}]` is inert display data no engine code reads", () => {
    const state = fixture(spawnRealMonstrosity("mon"), hostileMech("v1", ADJACENT));
    const r = resolvedOrThrow(
      resolve({ state, intent: CLAW_SWIPE, input: diceInputSource(scriptedDiceSource([15, 1])), actorId: "authority", effects: { interactive: false, overlay: SEED_OVERLAY } }),
    );
    expect(saveSteps(r)).toEqual([]);
    expect(statusAdds(r)).toEqual([]);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.v1!.statuses).toEqual([]);
    expect(applied.combatants.v1!.current.hp).toBe(40 - 6); // the claws landed; only the rider is absent.
  });

  test("KNOWN GAP (the cadence divergence, pinned against real content): an ELITE Monstrosity really does take two turns each round, and this entry's cap is per ROUND — so it under-fires by design, and the always-fires advisory says so", () => {
    const elite = spawnRealMonstrosity("mon", 1, { templateIds: ["npct_elite"] });
    expect(elite.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(elite.base.npcFeatureEffectIds).toContain("npcf_ready_and_waiting_elite");
    expect(elite.base.extraActivations).toBeGreaterThanOrEqual(1); // "The Elite takes two separate turns each round."
    // The advisory that carries the honest half must actually name this case; if the text is
    // ever softened, this goes red rather than the gap going quiet.
    const state = fixture(elite, hostileMech("v1", ADJACENT));
    const r = resolvedOrThrow(
      resolve({ state, intent: CLAW_SWIPE, input: diceInputSource(scriptedDiceSource(swipe(3))), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(capAdvisory(r)[0]).toContain("ELITE or ULTRA");
    expect(capAdvisory(r)[0]).toContain("per ROUND, not per TURN");
  });
});
