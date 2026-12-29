/**
 * The Monstrosity Structure Damage table (Core p.324, `npc-gaps` 1.5), driven on REAL spawns off
 * the purchased v3 fixture: an Elite Monstrosity (Unique Physiology freezes the pack's
 * `core-monstrosities` table onto its base) rolls that table at every band, and an Elite Assault
 * (a mech-class NPC with the same 2 Structure) still rolls the core mech table.
 *
 * Each case drives the real structure-loss emitter, `resolveDamageCascade`, with a damage amount
 * that takes the unit from full HP to 0 and a scripted die stream, then folds the steps onto the
 * encounter through `apply_resolved` so the assertion is on the state the GM's board shows.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep, type TableCheckStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY } from "./effects/seed";
import { selfCheckContext } from "./selfCheck";
import { spawnNpc, type NpcClassBlock } from "./spawn/npc";
import { resolveDamageCascade } from "./tables";

const V3_LCP = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const compendium = new Compendium([pack]);

function spawnElite(classId: string, optionalFeatureIds: string[] = []): Combatant {
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === classId)!;
  const r = spawnNpc({ combatantId: "u", npcClass: cls, tier: 1, compendium, templateIds: ["npct_elite"], optionalFeatureIds });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: squareCell(0, 0) };
}

/** Widen the structure track so the 3+ and 2-Structure arms of the 1 band are reachable (an Ultra's depth). */
function withStructure(c: Combatant, max: number, current: number): Combatant {
  return { ...c, base: { ...c.base, maxStructure: max }, current: { ...c.current, structure: current } };
}

type Hit = { state: EncounterState; after: Combatant; steps: ResolvedStep[]; check: TableCheckStep; warnings: string[] };

/** Knock `unit` from full HP to 0 (exactly; no excess) with `dice` scripted, and fold the result. */
function hitToZero(unit: Combatant, dice: number[]): Hit {
  const state = unwrap(applyEncounter(emptyEncounter("enc", "Arena", "2d-square"), { type: "add_combatant", actorId: "gm", combatant: unit })).state;
  const target = state.combatants[unit.id]!;
  const r = resolveDamageCascade({ target, amount: target.current.hp, dice: scriptedDiceSource(dice), turnOrdinal: 3, selfCheck: selfCheckContext(state, SEED_OVERLAY) });
  const folded = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "gm", steps: r.steps })).state;
  const check = r.steps.find((s): s is TableCheckStep => s.op === "table_check")!;
  return { state: folded, after: folded.combatants[unit.id]!, steps: r.steps, check, warnings: r.warnings };
}

const statusNames = (c: Combatant): string[] => c.statuses.map((s) => s.name);

