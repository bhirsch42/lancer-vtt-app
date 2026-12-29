/**
 * Consequence-table tests — the **Overheating** and
 * **Structure Damage** tables proven against the **exact rulebook values** (core book
 * "Mech Combat", pp. 80–81). Each table row is driven by a `scriptedDiceSource` so the
 * lowest-of-1d6-per-marked-point selection + the per-row branch are hand-checkable, and
 * every emitted step round-trips through `applyResolved` + inverts cleanly.
 *
 * The driving cascades (`resolveDamageCascade` / `resolveHeatCascade`) are proven against
 * the rulebook's own worked example (15 HP, 3 STRUCTURE, 20 damage → 2 STRUCTURE, 10 HP).
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { grantedAffordance,
  applyResolved,
  invertSteps,
  type Combatant,
  type EncounterState,
  type TableCheckStep,
} from "@lancer-vtt/domain";
import { emptyEncounter, applyEncounter } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../dice";
import { NeedsDecisionSignal } from "./effects";
import {
  resolveOverheating,
  resolveStructureDamage,
  resolveDamageCascade,
  resolveHeatCascade,
  heatAsEnergyDamage,
  MELTDOWN_RESOURCE,
  systemTraumaPromptId,
} from "./tables";
import { checkAttackWeapon } from "./economy";
import { selectWeapon } from "./resolve";

// ── fixtures ────────────────────────────────────────────────────────────────────

function mech(over: Partial<Combatant["base"]> = {}, cur: Partial<Combatant["current"]> = {}): Combatant {
  return {
    id: "M",
    kind: "mech",
    name: "M",
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      saveTarget: 11,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      // The frozen-at-spawn destruction outcome. `"wreck"`
      // mirrors `spawnMech`'s real default (a mech is never Biological); a `kind`-overriding
      // caller (`{...mech(...), kind: "pilot"}` etc.) passes its own value through `over`.
      destructionOutcome: "wreck",
      // Mirrors `destructionOutcome` just above — `"pc"`
      // is `spawnMech`'s real default; a `kind`-overriding caller passes its own
      // `allegiance` through `over` too (this file's dispatch under test doesn't read
      // `allegiance`/`sideOf` at all, but every override site sets it anyway to keep
      // every fixture's `sideOf` output truthful to its overridden `kind`).
      allegiance: "pc",
      ...over,
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, ...cur },
    statuses: [],
  };
}

/** An NPC-kind combatant fixture — mirrors {@link mech} but tags `kind: "npc"`. */
function npc(over: Partial<Combatant["base"]> = {}, cur: Partial<Combatant["current"]> = {}): Combatant {
  const m = mech(over, cur);
  // `mech()`'s own `allegiance: "pc"` default is
  // shadowed here — an `npc()`-tagged fixture is NPC-side unless `over` says otherwise.
  return { ...m, kind: "npc", base: { ...m.base, allegiance: over.allegiance ?? "npc" } };
}

function arena(c: Combatant): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("enc", "A"), { type: "add_combatant", actorId: "gm", combatant: c })).state;
}

const tableStep = (steps: readonly { op: string }[]): TableCheckStep =>
  steps.find((s) => s.op === "table_check") as TableCheckStep;

const statusAdds = (steps: readonly { op: string }[]) =>
  steps.filter((s) => s.op === "status_add").map((s) => (s as unknown as { status: string }).status);

// ── OVERHEATING TABLE (rulebook values) ───────────────────────────────────────────

