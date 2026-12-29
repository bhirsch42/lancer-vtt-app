/**
 * `simulateFight` proofs — the pure per-fight boundary `(seed, encounterConfig) → OutcomeRecord`. Three tiers, mirroring `directRefereeHandle
 * .test.ts`'s own structure:
 *   - **A real seeded two-sided fight**: `OutcomeRecord` populates sane, correctly-shaped values
 *     off an actual dice-driven match (the same armed-mech-vs-armed-npc fixture `directReferee
 *     Handle.test.ts`/`matchRunner.test.ts` use).
 *   - **Byte-reproducibility**: the SAME seed produces an identical `OutcomeRecord`; a DIFFERENT
 *     seed diverges (not a vacuous always-equal comparator).
 *   - **Attrition/repairs-to-restore, hand-checked**: a fixture whose fight is ALREADY decided at
 *     entry (`runMatch` returns before any state mutation — see `matchRunner.ts`'s `initial`
 *     check) lets the end state be fully hand-authored, so the derived `SideAttrition` can be
 *     checked against `@lancer-vtt/domain`'s own `spend_repairs` cost constants exactly.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, REPAIR_CAP_RESOURCE, REPAIR_COST_HP, REPAIR_COST_STRUCTURE, REPAIR_COST_STRESS, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { simulateFight } from "./simulateFight";

const GM = "gm";
const compendium = loadCoreCompendium();

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons: [], ...over },
    current: { hp: over.maxHp ?? 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function npc(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", weapons: [], ...over },
    current: { hp: over.maxHp ?? 10, heat: 0 },
    statuses: [],
    pos,
  };
}

const RIFLE = { id: "rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function fixture(): EncounterState {
  return arena(mech("pc1", { weapons: [RIFLE] }, squareCell(0, 0)), npc("npc1", { weapons: [RIFLE] }, squareCell(2, 0)));
}

describe("simulateFight — a real seeded two-sided fight", () => {
  test("the OutcomeRecord populates sane, correctly-shaped values off a real dice-driven match", async () => {
    const record = await simulateFight({ seed: 42, encounterConfig: fixture(), compendium });

    expect(record.seed).toBe(42);
    expect(record.outcome.kind).not.toBe("aborted"); // a clean armed-fixture fight never trips the watchdog
    expect(["pc_win", "npc_win", "draw", "inconclusive"]).toContain(record.bucket.kind);
    expect(record.rounds).toBeGreaterThanOrEqual(1);

    for (const side of ["pc", "npc"] as const) {
      const attrition = record.perSide[side];
      expect(attrition.mechsDestroyed).toBeGreaterThanOrEqual(0);
      expect(attrition.mechsDestroyed).toBeLessThanOrEqual(1); // one combatant per side in this fixture
      expect(attrition.hpDamage).toBeGreaterThanOrEqual(0);
      expect(attrition.structureDamage).toBeGreaterThanOrEqual(0);
      expect(attrition.stressDamage).toBeGreaterThanOrEqual(0);
      expect(attrition.repairsToRestore).toBeGreaterThanOrEqual(0);
      // Neither combatant carries `maxStructure`/`maxStress` in this hand-rolled v1-shape fixture
      // (mirrors `directRefereeHandle.test.ts`'s own fixture) — no structure/stress track means
      // no damage to report on either axis.
      expect(attrition.structureDamage).toBe(0);
      expect(attrition.stressDamage).toBe(0);
      // The v1 bot policy never emits Patch (`./autoplay.ts`) — an honest ≈0 policy-fidelity
      // signal proven here over a REAL dice-driven fight, not just a degenerate no-op case.
      expect(attrition.repairCapSpent).toBe(0);
    }
  });
});

describe("simulateFight — byte-reproducibility", () => {
  test("the SAME seed produces an identical OutcomeRecord across two independent runs", async () => {
    const recordA = await simulateFight({ seed: 1234, encounterConfig: fixture(), compendium });
    const recordB = await simulateFight({ seed: 1234, encounterConfig: fixture(), compendium });

    expect(recordA.outcome.kind).not.toBe("aborted");
    expect(recordB).toEqual(recordA);
  });

  test("a DIFFERENT seed is free to diverge (not a vacuous always-equal comparator)", async () => {
    const recordA = await simulateFight({ seed: 1234, encounterConfig: fixture(), compendium });
    const recordC = await simulateFight({ seed: 999, encounterConfig: fixture(), compendium });

    expect(recordA.outcome.kind).not.toBe("aborted");
    expect(recordC.outcome.kind).not.toBe("aborted");
    // Seeds 1234/999 are the SAME pair `directRefereeHandle.test.ts` proves diverge at the
    // forward-log level for this exact fixture — real dice differences cascade into a different
    // aggregate record too.
    expect(recordC).not.toEqual(recordA);
  });
});

describe("simulateFight — attrition/repairs-to-restore, hand-checked against the spend_repairs cost model", () => {
  test("a fight already decided at entry never mutates state, so the end-state damage is exactly the hand-authored fixture", async () => {
    // `runMatch` checks `terminationCheck(state)` BEFORE any autoplay (`matchRunner.ts`'s
    // `initial` guard) — an already-decided starting state returns immediately with the state
    // untouched, so `finalState === encounterConfig` in every field that matters here. This lets
    // the "end state" be hand-authored exactly, rather than derived from unpredictable combat.
    const pc = mech(
      "pc1",
      {
        maxHp: 10,
        maxStructure: 4,
        maxStress: 4,
        repairCapMax: 5,
      },
      squareCell(0, 0),
    );
    // 3 HP damage (any nonzero HP damage costs exactly 1 Repair, per Core p.82's "1 Repair
    // restores HP to full" — flat, not per-point), 1 Structure damage (2 Repairs/point), 2
    // Stress damage (2 Repairs/point).
    pc.current = { ...pc.current, hp: 7, structure: 3, stress: 2, resources: { [REPAIR_CAP_RESOURCE]: 5 } };

    // npc1 is already destroyed (0 HP + 0 structure + the "Destroyed" marker a real resolution
    // would have applied) — `sitrepTerminationCheck` reads pc as the sole living side, decided
    // immediately. Carries its own structure track (mirrors a real NPC mech, `spawnNpc`) so
    // `mechsDestroyed` has something real to count.
    const enemy = npc("npc1", { maxHp: 10, maxStructure: 4 }, squareCell(2, 0));
    enemy.current = { ...enemy.current, hp: 0, structure: 0 };
    enemy.statuses = [{ name: "Destroyed", expiry: { kind: "until_removed" } }];

    const encounterConfig = arena(pc, enemy);
    const record = await simulateFight({ seed: 7, encounterConfig, compendium });

    expect(record.outcome).toEqual({ kind: "decided", winner: "pc" });
    expect(record.bucket).toEqual({ kind: "pc_win" });
    expect(record.rounds).toBe(1); // never even reached end_round

    const pcAttrition = record.perSide.pc;
    expect(pcAttrition.mechsDestroyed).toBe(0);
    expect(pcAttrition.hpDamage).toBe(3);
    expect(pcAttrition.structureDamage).toBe(1);
    expect(pcAttrition.stressDamage).toBe(2);
    expect(pcAttrition.repairCapSpent).toBe(0); // no combat occurred — nothing to have spent
    // Hand-checked against the SHIPPED cost model: REPAIR_COST_HP (flat, any HP damage) +
    // 1 * REPAIR_COST_STRUCTURE + 2 * REPAIR_COST_STRESS.
    const expectedRepairs = REPAIR_COST_HP + 1 * REPAIR_COST_STRUCTURE + 2 * REPAIR_COST_STRESS;
    expect(expectedRepairs).toBe(7); // pins the constants this test hand-derives against
    expect(pcAttrition.repairsToRestore).toBe(expectedRepairs);

    const npcAttrition = record.perSide.npc;
    expect(npcAttrition.mechsDestroyed).toBe(1);
    expect(npcAttrition.hpDamage).toBe(10); // its full maxHp counts as damage absorbed even though destroyed
    expect(npcAttrition.structureDamage).toBe(4);
    // NPCs never carry `repairCapMax` (`spawnNpc` never freezes it, only `spawnMech` does) — the
    // printed-mech repair economy has no NPC analogue, so this is always 0 by construction, not
    // an unmodeled gap.
    expect(npcAttrition.repairsToRestore).toBe(0);
  });

  test("a destroyed mech (structure track present) is excluded from repairsToRestore and counted separately as mechsDestroyed", async () => {
    const pc = mech("pc1", { maxHp: 10, maxStructure: 4, maxStress: 4, repairCapMax: 5 }, squareCell(0, 0));
    // Already destroyed: 0 HP, 0 structure, the "Destroyed" marker — a wrecked mech has nothing
    // for `spend_repairs` to restore (RAW routes that through the pooled `restore_destroyed_mech`
    // instead), so it must contribute 0 to `repairsToRestore` despite carrying enormous raw damage.
    pc.current = { ...pc.current, hp: 0, structure: 0, stress: 4 };
    pc.statuses = [{ name: "Destroyed", expiry: { kind: "until_removed" } }];

    const enemy = npc("npc1", { maxHp: 10 }, squareCell(2, 0));
    // Both sides eliminated at once — `sitrepTerminationCheck` reads this as a first-class draw
    // (mirrors `matchRunner.test.ts`'s own "both sides eliminated" case), still decided at entry.
    enemy.current = { ...enemy.current, hp: 0 };
    enemy.statuses = [{ name: "Destroyed", expiry: { kind: "until_removed" } }];

    const encounterConfig = arena(pc, enemy);
    const record = await simulateFight({ seed: 3, encounterConfig, compendium });

    expect(record.outcome).toEqual({ kind: "decided", winner: "draw" });
    expect(record.bucket).toEqual({ kind: "draw" });

    const pcAttrition = record.perSide.pc;
    expect(pcAttrition.mechsDestroyed).toBe(1);
    expect(pcAttrition.hpDamage).toBe(10);
    expect(pcAttrition.structureDamage).toBe(4);
    expect(pcAttrition.stressDamage).toBe(0);
    expect(pcAttrition.repairsToRestore).toBe(0); // destroyed — excluded, not merely zero-damage
  });
});