describe("an Elite Monstrosity rolls the Monstrosity Structure Damage table", () => {
  test("the spawn freezes the pack's table off Unique Physiology", () => {
    const mon = spawnElite("npcc_monstrosity");
    expect(mon.base.maxStructure).toBe(2);
    expect(mon.base.structureTable?.id).toBe("core-monstrosities");
    expect(mon.base.structureTable?.results.map((r) => r.title)).toEqual(["Glancing Hit", "Powerful Hit", "Dismemberment", "Dismemberment", "Fatal Hit"]);
  });

  test("5-6 Glancing Hit: IMPAIRED until the end of its next turn", () => {
    const h = hitToZero(spawnElite("npcc_monstrosity"), [6]);
    expect(h.check).toMatchObject({ kind: "structure_damage", dice: [6], row: "Glancing Hit", table: "Monstrosity Structure Damage" });
    expect(h.after.current.structure).toBe(1);
    expect(h.after.current.hp).toBe(h.after.base.maxHp);
    const impaired = h.after.statuses.find((s) => s.name === "Impaired");
    expect(impaired?.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(impaired?.appliedTurn).toBe(3);
  });

  test("3-4 Powerful Hit: knocked PRONE, and no System Trauma die is drawn", () => {
    // A mech-table read of a 3 would draw the System Trauma category d6 next; the stream has none.
    const h = hitToZero(spawnElite("npcc_monstrosity"), [3]);
    expect(h.check.row).toBe("Powerful Hit");
    expect(statusNames(h.after)).toContain("Prone");
    expect(h.steps.some((s) => s.op === "destroy_item")).toBe(false);
  });

  test("2 Dismemberment: 1d6 Kinetic (less Armor) after the HP reset, and SLOWED for the scene", () => {
    const h = hitToZero(spawnElite("npcc_monstrosity"), [2, /* 1d6 kinetic */ 5]);
    expect(h.check.row).toBe("Dismemberment");
    const dmg = h.steps.find((s) => s.op === "damage");
    // Armor 1 at tier 1: 5 − 1 = 4.
    expect(dmg).toMatchObject({ dtype: "kinetic", dice: [5], preMitigation: 5, armor: 1, final: 4, target: "u" });
    expect(h.after.current.hp).toBe(h.after.base.maxHp - 4);
    expect(h.after.current.structure).toBe(1);
    expect(h.after.statuses.find((s) => s.name === "Slowed")?.expiry).toEqual({ kind: "scene" });
  });

  test("2 Dismemberment on an Exposed Monstrosity: the 1d6 Kinetic doubles before Armor (Core p.77, BC-069)", () => {
    const mon = spawnElite("npcc_monstrosity");
    const h = hitToZero({ ...mon, statuses: [...mon.statuses, { name: "Exposed", expiry: { kind: "until_removed" } }] }, [2, 5]);
    // 5 doubled to 10, less Armor 1.
    expect(h.steps.find((s) => s.op === "damage")).toMatchObject({ dtype: "kinetic", dice: [5], preMitigation: 10, armor: 1, final: 9 });
    expect(h.after.current.hp).toBe(h.after.base.maxHp - 9);
  });

  test("1 Dismemberment at 1 Structure left: destroyed", () => {
    const h = hitToZero(spawnElite("npcc_monstrosity"), [1]);
    expect(h.check).toMatchObject({ row: "Dismemberment", track: 1 });
    expect(statusNames(h.after)).toContain("Destroyed");
  });

  test("1 Dismemberment at 3+ Structure left: STUNNED until the end of its next turn", () => {
    const h = hitToZero(withStructure(spawnElite("npcc_monstrosity"), 4, 4), [1]);
    expect(h.check).toMatchObject({ row: "Dismemberment", track: 3 });
    expect(h.after.statuses.find((s) => s.name === "Stunned")?.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(statusNames(h.after)).not.toContain("Destroyed");
  });

  test("1 Dismemberment at 2 Structure left: a HULL save, destroyed on a fail and standing on a pass", () => {
    // marked 2 (4 → 2): two d6, then the save d20. Hull +3, save target 10.
    const fail = hitToZero(withStructure(spawnElite("npcc_monstrosity"), 4, 3), [1, 4, /* d20 */ 2]);
    expect(fail.check).toMatchObject({ row: "Dismemberment", track: 2 });
    expect(fail.steps.find((s) => s.op === "save")).toMatchObject({ against: "hull", result: "fail" });
    expect(statusNames(fail.after)).toContain("Destroyed");

    const pass = hitToZero(withStructure(spawnElite("npcc_monstrosity"), 4, 3), [1, 4, /* d20 */ 15]);
    expect(pass.steps.find((s) => s.op === "save")).toMatchObject({ against: "hull", result: "pass" });
    expect(statusNames(pass.after)).not.toContain("Destroyed");
    expect(pass.after.current.structure).toBe(2);
  });

  test("multiple 1s, Fatal Hit: destroyed", () => {
    const h = hitToZero(withStructure(spawnElite("npcc_monstrosity"), 4, 3), [1, 1]);
    expect(h.check).toMatchObject({ row: "Fatal Hit", ones: 2 });
    expect(statusNames(h.after)).toContain("Destroyed");
  });

  test("a Flying Monstrosity is not knocked Prone (Flying's immunity), and the GM is told", () => {
    const winged = spawnElite("npcc_monstrosity");
    const flying = { ...winged, statuses: [...winged.statuses, { name: "Flying", expiry: { kind: "until_removed" as const } }] };
    // [3] the row; the flier's AGILITY save against falling follows (RAW p.62).
    const h = hitToZero(flying, [3, /* agility d20 */ 20]);
    expect(h.check.row).toBe("Powerful Hit");
    expect(statusNames(h.after)).not.toContain("Prone");
    expect(h.warnings.some((w) => w.includes("immune to Prone"))).toBe(true);
  });
});

describe("a mech-class Elite still rolls the core Structure Damage table", () => {
  test("an Elite Assault freezes no pack table", () => {
    expect(spawnElite("npcc_assault").base.structureTable).toBeUndefined();
  });

  test("a 3 is System Trauma on the mech table: the category d6 is drawn and a weapon mount is destroyed", () => {
    const h = hitToZero(spawnElite("npcc_assault"), [3, /* category: weapons */ 2]);
    expect(h.check.row).toBe("System Trauma");
    expect(h.check.table).toBeUndefined();
    expect(h.steps.some((s) => s.op === "destroy_item")).toBe(true);
    expect(statusNames(h.after)).not.toContain("Prone");
  });

  test("a 6 is Glancing Blow on the mech table", () => {
    const h = hitToZero(spawnElite("npcc_assault"), [6]);
    expect(h.check.row).toBe("Glancing Blow");
    expect(statusNames(h.after)).toContain("Impaired");
  });
});