describe("A3 Overheating table — exact rulebook rows", () => {
  // remainingStress after the just-taken point; marked = maxStress - remainingStress.
  test("5-6 Emergency Shunt → IMPAIRED", () => {
    const r = resolveOverheating({ combatant: mech(), marked: 1, remainingStress: 3, dice: scriptedDiceSource([5]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("Emergency Shunt");
    expect(statusAdds(r.steps)).toEqual(["Impaired"]);
    expect(r.destroyed).toBe(false);
  });

  // RAW (lancer-data tables.json; Core p.81): 2-4 is EXPOSED unconditionally; the
  // remaining-stress branch belongs to the SINGLE-1 "Meltdown" row.
  test("2-4 Destabilized → EXPOSED regardless of remaining stress", () => {
    for (const remainingStress of [3, 2, 1]) {
      const marked = 4 - remainingStress;
      const dice = [3, 4, 4].slice(0, marked);
      const r = resolveOverheating({ combatant: mech(), marked, remainingStress, dice: scriptedDiceSource(dice), turnOrdinal: 0 });
      expect(tableStep(r.steps).row).toBe("Destabilized Power Plant");
      expect(statusAdds(r.steps)).toEqual(["Exposed"]);
      expect(r.steps.find((s) => s.op === "save")).toBeUndefined();
      expect(r.steps.find((s) => s.op === "resource_set")).toBeUndefined();
    }
  });

  test("single 1, 3+ STRESS → Meltdown row, EXPOSED, no meltdown", () => {
    const r = resolveOverheating({ combatant: mech(), marked: 1, remainingStress: 3, dice: scriptedDiceSource([1]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("Meltdown");
    expect(statusAdds(r.steps)).toEqual(["Exposed"]);
    expect(r.steps.find((s) => s.op === "resource_set")).toBeUndefined();
  });

  test("single 1, 2 STRESS, ENGINEERING pass → EXPOSED", () => {
    // remainingStress 2 → marked 2 → 2d6 (one 1), then the ENGINEERING save d20
    // high → pass (save bonus 0, DC 11).
    const r = resolveOverheating({ combatant: mech(), marked: 2, remainingStress: 2, dice: scriptedDiceSource([1, 5, /*save d20*/ 15]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("Meltdown");
    const save = r.steps.find((s) => s.op === "save")!;
    expect(save.op === "save" && save.result).toBe("pass");
    expect(statusAdds(r.steps)).toEqual(["Exposed"]);
  });

  test("single 1, 2 STRESS, ENGINEERING fail → meltdown countdown of 1d6 turns", () => {
    // marked 2 → 2d6 (one 1); save d20=2 (total 2 < DC 11) → fail; then 1d6 turns = 3.
    const r = resolveOverheating({ combatant: mech(), marked: 2, remainingStress: 2, dice: scriptedDiceSource([1, 5, /*save*/ 2, /*turns*/ 3]) , turnOrdinal: 0 });
    const save = r.steps.find((s) => s.op === "save")!;
    expect(save.op === "save" && save.result).toBe("fail");
    const res = r.steps.find((s) => s.op === "resource_set")!;
    expect(res).toMatchObject({ op: "resource_set", key: MELTDOWN_RESOURCE, val: 3 });
    expect(r.warnings.join(" ")).toContain("meltdown");
  });

  test("single 1, 1 STRESS → meltdown at end of next turn (countdown 1)", () => {
    // marked 3 → 3d6, exactly one 1.
    const r = resolveOverheating({ combatant: mech(), marked: 3, remainingStress: 1, dice: scriptedDiceSource([1, 5, 6]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("Meltdown");
    expect(r.steps.find((s) => s.op === "resource_set")).toMatchObject({ key: MELTDOWN_RESOURCE, val: 1 });
  });

  test("multiple 1s → Irreversible Meltdown", () => {
    // two stress points marked → roll 2d6, both 1.
    const r = resolveOverheating({ combatant: mech(), marked: 2, remainingStress: 2, dice: scriptedDiceSource([1, 1]) , turnOrdinal: 0 });
    const t = tableStep(r.steps);
    expect(t.row).toBe("Irreversible Meltdown");
    expect(t.ones).toBe(2);
    expect(t.lowest).toBe(1);
    expect(r.steps.find((s) => s.op === "resource_set")).toMatchObject({ key: MELTDOWN_RESOURCE, val: 1 });
  });

  test("lowest-of-pool is what's read (marked=3 → 3d6, take lowest)", () => {
    const r = resolveOverheating({ combatant: mech(), marked: 3, remainingStress: 1, dice: scriptedDiceSource([6, 2, 5]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).lowest).toBe(2);
    expect(tableStep(r.steps).dice).toEqual([6, 2, 5]);
    expect(tableStep(r.steps).row).toBe("Destabilized Power Plant");
  });
});

// ── STRUCTURE DAMAGE TABLE (rulebook values) ───────────────────────────────────────

describe("A3 Structure Damage table — exact rulebook rows", () => {
  test("5-6 Glancing Blow → IMPAIRED", () => {
    const r = resolveStructureDamage({ combatant: mech(), marked: 1, remainingStructure: 3, dice: scriptedDiceSource([6]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("Glancing Blow");
    expect(statusAdds(r.steps)).toEqual(["Impaired"]);
    expect(r.destroyed).toBe(false);
  });

  test("2-4 System Trauma, no frozen loadout structure (an extra-Structure NPC gap) → LOUD skip, no destroy", () => {
    // `mech()`'s default fixture freezes no `base.mounts`/`base.equippedSystems`:
    // destruction is gated on that structure's presence; absent → a loud
    // warning naming the model gap, never a silent no-op and never an attempted destroy.
    const r = resolveStructureDamage({ combatant: mech(), marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("System Trauma");
    expect(r.steps.some((s) => s.op === "destroy_item")).toBe(false);
    expect(r.warnings.join(" ")).toContain("SKIPPED");
    expect(r.warnings.join(" ")).toContain("no frozen loadout structure");
  });

  test("2-4 System Trauma, no frozen loadout structure, d6 4-6 → same LOUD skip (category-independent)", () => {
    const r = resolveStructureDamage({ combatant: mech(), marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 5]) , turnOrdinal: 0 });
    expect(r.steps.some((s) => s.op === "destroy_item")).toBe(false);
    expect(r.warnings.join(" ")).toContain("SKIPPED");
  });

  test("single 1 Direct Hit, 3+ STRUCTURE → STUNNED", () => {
    const r = resolveStructureDamage({ combatant: mech(), marked: 1, remainingStructure: 3, dice: scriptedDiceSource([1]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("Direct Hit");
    expect(statusAdds(r.steps)).toEqual(["Stunned"]);
    expect(r.destroyed).toBe(false);
  });

  test("single 1 Direct Hit, 2 STRUCTURE, HULL pass → STUNNED", () => {
    // marked 2 → 2d6 with a single 1 (lowest 1, ones 1) = [1, 5], then HULL save high → pass.
    const r = resolveStructureDamage({ combatant: mech(), marked: 2, remainingStructure: 2, dice: scriptedDiceSource([1, 5, /*save*/ 18]) , turnOrdinal: 0 });
    expect(r.steps.find((s) => s.op === "save")).toMatchObject({ result: "pass" });
    expect(statusAdds(r.steps)).toEqual(["Stunned"]);
    expect(r.destroyed).toBe(false);
  });

  test("single 1 Direct Hit, 2 STRUCTURE, HULL fail → destroyed", () => {
    const r = resolveStructureDamage({ combatant: mech(), marked: 2, remainingStructure: 2, dice: scriptedDiceSource([1, 5, /*save*/ 2]) , turnOrdinal: 0 });
    expect(r.steps.find((s) => s.op === "save")).toMatchObject({ result: "fail" });
    expect(r.steps.find((s) => s.op === "destroy")).toMatchObject({ destroyed: true });
    expect(r.destroyed).toBe(true);
  });

  test("single 1 Direct Hit, 1 STRUCTURE → destroyed", () => {
    // marked 3 → 3d6 with a single 1 = [1, 5, 6].
    const r = resolveStructureDamage({ combatant: mech(), marked: 3, remainingStructure: 1, dice: scriptedDiceSource([1, 5, 6]) , turnOrdinal: 0 });
    expect(r.steps.find((s) => s.op === "destroy")).toMatchObject({ destroyed: true });
    expect(r.destroyed).toBe(true);
  });

  test("multiple 1s → Crushing Hit, destroyed", () => {
    const r = resolveStructureDamage({ combatant: mech(), marked: 2, remainingStructure: 2, dice: scriptedDiceSource([1, 1]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("Crushing Hit");
    expect(r.destroyed).toBe(true);
  });
});

// ── real item destruction ──────────────────────────────────────────────────────────

describe("System Trauma — deterministic auto-pick destroys real frozen items", () => {
  const destroyItemSteps = (steps: readonly { op: string }[]) =>
    steps.filter((s) => s.op === "destroy_item") as unknown as { op: "destroy_item"; target: string; key: string; destroyed: boolean }[];

  /** A weapon fixture — `instanceId` is its slot address, matching a mount's `slots[].weaponInstanceId`. */
  function weapon(id: string, instanceId: string, over: Partial<import("@lancer-vtt/domain").WeaponProfile> = {}) {
    return {
      id,
      instanceId,
      name: id,
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
      ap: false,
      overkill: false,
      reliable: 0,
      ...over,
    };
  }

  test("mount branch — auto-picks the FIRST VALID mount by index (skipping an invalid one), destroying every live weapon on it", () => {
    // mount 0 bears only an out-of-charge Limited weapon (invalid — no destroyable weapon);
    // mount 1 bears a normal weapon (valid). The pick must skip mount 0 and land on mount 1.
    const wA = weapon("wpn_a", "0:0", { limited: 1 });
    const wC = weapon("wpn_c", "1:0");
    const m = mech(
      {
        weapons: [wA, wC],
        mounts: [
          { type: "Aux", slots: [{ weaponInstanceId: "0:0" }] },
          { type: "Main", slots: [{ weaponInstanceId: "1:0" }] },
        ],
      },
      { affordanceState: { "0:0": { uses: 1 } } }, // wA already out of charges
    );
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "1:0", destroyed: true }]);
    expect(r.warnings.join(" ")).toContain("mount 1");
  });

  test("validity gates the PICK, not the blast radius — an out-of-charge Limited weapon sharing a valid mount dies as collateral", () => {
    // mount 0 bears a normal weapon (makes the mount valid) AND an out-of-charge Limited
    // weapon (individually invalid) — picking the mount destroys BOTH.
    const wA = weapon("wpn_a", "0:0");
    const wB = weapon("wpn_b", "0:1", { limited: 1 });
    const m = mech(
      {
        weapons: [wA, wB],
        mounts: [{ type: "Aux/Aux", slots: [{ weaponInstanceId: "0:0" }, { weaponInstanceId: "0:1" }] }],
      },
      { affordanceState: { "0:1": { uses: 1 } } }, // wB already out of charges
    );
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    const destroyed = destroyItemSteps(r.steps);
    expect(destroyed).toHaveLength(2);
    expect(destroyed.map((s) => s.key).sort()).toEqual(["0:0", "0:1"]);
  });

  test("already-destroyed weapons are never re-destroyed or double-counted", () => {
    const wA = weapon("wpn_a", "0:0");
    const wB = weapon("wpn_b", "0:1");
    const m = mech(
      {
        weapons: [wA, wB],
        mounts: [{ type: "Aux/Aux", slots: [{ weaponInstanceId: "0:0" }, { weaponInstanceId: "0:1" }] }],
      },
      { resources: { "destroyed:0:0": 1 } }, // wA already destroyed by a prior resolution
    );
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    // Only the still-live wB is destroyed by THIS resolution — wA is untouched (its inverse
    // must not un-destroy something this resolution didn't destroy).
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "0:1", destroyed: true }]);
  });

  test("system branch — auto-picks the FIRST VALID system by index", () => {
    const wC = weapon("wpn_c", "1:0");
    const m = mech(
      {
        weapons: [wC],
        mounts: [{ type: "Main", slots: [{ weaponInstanceId: "1:0" }] }],
        equippedSystems: [
          { id: "sys_x", instanceId: "system:0", name: "System X" },
          { id: "sys_y", instanceId: "system:1", name: "System Y" },
        ],
      },
      { resources: { "destroyed:system:0": 1 } }, // System X already destroyed — invalid
    );
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 5]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "system:1", destroyed: true }]);
    expect(r.warnings.join(" ")).toContain("System Y");
  });

  test("system branch — a Limited system that's out of charges is not a valid pick (reuses the shared scene-grain predicate, `decisions/0072`)", () => {
    const wC = weapon("wpn_c", "1:0");
    const m = mech(
      {
        weapons: [wC],
        mounts: [{ type: "Main", slots: [{ weaponInstanceId: "1:0" }] }],
        equippedSystems: [{ id: "sys_x", instanceId: "system:0", name: "System X" }],
        affordances: [grantedAffordance("sys_x", 0, { limited: { max: 1 } })],
      },
      { affordanceState: { "sys_x:0": { uses: 1 } } }, // sys_x's granted action already exhausted
    );
    // cat 4-6 (system) rolled, but the ONLY system is out of charges → category flip to mount.
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 5]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "1:0", destroyed: true }]);
  });

  test("category flip — rolled 1-3 (mount) but NO valid mount → becomes system destruction", () => {
    const wA = weapon("wpn_a", "0:0", { limited: 1 });
    const m = mech(
      {
        weapons: [wA],
        mounts: [{ type: "Aux", slots: [{ weaponInstanceId: "0:0" }] }], // invalid: out of charges
        equippedSystems: [{ id: "sys_x", instanceId: "system:0", name: "System X" }],
      },
      { affordanceState: { "0:0": { uses: 1 } } },
    );
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "system:0", destroyed: true }]);
  });

  test("category flip — rolled 4-6 (system) but NO valid system → becomes mount destruction", () => {
    const wC = weapon("wpn_c", "1:0");
    const m = mech(
      {
        weapons: [wC],
        mounts: [{ type: "Main", slots: [{ weaponInstanceId: "1:0" }] }],
        equippedSystems: [{ id: "sys_x", instanceId: "system:0", name: "System X" }],
      },
      { resources: { "destroyed:system:0": 1 } }, // the only system is already destroyed
    );
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 5]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "1:0", destroyed: true }]);
  });

  test("Direct-Hit escalation — nothing valid at all (no valid mount AND no valid system), 3+ STRUCTURE → Stunned, no destroy_item", () => {
    const wA = weapon("wpn_a", "0:0", { limited: 1 });
    const m = mech(
      {
        weapons: [wA],
        mounts: [{ type: "Aux", slots: [{ weaponInstanceId: "0:0" }] }],
        equippedSystems: [{ id: "sys_x", instanceId: "system:0", name: "System X" }],
      },
      { resources: { "destroyed:system:0": 1 }, affordanceState: { "0:0": { uses: 1 } } }, // both invalid
    );
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("System Trauma");
    expect(destroyItemSteps(r.steps)).toEqual([]);
    expect(statusAdds(r.steps)).toEqual(["Stunned"]);
    expect(r.destroyed).toBe(false);
    expect(r.warnings.join(" ")).toContain("escalates to a Direct Hit");
  });

  test("Direct-Hit escalation — nothing valid at all, 1 STRUCTURE remaining → destroyed", () => {
    const wA = weapon("wpn_a", "0:0", { limited: 1 });
    const m = mech(
      {
        weapons: [wA],
        mounts: [{ type: "Aux", slots: [{ weaponInstanceId: "0:0" }] }],
      },
      { affordanceState: { "0:0": { uses: 1 } } },
    );
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 1, dice: scriptedDiceSource([3, /*cat*/ 5]) , turnOrdinal: 0 });
    expect(r.steps.find((s) => s.op === "destroy")).toMatchObject({ destroyed: true });
    expect(destroyItemSteps(r.steps)).toEqual([]);
    expect(r.destroyed).toBe(true);
  });

  test("destroy_item steps round-trip through applyResolved + invert", () => {
    const wA = weapon("wpn_a", "0:0");
    const m = mech({
      weapons: [wA],
      mounts: [{ type: "Aux", slots: [{ weaponInstanceId: "0:0" }] }],
    });
    const state = arena(m);
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    const after = applyResolved(state, r.steps);
    expect(after.combatants.M!.current.resources).toEqual({ "destroyed:0:0": 1 });
    const back = applyResolved(after, invertSteps(r.steps));
    expect(back.combatants.M!.current.resources).toBeUndefined();
  });
});

