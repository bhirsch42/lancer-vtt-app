/**
 * The `deploy_mine` atom, interpreter-level.
 * Mirrors `interpret.deployObject.test.ts`'s shape exactly (a real `interpretEffect`
 * call against a synthetic overlay fixture, never a pack entry). Proves the atom
 * produces a REAL mine `Combatant` — carrying `mineProfile`, `concealed`, unarmed at
 * deploy when the deployer is mid-turn — not merely that a step was emitted, and that
 * it reaches `spawnMine` (not a bespoke builder), which is what makes the dice-damage
 * union (`SpawnMineArgs.damage`/`MineProfile.damage`) reachable end-to-end.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import type { Cell, Combatant, EncounterState, SpawnObjectStep } from "@lancer-vtt/domain";
import { applyEncounter, emptyEncounter, squareCell } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { interpretEffect, type EffectContext } from "./interpret";
import type { DeployMineAtom } from "./atoms";

const ACTOR = "gm";

function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 12, ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function placed(c: Combatant, pos: Combatant["pos"]): Combatant {
  return { ...c, pos };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

// Fixed at 12 (Everest-shaped `saveTarget`) — the "`near` generalizes past self" test below
// builds its own literal `EffectContext` when it needs anything different.
const DEFAULT_SAVE_DC = 12;

function ctx(state: EncounterState, self: string, sites?: Cell[]): EffectContext {
  return {
    state,
    actors: { self, attacker: self, target: self },
    dice: scriptedDiceSource([]),
    defaultSaveDc: DEFAULT_SAVE_DC,
    ...(sites ? { sites } : {}),
  };
}

// HEX Charges' Explosive Mine: Burst 1, 2d6 explosive, Agility save, half on a pass —
// the corroborated `2d6`, NOT `lancer-data`'s suspected-typo `3d6`.
const HEX_MINE: DeployMineAtom = {
  op: "deploy_mine",
  name: "Explosive Mine",
  burstRadius: 1,
  damage: { count: 2, sides: 6 },
  damageType: "explosive",
  saveAxis: "agility",
  groupId: "hex_mine",
};

function spawnSteps(r: ReturnType<typeof interpretEffect>): SpawnObjectStep[] {
  return r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
}

describe("deploy_mine — content-driven deploy onto the existing spawnMine helper", () => {
  test("mints a REAL mine combatant via spawnMine — mineProfile, concealed, unarmed at deploy (deployer mid-turn)", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const r = interpretEffect([HEX_MINE], ctx(state, "A", [squareCell(1, 0)]));
    const spawned = spawnSteps(r);
    expect(spawned).toHaveLength(1);
    const mine = spawned[0]!.combatant;
    // Deterministic id, mirroring `deploy_object`'s `${near}:${groupId}` convention.
    expect(mine.id).toBe("A:hex_mine");
    expect(mine.kind).toBe("deployable");
    expect(mine.pos).toEqual(squareCell(1, 0));
    // A REAL mine, not merely a spawn_object step: carries `concealed` + `mineProfile`.
    expect(mine.concealed).toBe(true);
    expect(mine.mineProfile).toBeDefined();
    // The dice spec reaches `mineProfile.damage` unrolled THROUGH spawnMine — no roll
    // happens at deploy time (only at detonation).
    expect(mine.mineProfile?.damage).toEqual({ count: 2, sides: 6 });
    expect(mine.mineProfile?.burstRadius).toBe(1);
    expect(mine.mineProfile?.damageType).toBe("explosive");
    expect(mine.mineProfile?.saveAxis).toBe("agility");
    // saveDc is NOT authored on the atom — it's ctx.defaultSaveDc (the deployer's own
    // frozen base.saveTarget, resolveActivate-supplied).
    expect(mine.mineProfile?.saveDc).toBe(12);
    // `deployedBy` set (a live deployer, mid-turn) ⇒ arms LATER at that combatant's own
    // turn-end, not immediately — "unarmed at deploy" is exactly `armed: false`.
    expect(mine.mineProfile?.deployedBy).toBe("A");
    expect(mine.mineProfile?.armed).toBe(false);
    // The deploying player's slot rides along for owner-visibility — `null` here since
    // the fixture deployer carries no `controllerSlotId` (a GM-owned mech in this arena).
    expect(mine.controllerSlotId).toBeNull();
  });

  test("invariant #5 — reassigning the deployer's controller AFTER deploy does NOT cascade to the already-deployed mine (a deliberate snapshot, not a live reference)", () => {
    const owned = mech("A"); // start from the same fixture as the main test above
    const state = arena(placed({ ...owned, controllerSlotId: "alice" }, squareCell(0, 0)));
    const r = interpretEffect([HEX_MINE], ctx(state, "A", [squareCell(1, 0)]));
    const mine = spawnSteps(r)[0]!.combatant;
    // Positive witness: the mine snapshot the deployer's controller at deploy time.
    expect(mine.controllerSlotId).toBe("alice");

    // Land the mine in state, then reassign the DEPLOYER (not the mine) via the real reducer.
    let s2 = unwrap(applyEncounter(state, { type: "add_combatant", actorId: ACTOR, combatant: mine })).state;
    s2 = unwrap(
      applyEncounter(s2, { type: "set_controller", actorId: ACTOR, combatantId: "A", controllerSlotId: "bob" }),
    ).state;
    expect(s2.combatants["A"]!.controllerSlotId).toBe("bob"); // the reassignment itself landed

    // The already-deployed mine is UNCHANGED — no cascade.
    expect(s2.combatants[mine.id]!.controllerSlotId).toBe("alice");
  });

  test("a flat-damage mine (Thermite-precedent shape) still works — the widening is additive", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const flat: DeployMineAtom = { ...HEX_MINE, damage: 3, saveAxis: undefined, groupId: "flat_mine" };
    const r = interpretEffect([flat], ctx(state, "A", [squareCell(1, 0)]));
    const spawned = spawnSteps(r);
    expect(spawned).toHaveLength(1);
    const mine = spawned[0]!.combatant;
    expect(mine.mineProfile?.damage).toBe(3);
    // No saveAxis authored ⇒ auto-hit — no saveAxis/saveDc on the profile at all.
    expect(mine.mineProfile?.saveAxis).toBeUndefined();
    expect(mine.mineProfile?.saveDc).toBeUndefined();
  });

  test("idempotent — a second activation while the first mine is still live (not recalled/destroyed) is a silent no-op", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const sites = [squareCell(1, 0)];
    const first = interpretEffect([HEX_MINE], ctx(state, "A", sites));
    let s2 = state;
    for (const step of spawnSteps(first)) {
      s2 = unwrap(applyEncounter(s2, { type: "add_combatant", actorId: ACTOR, combatant: step.combatant })).state;
    }
    const second = interpretEffect([HEX_MINE], ctx(s2, "A", sites));
    expect(second.steps).toEqual([]);
  });

  test("an occupied picked site — an honest no-op with a deferral warning, never a partial/off-RAW placement", () => {
    const neighbors = [
      [-1, -1], [0, -1], [1, -1],
      [-1, 0], [1, 0],
      [-1, 1], [0, 1], [1, 1],
    ];
    const blockers = neighbors.map(([dx, dy], i) => placed(mech(`B${i}`), squareCell(dx!, dy!)));
    const state = arena(placed(mech("A"), squareCell(0, 0)), ...blockers);
    const r = interpretEffect([HEX_MINE], ctx(state, "A", [squareCell(1, 0)]));
    expect(spawnSteps(r)).toEqual([]);
    expect(r.warnings.some((w) => w.includes("deploy_mine") && w.includes("legal placement"))).toBe(true);
  });

  test("missing `ctx.sites` — an honest no-op with a deferral warning", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const r = interpretEffect([HEX_MINE], ctx(state, "A"));
    expect(spawnSteps(r)).toEqual([]);
    expect(r.warnings.some((w) => w.includes("deploy_mine") && w.includes("picked site"))).toBe(true);
  });

  test("wrong-length `ctx.sites` (a mine is a 1-pick deploy) — an honest no-op with a deferral warning", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const r = interpretEffect([HEX_MINE], ctx(state, "A", [squareCell(1, 0), squareCell(1, 1)]));
    expect(spawnSteps(r)).toEqual([]);
    expect(r.warnings.some((w) => w.includes("deploy_mine") && w.includes("expected 1 picked site"))).toBe(true);
  });

  test("an unplaced deployer records an honest no-op with a warning", () => {
    const state = arena(mech("A")); // never placed — pos stays null
    const r = interpretEffect([HEX_MINE], ctx(state, "A"));
    expect(r.steps).toEqual([]);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  test("spawnMine's own rejection (structurally invalid burstRadius) surfaces as an honest no-op, never a crash", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const bad: DeployMineAtom = { ...HEX_MINE, burstRadius: 0, groupId: "bad_mine" };
    const r = interpretEffect([bad], ctx(state, "A", [squareCell(1, 0)]));
    expect(spawnSteps(r)).toEqual([]);
    expect(r.warnings.some((w) => w.includes("deploy_mine") && w.includes("burstRadius"))).toBe(true);
  });

  // The Smoke Mine's shape: no damage at all, an `"ally"` trigger predicate, and a
  // `"soft_cover"` area payload, all authored on the atom. Asserting only that a
  // `spawn_object` step was emitted proves nothing about whether any of those three
  // reached the minted profile — assert the profile's fields directly.
  // `damageType` is optional too, required exactly when `damage`/`objectDamage` is
  // authored (`spawnMine`'s own construction-time guard) — the Smoke Mine authors
  // NEITHER, so it omits `damageType`. Nothing on its detonation path ever reads one.
  const SMOKE_MINE: DeployMineAtom = {
    op: "deploy_mine",
    name: "Smoke Mine",
    burstRadius: 3,
    trigger: "ally",
    areaGrants: "soft_cover",
    groupId: "smoke_mine",
  };

  test("a Smoke-Mine-shaped atom mints a mineProfile carrying damage+damageType ABSENT + trigger:\"ally\" + areaGrants:\"soft_cover\", concealed+unarmed at deploy", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const r = interpretEffect([SMOKE_MINE], ctx(state, "A", [squareCell(1, 0)]));
    const spawned = spawnSteps(r);
    expect(spawned).toHaveLength(1);
    const mine = spawned[0]!.combatant;
    expect(mine.mineProfile).toBeDefined();
    // Damage is genuinely ABSENT — not `damage: 0`. `hasOwnProperty` is not enough here;
    // the field must be `undefined`.
    expect(mine.mineProfile?.damage).toBeUndefined();
    expect("damage" in (mine.mineProfile ?? {})).toBe(false);
    // damageType is ALSO genuinely absent — an area-only mine has no damage payload to type.
    expect(mine.mineProfile?.damageType).toBeUndefined();
    expect("damageType" in (mine.mineProfile ?? {})).toBe(false);
    // The authored ally-only trigger predicate reaches the profile unchanged.
    expect(mine.mineProfile?.trigger).toBe("ally");
    // The authored area payload reaches the profile unchanged.
    expect(mine.mineProfile?.areaGrants).toBe("soft_cover");
    expect(mine.mineProfile?.burstRadius).toBe(3);
    // Same deploy-time posture every mine gets: hidden from non-owners, unarmed
    // until the deployer's own turn-end (mid-turn deployer here).
    expect(mine.concealed).toBe(true);
    expect(mine.mineProfile?.armed).toBe(false);
  });

  test("`near` generalizes past self (e.g. an ally-anchored deploy)", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)), placed(mech("B"), squareCell(5, 5)));
    const atom: DeployMineAtom = { ...HEX_MINE, near: "target" };
    const c: EffectContext = {
      state,
      actors: { self: "A", attacker: "A", target: "B" },
      dice: scriptedDiceSource([]),
      defaultSaveDc: 12,
      sites: [squareCell(6, 5)],
    };
    const r = interpretEffect([atom], c);
    const spawned = spawnSteps(r);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.combatant.id).toBe("B:hex_mine");
    expect(spawned[0]!.combatant.mineProfile?.deployedBy).toBe("B");
  });
});