// ── NPC weapon destruction via synthetic singleton mounts ──
//
// `spawnNpc` freezes one synthetic `FrozenMount` per NPC weapon (`{ type: "npc", slots:
// [{ weaponInstanceId }] }`, cross-referencing the SAME `npc:${i}` instance id `freezeNpcWeapon`
// already mints) — this section proves the shared System Trauma engine
// correctly lights up for an npc-kind combatant carrying that structure, exactly
// as it already does for a mech.

describe("npc-gear-destruction Phase 1 — NPC weapon destruction via synthetic singleton mounts", () => {
  const destroyItemSteps = (steps: readonly { op: string }[]) =>
    steps.filter((s) => s.op === "destroy_item") as unknown as { op: "destroy_item"; target: string; key: string; destroyed: boolean }[];

  /** An NPC weapon fixture — `instanceId` mirrors `spawnNpc`'s `npc:${i}` scheme. */
  function npcWeapon(id: string, instanceId: string, over: Partial<import("@lancer-vtt/domain").WeaponProfile> = {}) {
    return {
      id,
      instanceId,
      name: id,
      damage: { count: 0, sides: 0, bonus: 3, type: "kinetic" as const },
      ap: false,
      overkill: false,
      reliable: 0,
      ...over,
    };
  }

  test("a multi-Structure NPC's weapon lands in the destroyed set (`destroyed:npc:i`) and stops participating (checkAttackWeapon + selectWeapon)", () => {
    const w0 = npcWeapon("npcf_rifle", "npc:0");
    const w1 = npcWeapon("npcf_cannon", "npc:1");
    const n = npc({
      weapons: [w0, w1],
      mounts: [
        { type: "npc", slots: [{ weaponInstanceId: "npc:0" }] },
        { type: "npc", slots: [{ weaponInstanceId: "npc:1" }] },
      ],
      maxStructure: 2,
    });
    const state = arena(n);
    // System Trauma row, category 1-3 (mount) — auto-picks the FIRST valid mount (npc:0).
    // (`npc()`'s fixture, like `mech()`'s, hardcodes combatant id `"M"` regardless of `kind`.)
    const r = resolveStructureDamage({ combatant: n, marked: 1, remainingStructure: 2, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "npc:0", destroyed: true }]);

    const after = applyResolved(state, r.steps);
    expect(after.combatants.M!.current.resources).toMatchObject({ "destroyed:npc:0": 1 });

    // Participation gate 1: `checkAttackWeapon` hard-rejects an explicit ref to the destroyed weapon.
    const gate = checkAttackWeapon({ state: after, attacker: "M", weapon: "npc:0" });
    expect(gate.ok).toBe(false);

    // Participation gate 2: `selectWeapon`'s auto-select/fallback skips the destroyed weapon and
    // falls through to the still-live sibling.
    const selected = selectWeapon(after.combatants.M!, undefined, undefined);
    expect(selected.instanceId).toBe("npc:1");

    // Participation gate 3: a SUBSEQUENT System Trauma row on the same combatant no longer offers
    // the now-destroyed mount 0 as a valid pick — the auto-pick moves on to mount 1 (npc:1).
    const n2 = after.combatants.M!;
    const r2 = resolveStructureDamage({ combatant: n2, marked: 1, remainingStructure: 1, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r2.steps)).toEqual([{ op: "destroy_item", target: "M", key: "npc:1", destroyed: true }]);
  });

  test("a maxStructure === 1 NPC still short-circuits — no structure-table roll at all", () => {
    const w0 = npcWeapon("npcf_rifle", "npc:0");
    const n = npc(
      { weapons: [w0], mounts: [{ type: "npc", slots: [{ weaponInstanceId: "npc:0" }] }], maxHp: 6, maxStructure: 1 },
      { hp: 6, structure: 1 },
    );
    const r = resolveDamageCascade({ target: n, amount: 6, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
    expect(r.destroyed).toBe(true);
    expect(r.steps.find((s) => s.op === "table_check")).toBeUndefined();
  });

  test("a weaponless, systemless multi-Structure NPC (`base.mounts: []`, no `equippedSystems`) escalates to a Direct Hit, no crash", () => {
    // Mirrors `spawnNpc`'s real output for a gearless NPC: `base.mounts` freezes to an EMPTY
    // array (never `undefined`) — the loadout-structure gate reads that PRESENCE as "loadout structure
    // IS modeled," so a genuinely empty target set reaches the RAW no-valid-target escalation
    // instead of the "model gap" warning dead-end.
    const n = npc({ mounts: [], maxStructure: 3 });
    const r = resolveStructureDamage({ combatant: n, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("System Trauma");
    expect(destroyItemSteps(r.steps)).toEqual([]);
    expect(statusAdds(r.steps)).toEqual(["Stunned"]); // Direct Hit, remainingStructure 3 → Stunned.
    expect(r.destroyed).toBe(false);
    expect(r.warnings.join(" ")).toContain("escalates to a Direct Hit");
    expect(r.warnings.join(" ")).not.toContain("SKIPPED");
  });

  test("category flip — a weapon-only NPC (no equippedSystems) rolling 4-6 (system) still destroys a weapon (flips to mount)", () => {
    const w0 = npcWeapon("npcf_rifle", "npc:0");
    const n = npc({
      weapons: [w0],
      mounts: [{ type: "npc", slots: [{ weaponInstanceId: "npc:0" }] }],
      // `equippedSystems` stays undefined here.
      maxStructure: 2,
    });
    const r = resolveStructureDamage({ combatant: n, marked: 1, remainingStructure: 2, dice: scriptedDiceSource([3, /*cat*/ 5]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "npc:0", destroyed: true }]);
  });
});

// ── NPC System destruction (`equippedSystems` freeze + granted-
// action drop) ────────────────────────────────────────────────────────────────────────────────
//
// `spawnNpc` ALSO freezes every `type === "System"` feature into `base.equippedSystems`
// (`system:${j}`, `id = featureId` — the load-bearing correlation to its granted-action composite
// ids) — this section proves the shared System Trauma engine lights up the 4-6
// (system) category for an npc-kind combatant exactly as it already does for a mech, and that the
// category-flip works in BOTH directions now that NPCs can carry both target sets. The granted-
// action-drop "teeth" (destroying the frozen system removes `enumerateActions`' granted entry) is
// proven in the companion `actionRegistry.test.ts` describe block — this
// engine-level check stays scoped to `resolveStructureDamage`'s own destroyed-set + category-flip
// behavior, not the registry.
//
// The "a Trait/Reaction/Tech feature is never offered as a System Trauma option" requirement
// (RAW core p.282) is proven at `spawnNpc`'s OWN freeze site instead
// of here (`spawn.test.ts`'s "only `type === \"System\"` features land in `base.equippedSystems`"
// test) — `resolveStructureDamage` reads only `base.equippedSystems`, so the real regression this
// property guards against (widening `spawnNpc`'s System discriminator) can only be caught where
// that discriminator lives, not by a fixture built by hand here that already only ever contains
// what a System-only freeze would produce.
describe("npc-gear-destruction Phase 2 — NPC System destruction (equippedSystems freeze + granted-action drop)", () => {
  const destroyItemSteps = (steps: readonly { op: string }[]) =>
    steps.filter((s) => s.op === "destroy_item") as unknown as { op: "destroy_item"; target: string; key: string; destroyed: boolean }[];

  test("a multi-Structure NPC's System feature lands in the destroyed set (`destroyed:system:j`) via a 4-6 System Trauma row", () => {
    const n = npc({
      equippedSystems: [{ id: "npcf_ssc_flight_system_ace", instanceId: "system:0", name: "SSC Flight System" }],
      maxStructure: 2,
    });
    // System Trauma row, category 4-6 (system) — auto-picks the FIRST valid system (system:0).
    const r = resolveStructureDamage({ combatant: n, marked: 1, remainingStructure: 2, dice: scriptedDiceSource([3, /*cat*/ 5]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "system:0", destroyed: true }]);

    const state = arena(n);
    const after = applyResolved(state, r.steps);
    expect(after.combatants.M!.current.resources).toMatchObject({ "destroyed:system:0": 1 });
  });

  test("category flip — a system-only NPC (`base.mounts: []`) rolling 1-3 (mount) still destroys a system (flips to system)", () => {
    // The mirror image of the "weapon-only NPC rolling 4-6 flips to mount" test — proves the
    // category-flip works in the OTHER direction now that an NPC can carry a real `equippedSystems`
    // target set too.
    const n = npc({
      mounts: [], // no weapons at all — `base.mounts` still present (unconditional) but empty
      equippedSystems: [{ id: "npcf_ssc_flight_system_ace", instanceId: "system:0", name: "SSC Flight System" }],
      maxStructure: 2,
    });
    const r = resolveStructureDamage({ combatant: n, marked: 1, remainingStructure: 2, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "system:0", destroyed: true }]);
  });

  test("Phase 1's tests still pass unchanged — a weapon-only NPC rolling 4-6 still flips to mount when it carries NO equippedSystems", () => {
    // Regression guard: an NPC with no System features at
    // all (`equippedSystems` stays undefined, exactly as `spawnNpc` conditionally omits it)
    // still category-flips a 4-6 roll onto its weapon.
    const w0 = { id: "npcf_rifle", instanceId: "npc:0", name: "npcf_rifle", damage: { count: 0, sides: 0, bonus: 3, type: "kinetic" as const }, ap: false, overkill: false, reliable: 0 };
    const n = npc({
      weapons: [w0],
      mounts: [{ type: "npc", slots: [{ weaponInstanceId: "npc:0" }] }],
      maxStructure: 2,
    });
    expect(n.base.equippedSystems).toBeUndefined();
    const r = resolveStructureDamage({ combatant: n, marked: 1, remainingStructure: 2, dice: scriptedDiceSource([3, /*cat*/ 5]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "npc:0", destroyed: true }]);
  });
});

// ── `destruction_immune` (`tg_indestructible`, Core p.105) ──

describe("System Trauma — tg_indestructible exclusion (`destruction_immune`, P2)", () => {
  const destroyItemSteps = (steps: readonly { op: string }[]) =>
    steps.filter((s) => s.op === "destroy_item") as unknown as { op: "destroy_item"; target: string; key: string; destroyed: boolean }[];

  function weapon(id: string, instanceId: string, over: Partial<import("@lancer-vtt/domain").WeaponProfile> = {}) {
    return {
      id,
      instanceId,
      name: id,
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
      ap: false,
      overkill: false,
      reliable: 0,
      ...over,
    };
  }

  test("mount PICK — an Indestructible weapon alone on a mount makes the mount invalid (nothing destroyable there)", () => {
    // mount 0 bears ONLY an Indestructible weapon (invalid pick); mount 1 bears a normal one.
    const wIndestructible = weapon("wpn_indestructible", "0:0", { tags: [{ id: "tg_indestructible" }] });
    const wNormal = weapon("wpn_normal", "1:0");
    const m = mech({
      weapons: [wIndestructible, wNormal],
      mounts: [
        { type: "Aux", slots: [{ weaponInstanceId: "0:0" }] },
        { type: "Main", slots: [{ weaponInstanceId: "1:0" }] },
      ],
    });
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "1:0", destroyed: true }]);
  });

  test("mount collateral BLAST RADIUS — an Indestructible weapon sharing a valid mount survives while its non-indestructible mount-mate dies", () => {
    const wNormal = weapon("wpn_a", "0:0"); // makes the mount a valid pick
    const wIndestructible = weapon("wpn_b", "0:1", { tags: [{ id: "tg_indestructible" }] });
    const m = mech({
      weapons: [wNormal, wIndestructible],
      mounts: [{ type: "Aux/Aux", slots: [{ weaponInstanceId: "0:0" }, { weaponInstanceId: "0:1" }] }],
    });
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    // ONLY the non-indestructible weapon dies — unlike an out-of-charge Limited weapon (which
    // dies as collateral), Indestructible is an absolute exemption from the whole blast radius.
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "0:0", destroyed: true }]);
  });

  test("system PICK — an Indestructible system is skipped for a destroyable one", () => {
    const wC = weapon("wpn_c", "1:0");
    const m = mech({
      weapons: [wC],
      mounts: [{ type: "Main", slots: [{ weaponInstanceId: "1:0" }] }],
      equippedSystems: [
        { id: "sys_indestructible", instanceId: "system:0", name: "Indestructible System", tags: [{ id: "tg_indestructible" }] },
        { id: "sys_y", instanceId: "system:1", name: "System Y" },
      ],
    });
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 5]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "system:1", destroyed: true }]);
  });

  test("category flip — the only system is Indestructible → falls through to mount destruction", () => {
    const wC = weapon("wpn_c", "1:0");
    const m = mech({
      weapons: [wC],
      mounts: [{ type: "Main", slots: [{ weaponInstanceId: "1:0" }] }],
      equippedSystems: [{ id: "sys_indestructible", instanceId: "system:0", name: "Indestructible System", tags: [{ id: "tg_indestructible" }] }],
    });
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 5]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "1:0", destroyed: true }]);
  });
});

// ── interactive "of your choice" ──────────────────────────────────────────────────────────────

describe("System Trauma — interactive needs_decision choice (Phase 4)", () => {
  const destroyItemSteps = (steps: readonly { op: string }[]) =>
    steps.filter((s) => s.op === "destroy_item") as unknown as { op: "destroy_item"; target: string; key: string; destroyed: boolean }[];

  function weapon(id: string, instanceId: string, over: Partial<import("@lancer-vtt/domain").WeaponProfile> = {}) {
    return {
      id,
      instanceId,
      name: id,
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
      ap: false,
      overkill: false,
      reliable: 0,
      ...over,
    };
  }

  test("mount branch, interactive + unrecorded → throws NeedsDecisionSignal keyed on the structure value, options = every valid mount", () => {
    const wA = weapon("wpn_a", "0:0");
    const wB = weapon("wpn_b", "1:0");
    const m = mech({
      weapons: [wA, wB],
      mounts: [
        { type: "Aux", slots: [{ weaponInstanceId: "0:0" }] },
        { type: "Aux", slots: [{ weaponInstanceId: "1:0" }] },
      ],
    });
    let thrown: unknown;
    try {
      resolveStructureDamage({
        combatant: m,
        marked: 1,
        remainingStructure: 3,
        dice: scriptedDiceSource([3, /*cat*/ 2]),
        interactive: true, turnOrdinal: 0, });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    const sig = thrown as NeedsDecisionSignal;
    expect(sig.promptId).toBe(systemTraumaPromptId("M", 3));
    expect(sig.who).toBe("M");
    expect(sig.options.map((o) => o.id)).toEqual(["mount:0", "mount:1"]);
  });

  test("mount branch — a recorded choice destroys the CHOSEN mount, not the deterministic (first-by-index) default", () => {
    const wA = weapon("wpn_a", "0:0");
    const wB = weapon("wpn_b", "1:0");
    const m = mech({
      weapons: [wA, wB],
      mounts: [
        { type: "Aux", slots: [{ weaponInstanceId: "0:0" }] },
        { type: "Aux", slots: [{ weaponInstanceId: "1:0" }] },
      ],
    });
    const promptId = systemTraumaPromptId("M", 3);
    // The deterministic auto-pick would take mount:0 (wA) — the recorded answer picks mount:1 (wB) instead.
    const r = resolveStructureDamage({
      combatant: m,
      marked: 1,
      remainingStructure: 3,
      dice: scriptedDiceSource([3, /*cat*/ 2]),
      interactive: true,
      choices: { [promptId]: "mount:1" }, turnOrdinal: 0, });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "1:0", destroyed: true }]);
  });

  test("system branch — interactive + unrecorded throws; a recorded choice destroys the CHOSEN system, not the default", () => {
    const wC = weapon("wpn_c", "1:0");
    const m = mech({
      weapons: [wC],
      mounts: [{ type: "Main", slots: [{ weaponInstanceId: "1:0" }] }],
      equippedSystems: [
        { id: "sys_x", instanceId: "system:0", name: "System X" },
        { id: "sys_y", instanceId: "system:1", name: "System Y" },
      ],
    });
    const promptId = systemTraumaPromptId("M", 3);
    let thrown: unknown;
    try {
      resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 5]), interactive: true , turnOrdinal: 0 });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    const sig = thrown as NeedsDecisionSignal;
    expect(sig.promptId).toBe(promptId);
    expect(sig.options).toEqual([
      { id: "system:0", label: "System X" },
      { id: "system:1", label: "System Y" },
    ]);

    // The deterministic default would destroy System X (first valid by index) — the recorded
    // choice picks System Y instead, proving the CHOICE is honored.
    const r = resolveStructureDamage({
      combatant: m,
      marked: 1,
      remainingStructure: 3,
      dice: scriptedDiceSource([3, /*cat*/ 5]),
      interactive: true,
      choices: { [promptId]: "system:1" }, turnOrdinal: 0, });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "system:1", destroyed: true }]);
  });

  test("a recorded choice for a now-invalid option falls back to the deterministic pick (mirrors Brace's own recorded-answer validation)", () => {
    const wA = weapon("wpn_a", "0:0");
    const wB = weapon("wpn_b", "1:0");
    const m = mech({
      weapons: [wA, wB],
      mounts: [
        { type: "Aux", slots: [{ weaponInstanceId: "0:0" }] },
        { type: "Aux", slots: [{ weaponInstanceId: "1:0" }] },
      ],
    });
    const promptId = systemTraumaPromptId("M", 3);
    // "mount:5" doesn't exist among the current valid options — non-interactive falls back to
    // the deterministic first-valid-by-index pick (mount:0 / wA) rather than crashing.
    const r = resolveStructureDamage({
      combatant: m,
      marked: 1,
      remainingStructure: 3,
      dice: scriptedDiceSource([3, /*cat*/ 2]),
      interactive: false,
      choices: { [promptId]: "mount:5" }, turnOrdinal: 0, });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "0:0", destroyed: true }]);
  });

  test("an invalid recorded choice in INTERACTIVE mode re-prompts (throws again) rather than silently falling back", () => {
    const wA = weapon("wpn_a", "0:0");
    const m = mech({ weapons: [wA], mounts: [{ type: "Aux", slots: [{ weaponInstanceId: "0:0" }] }] });
    const promptId = systemTraumaPromptId("M", 3);
    let thrown: unknown;
    try {
      resolveStructureDamage({
        combatant: m,
        marked: 1,
        remainingStructure: 3,
        dice: scriptedDiceSource([3, /*cat*/ 2]),
        interactive: true,
        choices: { [promptId]: "mount:99" }, // not among the current options
        turnOrdinal: 0,
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
  });

  test("no `interactive`/`choices` at all → the Phase 2 deterministic auto-pick is unchanged (the permanent fallback leg)", () => {
    const wA = weapon("wpn_a", "0:0");
    const wB = weapon("wpn_b", "1:0");
    const m = mech({
      weapons: [wA, wB],
      mounts: [
        { type: "Aux", slots: [{ weaponInstanceId: "0:0" }] },
        { type: "Aux", slots: [{ weaponInstanceId: "1:0" }] },
      ],
    });
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /*cat*/ 2]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "0:0", destroyed: true }]);
  });

  test("multi-row big hit: a hit blowing through TWO structure points sequences TWO prompts with distinct stable promptIds keyed on remainingStructure; the valid set shrinks correctly across rows", () => {
    // 5 HP / 3 structure mech, three single-weapon mounts. A 10-damage hit zeroes HP twice in one
    // cascade → two System Trauma rows (remainingStructure 2, then 1). Dice: row1 = [face 3, cat 2]
    // (mount, marked=1); row2 = [face 3, face 4, cat 2] (mount, marked=2, lowest 3).
    const wA = weapon("wpn_a", "0:0");
    const wB = weapon("wpn_b", "1:0");
    const wC = weapon("wpn_c", "2:0");
    const m = mech(
      {
        maxHp: 5,
        maxStructure: 3,
        weapons: [wA, wB, wC],
        mounts: [
          { type: "Aux", slots: [{ weaponInstanceId: "0:0" }] },
          { type: "Aux", slots: [{ weaponInstanceId: "1:0" }] },
          { type: "Aux", slots: [{ weaponInstanceId: "2:0" }] },
        ],
      },
      { hp: 5, structure: 3 },
    );
    const dice = [3, 2, 3, 4, 2];

    // ── round 1: no choices recorded → row 1 (remainingStructure=2) prompts ──
    let thrown: unknown;
    try {
      resolveDamageCascade({ target: m, amount: 10, dice: scriptedDiceSource(dice), interactive: true , turnOrdinal: 0 });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    let sig = thrown as NeedsDecisionSignal;
    const row1PromptId = systemTraumaPromptId("M", 2);
    expect(sig.promptId).toBe(row1PromptId);
    expect(sig.options.map((o) => o.id)).toEqual(["mount:0", "mount:1", "mount:2"]);

    // ── round 2: row 1 answered (choose mount:1, NOT the deterministic mount:0) — replays the
    // SAME dice from the top (iterate-pure) and now reaches row 2 (remainingStructure=1) ──
    thrown = undefined;
    try {
      resolveDamageCascade({
        target: m,
        amount: 10,
        dice: scriptedDiceSource(dice),
        interactive: true,
        choices: { [row1PromptId]: "mount:1" }, turnOrdinal: 0, });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    sig = thrown as NeedsDecisionSignal;
    const row2PromptId = systemTraumaPromptId("M", 1);
    expect(row2PromptId).not.toBe(row1PromptId); // distinct stable ids, keyed on the structure value
    expect(sig.promptId).toBe(row2PromptId);
    // mount:1's weapon was destroyed by row 1's choice — row 2's valid set has SHRUNK: mount:1 is gone.
    expect(sig.options.map((o) => o.id)).toEqual(["mount:0", "mount:2"]);

    // ── round 3: both answered (row 2 picks mount:2, NOT the deterministic mount:0) → completes ──
    const r = resolveDamageCascade({
      target: m,
      amount: 10,
      dice: scriptedDiceSource(dice),
      interactive: true,
      choices: { [row1PromptId]: "mount:1", [row2PromptId]: "mount:2" }, turnOrdinal: 0, });
    expect(destroyItemSteps(r.steps).map((s) => s.key).sort()).toEqual(["1:0", "2:0"]);
    expect(r.destroyed).toBe(false);
    // The SAME promptId scheme is stable regardless of when it's computed — re-derive independently.
    expect(row1PromptId).toBe("system_trauma:M:2");
    expect(row2PromptId).toBe("system_trauma:M:1");
  });
});

// ── the driving cascades ───────────────────────────────────────────────────────────

describe("A3 structure cascade — rulebook worked example", () => {
  test("15 HP, 3 STRUCTURE, 20 damage → 2 STRUCTURE, 10 HP (Glancing Blow survives)", () => {
    // The rulebook example: take 15 (to 0 HP), structure check (take 1 → 2 STRUCTURE),
    // reset HP to full (15), take the excess 5 → 10 HP. Roll a 6 → Glancing Blow (survive).
    const m = mech({ maxHp: 15, maxStructure: 3 }, { hp: 15, structure: 3 });
    const state = arena(m);
    const r = resolveDamageCascade({ target: m, amount: 20, dice: scriptedDiceSource([/*struct check 2d6*/ 6, 6]) , turnOrdinal: 0 });
    const after = applyResolved(state, r.steps);
    expect(after.combatants.M!.current.structure).toBe(2);
    expect(after.combatants.M!.current.hp).toBe(10);
    expect(r.destroyed).toBe(false);
  });

  test("a hit that doesn't reach 0 HP is plain HP damage (no structure check)", () => {
    const m = mech({}, { hp: 20 });
    const r = resolveDamageCascade({ target: m, amount: 7, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
    expect(r.steps.find((s) => s.op === "table_check")).toBeUndefined();
    expect(r.steps).toEqual([{ op: "hp_delta", target: "M", delta: -7 }]);
  });

  test("no structure track → plain clamped HP damage, no check", () => {
    const m = mech({ maxStructure: undefined }, { hp: 5, structure: undefined });
    const r = resolveDamageCascade({ target: m, amount: 999, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
    expect(r.steps).toEqual([{ op: "hp_delta", target: "M", delta: -5 }]);
    expect(r.destroyed).toBe(false);
  });

  // ── kind-gated
  // 0-HP ⇒ destroy in the null-structure branch. A pilot is ALSO null-structure —
  // the gate must not regress its "merely down at 0 HP" behavior.
  describe("kind-gated destroy at 0 HP (null-structure branch)", () => {
    test("an object at 0 HP is destroyed outright — no structure cascade to fall back on", () => {
      const obj: Combatant = {
        ...mech({ maxStructure: undefined, maxStress: undefined, destructionOutcome: "destroyOutright", allegiance: "npc" }, { hp: 10, structure: undefined, stress: undefined }),
        kind: "object",
      };
      const r = resolveDamageCascade({ target: obj, amount: 10, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
      expect(r.steps).toEqual([
        { op: "hp_delta", target: "M", delta: -10 },
        { op: "destroy", target: "M", destroyed: true },
      ]);
      expect(r.destroyed).toBe(true);
    });

    test("a deployable at 0 HP is ALSO destroyed outright (object's behavioral twin)", () => {
      const dep: Combatant = { ...mech({ maxStructure: undefined, destructionOutcome: "destroyOutright", allegiance: "npc" }, { hp: 10 }), kind: "deployable" };
      const r = resolveDamageCascade({ target: dep, amount: 10, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
      expect(r.steps.some((s) => s.op === "destroy" && s.destroyed)).toBe(true);
      expect(r.destroyed).toBe(true);
    });

    test("an object reduced to 0 HP by OVERKILL damage (amount > current HP) still destroys, floored at 0", () => {
      const obj: Combatant = { ...mech({ maxStructure: undefined, destructionOutcome: "destroyOutright", allegiance: "npc" }, { hp: 4 }), kind: "object" };
      const r = resolveDamageCascade({ target: obj, amount: 999, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
      expect(r.steps).toEqual([
        { op: "hp_delta", target: "M", delta: -4 },
        { op: "destroy", target: "M", destroyed: true },
      ]);
      expect(r.destroyed).toBe(true);
    });

    test("an object hit for less than its remaining HP is NOT destroyed (partial hit, armor-mitigation-adjacent damage already applied upstream)", () => {
      const obj: Combatant = { ...mech({ maxStructure: undefined, destructionOutcome: "destroyOutright", allegiance: "npc" }, { hp: 10 }), kind: "object" };
      const r = resolveDamageCascade({ target: obj, amount: 4, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
      expect(r.steps).toEqual([{ op: "hp_delta", target: "M", delta: -4 }]);
      expect(r.destroyed).toBe(false);
    });

    // RAW "if a Drone reaches 0 HP,
    // it is destroyed" — joins the outright-destroy branch alongside object/deployable,
    // deliberately NOT the pilot's Down-and-Out path just below.
    test("a DRONE at 0 HP is destroyed outright — the object/deployable treatment, NOT the pilot's Down-and-Out path", () => {
      const drone: Combatant = {
        ...mech({ maxStructure: undefined, maxStress: undefined, destructionOutcome: "destroyOutright", allegiance: "npc" }, { hp: 5, structure: undefined, stress: undefined }),
        kind: "drone",
      };
      const r = resolveDamageCascade({ target: drone, amount: 5, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
      expect(r.steps).toEqual([
        { op: "hp_delta", target: "M", delta: -5 },
        { op: "destroy", target: "M", destroyed: true },
      ]);
      expect(r.destroyed).toBe(true);
    });

    test("a PILOT (also null-structure) at 0 HP goes Down and Out, not destroyed — the gate does not regress non-object kinds into an outright kill (pilots-on-foot-combat Phase 3.2, D9.7)", () => {
      const pilot: Combatant = { ...mech({ maxStructure: undefined, destructionOutcome: "downAndOut", allegiance: "pc" }, { hp: 5 }), kind: "pilot" };
      const r = resolveDamageCascade({ target: pilot, amount: 5, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
      expect(r.steps).toEqual([
        { op: "hp_delta", target: "M", delta: -5 },
        { op: "status_add", target: "M", status: "Down and Out", expiry: { kind: "until_removed" } },
      ]);
      expect(r.destroyed).toBe(false);
    });

    test("a PILOT already Down and Out who takes FURTHER damage dies outright — destroy + a Dead marker (D9.7)", () => {
      const pilot: Combatant = {
        ...mech({ maxStructure: undefined, destructionOutcome: "downAndOut", allegiance: "pc" }, { hp: 0 }),
        kind: "pilot",
        statuses: [{ name: "Down and Out", expiry: { kind: "until_removed" } }],
      };
      const r = resolveDamageCascade({ target: pilot, amount: 3, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
      // Already at 0 HP, so the hp_delta is a no-op (delta 0) and is dropped — only the
      // destroy + Dead steps fire.
      expect(r.steps).toEqual([
        { op: "destroy", target: "M", destroyed: true },
        { op: "status_add", target: "M", status: "Dead", expiry: { kind: "scene" } },
      ]);
      expect(r.destroyed).toBe(true);
    });

    test("a PILOT already Down and Out who is hit again WHILE still above 0 (unlikely but not impossible — e.g. a partial heal then reduced back down elsewhere) still dies: any further hit that leaves it at <=0 kills it", () => {
      const pilot: Combatant = {
        ...mech({ maxStructure: undefined, destructionOutcome: "downAndOut", allegiance: "pc" }, { hp: 5 }),
        kind: "pilot",
        statuses: [{ name: "Down and Out", expiry: { kind: "until_removed" } }],
      };
      const r = resolveDamageCascade({ target: pilot, amount: 5, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
      expect(r.steps).toEqual([
        { op: "hp_delta", target: "M", delta: -5 },
        { op: "destroy", target: "M", destroyed: true },
        { op: "status_add", target: "M", status: "Dead", expiry: { kind: "scene" } },
      ]);
      expect(r.destroyed).toBe(true);
    });
  });

  test("cascade steps round-trip + invert", () => {
    const m = mech({ maxHp: 15, maxStructure: 3 }, { hp: 15, structure: 3 });
    const state = arena(m);
    const r = resolveDamageCascade({ target: m, amount: 20, dice: scriptedDiceSource([6, 6]) , turnOrdinal: 0 });
    const after = applyResolved(state, r.steps);
    const back = applyResolved(after, invertSteps(r.steps));
    expect(back.combatants.M!.current.hp).toBe(15);
    expect(back.combatants.M!.current.structure).toBe(3);
  });

  test("a low-HP overflow (System Trauma) emits a structure_delta(-1) and a NET-POSITIVE hp swing — the presentation trap", () => {
    // The domain reality the combat-float fix (presentationDirector `attackFloat`/`compileResolution`)
    // is built on: a mech at 3/20 HP taking only 5 damage drops to 0, loses a Structure, then RESETS
    // to full (20) and re-takes the 2 excess → 18 HP. The emitted hp_deltas are -3, +20, -2 → they SUM
    // to +15. A float derived from that net HP swing renders a bogus "+15 heal" for what is a damaging
    // hit. The event/step list carries the two truths the float must use instead: an explicit
    // structure_delta(-1) (the "structure lost" signal) and — upstream in resolve/damageApply.ts — the `damage`
    // step's post-mitigation `final` (the real damage applied). System Trauma (lowest 2-4) is the pure
    // case: no status/save/destroy step, so nothing else breaks the run around the reset hp_delta.
    const m = mech({}, { hp: 3, structure: 4 }); // 3/20 HP, 4 structure
    const state = arena(m);
    const r = resolveDamageCascade({ target: m, amount: 5, dice: scriptedDiceSource([/*struct pool 1d6*/ 3, /*trauma category 1d6*/ 3]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("System Trauma");
    expect(statusAdds(r.steps)).toEqual([]); // no status → nothing to break the run around the reset
    // The structure-lost signal is present exactly once.
    const structureDeltas = r.steps.filter((s) => s.op === "structure_delta") as { delta: number }[];
    expect(structureDeltas).toEqual([{ op: "structure_delta", target: "M", delta: -1 }] as unknown as { delta: number }[]);
    // The hp_delta sequence sums net-POSITIVE — the trap a diff-based float would show as a heal.
    const hpSum = r.steps.filter((s) => s.op === "hp_delta").reduce((a, s) => a + (s as { delta: number }).delta, 0);
    expect(hpSum).toBe(15);
    expect(hpSum).toBeGreaterThan(0);
    // The cascade lands correctly regardless: 3 structure left, 18 HP.
    const after = applyResolved(state, r.steps);
    expect(after.combatants.M!.current.structure).toBe(3);
    expect(after.combatants.M!.current.hp).toBe(18);
    expect(r.destroyed).toBe(false);
  });
});

describe("A3 heat cascade — rulebook overheating drive", () => {
  test("heat over the cap → 1 stress, overheating check, heat cleared, excess re-taken", () => {
    // heatcap 6, at heat 4, gain 5 → exceeds cap. Fill to 6 (gain 2), take 1 stress,
    // overheating check (roll 5 → Emergency Shunt/Impaired), clear heat to 0, re-take the
    // 3 over-cap → heat 3.
    const m = mech({ maxHeat: 6, maxStress: 4 }, { heat: 4, stress: 4 });
    const state = arena(m);
    const r = resolveHeatCascade({ target: m, amount: 5, dice: scriptedDiceSource([/*overheat 1d6*/ 5]), turnOrdinal: 0 });
    const after = applyResolved(state, r.steps);
    expect(after.combatants.M!.current.stress).toBe(3);
    expect(after.combatants.M!.current.heat).toBe(3);
    expect(statusAdds(r.steps)).toEqual(["Impaired"]);
  });

  test("heat that stays under the cap is a plain heat gain", () => {
    const m = mech({ maxHeat: 6 }, { heat: 1 });
    const r = resolveHeatCascade({ target: m, amount: 2, dice: scriptedDiceSource([]), turnOrdinal: 0 });
    expect(r.steps).toEqual([{ op: "heat_delta", target: "M", delta: 2 }]);
  });

  test("no stress track → plain clamped heat gain, no overheating check", () => {
    const m = mech({ maxHeat: 6, maxStress: undefined }, { heat: 4, stress: undefined });
    const r = resolveHeatCascade({ target: m, amount: 10, dice: scriptedDiceSource([]), turnOrdinal: 0 });
    expect(r.steps).toEqual([{ op: "heat_delta", target: "M", delta: 2 }]); // clamps to cap 6.
  });
});

// ── streamlined NPC cascade branches ───────────────────────────────────────────────

describe("A3/npc-turn-control — NPC 1-Structure short-circuit (decision #5)", () => {
  test("1-structure NPC destroyed at 0 HP — NO structure-table witness", () => {
    const n = npc({ maxHp: 6, maxStructure: 1 }, { hp: 6, structure: 1 });
    const state = arena(n);
    // No dice consumed at all — the short-circuit never rolls the table.
    const r = resolveDamageCascade({ target: n, amount: 6, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
    expect(r.destroyed).toBe(true);
    expect(r.steps.find((s) => s.op === "table_check")).toBeUndefined();
    expect(r.steps.some((s) => s.op === "destroy")).toBe(true);
    const after = applyResolved(state, r.steps);
    expect(after.combatants[n.id]!.current.hp).toBe(0);
  });

  test("a hit that doesn't reach 0 HP on a 1-structure NPC is plain HP damage (no destroy)", () => {
    const n = npc({ maxHp: 6, maxStructure: 1 }, { hp: 6, structure: 1 });
    const r = resolveDamageCascade({ target: n, amount: 3, dice: scriptedDiceSource([]) , turnOrdinal: 0 });
    expect(r.destroyed).toBe(false);
    expect(r.steps.find((s) => s.op === "destroy")).toBeUndefined();
  });

  test("an extra-Structure NPC (maxStructure > 1) still rolls the standard table", () => {
    const n = npc({ maxHp: 10, maxStructure: 2 }, { hp: 10, structure: 2 });
    const state = arena(n);
    const r = resolveDamageCascade({ target: n, amount: 10, dice: scriptedDiceSource([/*struct check*/ 6]) , turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("Glancing Blow");
    expect(r.destroyed).toBe(false);
    const after = applyResolved(state, r.steps);
    expect(after.combatants[n.id]!.current.structure).toBe(1);
  });
});

describe("A3/npc-turn-control — NPC Heat Cap → 1 Stress (decision #4)", () => {
  test("maxStress === 1: heat exceeds cap → EXPOSED, NOT the overheating table", () => {
    const n = npc({ maxHeat: 6, maxStress: 1 }, { heat: 4, stress: 1 });
    const state = arena(n);
    // Only the heat gain consumes dice — no overheating-table roll is ever drawn.
    const r = resolveHeatCascade({ target: n, amount: 5, dice: scriptedDiceSource([]), turnOrdinal: 0 });
    expect(statusAdds(r.steps)).toEqual(["Exposed"]);
    expect(r.steps.find((s) => s.op === "table_check")).toBeUndefined();
    const after = applyResolved(state, r.steps);
    expect(after.combatants[n.id]!.current.stress).toBe(0);
    expect(after.combatants[n.id]!.current.heat).toBe(3); // cleared, then the 3 over-cap re-taken.
    expect(after.combatants[n.id]!.statuses.some((s) => s.name === "Exposed")).toBe(true);
  });

  test("an extra-Stress NPC (maxStress > 1) still rolls the standard overheating table", () => {
    const n = npc({ maxHeat: 6, maxStress: 4 }, { heat: 4, stress: 4 });
    const r = resolveHeatCascade({ target: n, amount: 5, dice: scriptedDiceSource([/*overheat*/ 5]), turnOrdinal: 0 });
    expect(tableStep(r.steps).row).toBe("Emergency Shunt");
    expect(statusAdds(r.steps)).toEqual(["Impaired"]);
  });

  test("heat that stays under the cap on a maxStress===1 NPC is a plain heat gain (no Exposed)", () => {
    const n = npc({ maxHeat: 6, maxStress: 1 }, { heat: 1, stress: 1 });
    const r = resolveHeatCascade({ target: n, amount: 2, dice: scriptedDiceSource([]), turnOrdinal: 0 });
    expect(r.steps).toEqual([{ op: "heat_delta", target: "M", delta: 2 }]);
    expect(statusAdds(r.steps)).toEqual([]);
  });
});

describe("A3/npc-turn-control — heat as Energy damage for a no-Heat-Cap NPC (decision #4, Biological)", () => {
  test("resolveHeatCascade on a heatless NPC (maxHeat omitted) converts to Energy damage (armor-mitigated)", () => {
    const n = npc({ maxHeat: undefined, maxStress: undefined, armor: 1, maxStructure: 1 }, { hp: 6, structure: 1 });
    const state = arena(n);
    const r = resolveHeatCascade({ target: n, amount: 3, dice: scriptedDiceSource([]), turnOrdinal: 0 });
    const damage = r.steps.find((s) => s.op === "damage");
    expect(damage).toMatchObject({ op: "damage", dtype: "energy", preMitigation: 3, armor: 1, final: 2 });
    const after = applyResolved(state, r.steps);
    expect(after.combatants[n.id]!.current.hp).toBe(4); // 6 - 2 (armor-mitigated).
  });

  test("heat-as-damage that drops a 1-structure NPC to 0 HP destroys it (no structure-table roll)", () => {
    const n = npc({ maxHeat: undefined, maxStress: undefined, armor: 0, maxHp: 3, maxStructure: 1 }, { hp: 3, structure: 1 });
    const state = arena(n);
    const r = heatAsEnergyDamage({ target: n, amount: 3, dice: scriptedDiceSource([]), turnOrdinal: 0 });
    expect(r.destroyed).toBe(true);
    expect(r.steps.find((s) => s.op === "table_check")).toBeUndefined();
    const after = applyResolved(state, r.steps);
    expect(after.combatants[n.id]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
  });

  test("0 heat is a clean no-op; already-armored-out heat records only its witness", () => {
    const n = npc({ maxHeat: undefined, armor: 5 });
    expect(heatAsEnergyDamage({ target: n, amount: 0, dice: scriptedDiceSource([]), turnOrdinal: 0 }).steps).toEqual([]);
    // Armor 5 eats it all: the energy packet's witness (BC-070) and nothing else.
    expect(heatAsEnergyDamage({ target: n, amount: 3, dice: scriptedDiceSource([]), turnOrdinal: 0 }).steps).toEqual([
      { op: "damage", dtype: "energy", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 5, resisted: false, final: 0, crit: false, target: n.id },
    ]);
  });
});

// ── the cascade check (RAW Core p.71) ──────────────────────────────────────────────
//
// "[rules text omitted] [rules text omitted]
//  NHP cascades." Ridden inside `resolveOverheating`/`resolveStructureDamage`
// themselves — every fixture below spawns the AI carrier as a REAL equipped SYSTEM
// (`equippedSystems`), never a `pilotEffectIds` injection (a fixture-injected clear would be a
// FALSE clear — carrier-reachability discipline applies here too, see the colocated
// `packs/core-rulebook/entries/tags/ai.test.ts`).

const cascadeChecks = (steps: readonly { op: string }[]) =>
  steps.filter((s) => s.op === "ai_cascade_check") as unknown as { op: "ai_cascade_check"; target: string; d20: number; cascaded: boolean }[];

/** An equipped system carrying `tg_ai` (a genuine NHP/AI carrier) — optionally also `tg_no_cascade`. */
function aiSystem(over: { noCascade?: boolean; id?: string; instanceId?: string } = {}) {
  const tags: { id: string }[] = [{ id: "tg_ai" }];
  if (over.noCascade) tags.push({ id: "tg_no_cascade" });
  return { id: over.id ?? "sys_ai", instanceId: over.instanceId ?? "system:0", name: "NHP", tags };
}

describe("ai-cascade-subsystem P1 — cascade check rides Overheating/Structure Damage", () => {
  test("Overheating: an AI-carrying mech rolls 1d20; a natural 1 lands Cascading + the witness", () => {
    const m = mech({ equippedSystems: [aiSystem()] });
    // Overheating dice: 1 d6 (marked=1, lowest 5 → Emergency Shunt) then the cascade d20 = 1.
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5, 1]) , turnOrdinal: 0 });
    const checks = cascadeChecks(r.steps);
    expect(checks).toEqual([{ op: "ai_cascade_check", target: "M", d20: 1, cascaded: true }]);
    expect(statusAdds(r.steps)).toEqual(["Impaired", "Cascading"]);
    const added = r.steps.find((s) => s.op === "status_add" && s.status === "Cascading");
    expect(added).toMatchObject({ op: "status_add", target: "M", status: "Cascading", expiry: { kind: "until_removed" } });
  });

  test("Overheating: a non-1 cascade roll witnesses the check but lands NO Cascading", () => {
    const m = mech({ equippedSystems: [aiSystem()] });
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5, 14]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([{ op: "ai_cascade_check", target: "M", d20: 14, cascaded: false }]);
    expect(statusAdds(r.steps)).toEqual(["Impaired"]);
  });

  test("Structure Damage: an AI-carrying mech's natural-1 cascade roll lands Cascading alongside the row", () => {
    const m = mech({ equippedSystems: [aiSystem()] });
    // Structure dice: 1 d6 (marked=1, lowest 6 → Glancing Blow) then the cascade d20 = 1.
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([6, 1]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([{ op: "ai_cascade_check", target: "M", d20: 1, cascaded: true }]);
    expect(statusAdds(r.steps)).toEqual(["Impaired", "Cascading"]);
  });

  test("Structure Damage: a non-1 cascade roll leaves the row's own consequence untouched, no Cascading", () => {
    const m = mech({ equippedSystems: [aiSystem()] });
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([6, 9]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([{ op: "ai_cascade_check", target: "M", d20: 9, cascaded: false }]);
    expect(statusAdds(r.steps)).toEqual(["Impaired"]);
  });

  test("No-Cascade exemption: a system carrying BOTH tg_ai and tg_no_cascade never rolls, even forced toward a 1", () => {
    const m = mech({ equippedSystems: [aiSystem({ noCascade: true })] });
    // Only the table's own d6 is drawn — no cascade d20 is drawn at all (the scripted source
    // would throw if it were: this array supplies exactly one value).
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([]);
    expect(statusAdds(r.steps)).toEqual(["Impaired"]);
  });

  test("Comp/con-style exemption: a comp/con-class assistant unit (tg_ai + tg_no_cascade, per its retired entry file's notes 'not true NHPs and thus cannot enter cascade') never rolls", () => {
    const m = mech({
      equippedSystems: [aiSystem({ noCascade: true, id: "ms_comp_con_class_assistant_unit", instanceId: "system:0", })],
    });
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([6]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([]);
    expect(statusAdds(r.steps)).toEqual(["Impaired"]);
  });

  test("a mech with a genuine (non-exempt) AI system ALONGSIDE a self-exempt comp/con still rolls — the comp/con contributes no risk but doesn't cancel the real NHP's", () => {
    const m = mech({
      equippedSystems: [
        aiSystem({ id: "ms_comp_con_class_assistant_unit", instanceId: "system:0", noCascade: true }),
        aiSystem({ id: "sys_real_nhp", instanceId: "system:1" }),
      ],
    });
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5, 1]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([{ op: "ai_cascade_check", target: "M", d20: 1, cascaded: true }]);
  });

  test("no AI system at all: no cascade roll, no witness, regardless of the table row", () => {
    const m = mech(); // no equippedSystems
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([]);
    expect(r.steps.find((s) => s.op === "ai_cascade_check")).toBeUndefined();
  });

  test("RAW precision — one cascade roll per structure/overheat CHECK EVENT, not per hit: a multi-structure-marking hit rolls exactly once per System Trauma check", () => {
    const m = mech({ maxHp: 5, maxStructure: 4, equippedSystems: [aiSystem()] }, { hp: 5, structure: 4 });
    const state = arena(m);
    // Two check events inside ONE resolveDamageCascade call (a big hit blows through 2
    // structure points): check 1 (marked=1, d6=6 Glancing Blow) + its cascade d20=15 (no
    // cascade); check 2 (marked=2, d6s=[5,6] Glancing Blow) + its cascade d20=20 (no cascade).
    const r = resolveDamageCascade({ target: m, amount: 10, dice: scriptedDiceSource([6, 15, 5, 6, 20]) , turnOrdinal: 0 });
    expect(r.destroyed).toBe(false);
    const tableChecks = r.steps.filter((s) => s.op === "table_check");
    expect(tableChecks.length).toBe(2); // sanity: this really is a 2-check-event hit.
    expect(cascadeChecks(r.steps).length).toBe(2);
    expect(cascadeChecks(r.steps).map((c) => c.d20)).toEqual([15, 20]);
    const after = applyResolved(state, r.steps);
    expect(after.combatants[m.id]!.current.structure).toBe(2);
  });
});
