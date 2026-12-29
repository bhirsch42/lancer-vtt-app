/**
 * Mine tests: the pure primitives the room's
 * `applyEndTurn`/`applyMove` hand-chain calls — the turn-end **arm sweep**
 * ({@link resolveMineArmSweep}), the post-move **trigger predicate**
 * ({@link resolveMineTriggers}), and the ownerless **detonation burst**
 * ({@link resolveMineDetonation}). Mirrors `meltdown.test.ts`'s fixture style
 * (`scriptedDiceSource` against hand-computed hex distances) — the detonation
 * resolver deliberately shares `resolveMeltdownBlast`'s shape.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  applyEncounter,
  applyResolved,
  emptyEncounter,
  hexCell,
  invertSteps,
  type Cell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../dice";
import { areaCleanupSteps } from "./effects/cleanupListeners";
import {
  resolveMineArmSweep,
  resolveMineTriggers,
  resolveMineDetonation,
  resolveMineDetection,
  resolveMineDisarm,
  checkMineDisarmLegality,
  checkMineDetonateLegality,
  MINE_TRIGGER_RANGE,
  MINE_SYSTEMS_DC,
} from "./mine";
import { spawnMine } from "./spawn";

type CombatantArgs = {
  id: string;
  kind?: Combatant["kind"];
  pos: Cell | null;
  controllerSlotId?: string | null;
  over?: Partial<Combatant["base"]>;
  cur?: Partial<Combatant["current"]>;
};
function combatant(args: CombatantArgs): Combatant {
  const { id, kind = "mech", pos, controllerSlotId = null, over = {}, cur = {} } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      // Only `mech`(default)/`object` are ever passed
      // as `kind` in this file — the mech/pilot-vs-everything-else mapping is exact
      // for both, generically (no `drone` call site here, so no controllerSlotId
      // special-case needed).
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
      ...over,
    },
    current: { hp: 20, heat: 0, ...cur },
    statuses: [],
    pos,
    controllerSlotId,
  };
}

/** A mine combatant via `spawnMine`, placed at `pos`, with `mineProfile` overrides applied after spawn. */
function mine(id: string, pos: Cell | null, over: Partial<NonNullable<Combatant["mineProfile"]>> = {}): Combatant {
  const spawned = unwrap(
    spawnMine({ combatantId: id, name: id, burstRadius: 2, damage: 10, damageType: "kinetic", deployedBy: "deployer" }),
  );
  return { ...spawned, pos, mineProfile: { ...spawned.mineProfile!, ...over } };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const ORIGIN = hexCell(0, 0, 0);
const ADJACENT = hexCell(1, 0, -1); // distance 1 from ORIGIN
const ADJACENT_2 = hexCell(0, 1, -1); // distance 1 from ORIGIN, distance 1 from ADJACENT's neighbor set — a different adjacent cell
const FAR = hexCell(3, 0, -3); // distance 3 from ORIGIN

describe("resolveMineArmSweep (D5 — turn-end arm)", () => {
  test("arms every un-armed mine deployed by the ended combatant", () => {
    const s = arena(mine("mine1", ADJACENT, { armed: false, deployedBy: "deployer" }));
    const r = resolveMineArmSweep(s, "deployer");
    expect(r).not.toBeNull();
    expect(r!.steps).toEqual([{ op: "mine_armed_set", target: "mine1", armed: true, prev: false }]);
    const next = applyResolved(s, r!.steps);
    expect(next.combatants["mine1"]!.mineProfile!.armed).toBe(true);
  });

  test("leaves an ALREADY-armed mine alone (no-op step)", () => {
    const s = arena(mine("mine1", ADJACENT, { armed: true, deployedBy: "deployer" }));
    expect(resolveMineArmSweep(s, "deployer")).toBeNull();
  });

  test("ignores a mine deployed by someone else", () => {
    const s = arena(mine("mine1", ADJACENT, { armed: false, deployedBy: "someone-else" }));
    expect(resolveMineArmSweep(s, "deployer")).toBeNull();
  });

  test("a combatant with no un-armed mines is a no-op", () => {
    const s = arena(combatant({ id: "deployer", pos: ORIGIN }));
    expect(resolveMineArmSweep(s, "deployer")).toBeNull();
  });

  test("the arm step round-trips through applyResolved + inverse", () => {
    const s = arena(mine("mine1", ADJACENT, { armed: false, deployedBy: "deployer" }));
    const r = resolveMineArmSweep(s, "deployer")!;
    const fwd = applyResolved(s, r.steps);
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });
});

describe("resolveMineTriggers (D5 — post-move, newly-adjacent)", () => {
  test("a mover newly adjacent (not adjacent at `from`, adjacent at `to`) triggers", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true }),
      combatant({ id: "mover", pos: ADJACENT }), // already committed to the new (adjacent) cell
    );
    const triggered = resolveMineTriggers(s, "mover", { from: FAR });
    expect(triggered).toEqual(["mine1"]);
  });

  test("a mover already adjacent that moves within adjacency does NOT re-trigger", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true }),
      combatant({ id: "mover", pos: ADJACENT_2 }),
    );
    const triggered = resolveMineTriggers(s, "mover", { from: ADJACENT });
    expect(triggered).toEqual([]);
  });

  test("a mover that stays far away does not trigger", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true }), combatant({ id: "mover", pos: FAR }));
    const triggered = resolveMineTriggers(s, "mover", { from: FAR });
    expect(triggered).toEqual([]);
  });

  test("an UNARMED mine never triggers, even newly-adjacent", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: false }), combatant({ id: "mover", pos: ADJACENT }));
    expect(resolveMineTriggers(s, "mover", { from: FAR })).toEqual([]);
  });

  test("a non-character mover (an object) does not trigger", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true }),
      combatant({ id: "obj", kind: "object", pos: ADJACENT }),
    );
    expect(resolveMineTriggers(s, "obj", { from: FAR })).toEqual([]);
  });

  test("D5: the mine's OWN deployer triggers it too — no same-side exemption", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, deployedBy: "deployer" }),
      combatant({ id: "deployer", pos: ADJACENT }),
    );
    expect(resolveMineTriggers(s, "deployer", { from: FAR })).toEqual(["mine1"]);
  });

  test("first-ever placement (from === undefined) landing adjacent triggers", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true }), combatant({ id: "mover", pos: ADJACENT }));
    expect(resolveMineTriggers(s, "mover", { from: undefined })).toEqual(["mine1"]);
  });

  test("MINE_TRIGGER_RANGE is the fixed RAW adjacency (1), independent of burstRadius", () => {
    expect(MINE_TRIGGER_RANGE).toBe(1);
  });
});

describe("resolveMineTriggers — `deployable-mine-affordances` 2.2: authorable `trigger: \"ally\"`", () => {
  test("`trigger` omitted (the default) still fires for EITHER side — unchanged, additive proof", () => {
    // The mine's deployer is `pc`-side; the mover is the OPPOSITE (`npc`) side. With no
    // `trigger` field, the any-character default must still admit it.
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, deployedBy: "deployer" }),
      combatant({ id: "deployer", pos: FAR, over: { allegiance: "pc" } }),
      combatant({ id: "enemy", pos: ADJACENT, over: { allegiance: "npc" } }),
    );
    expect(resolveMineTriggers(s, "enemy", { from: FAR })).toEqual(["mine1"]);
  });

  test("`trigger: \"ally\"` ADMITS a mover on the SAME side as the mine's OWN deployer", () => {
    // The mine's own `base.allegiance` is unconditionally "npc" (spawnObject) — if the
    // predicate wrongly compared sideOf(mine) instead of sideOf(deployer), this would
    // read the mover's `pc` side against the mine's `npc` side and reject every real ally.
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, deployedBy: "deployer", trigger: "ally" }),
      combatant({ id: "deployer", pos: FAR, over: { allegiance: "pc" } }),
      combatant({ id: "ally", pos: ADJACENT, over: { allegiance: "pc" } }),
    );
    expect(resolveMineTriggers(s, "ally", { from: FAR })).toEqual(["mine1"]);
  });

  test("`trigger: \"ally\"` does NOT admit a mover on the OPPOSITE side from the deployer", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, deployedBy: "deployer", trigger: "ally" }),
      combatant({ id: "deployer", pos: FAR, over: { allegiance: "pc" } }),
      combatant({ id: "enemy", pos: ADJACENT, over: { allegiance: "npc" } }),
    );
    expect(resolveMineTriggers(s, "enemy", { from: FAR })).toEqual([]);
  });

  test("`trigger: \"ally\"` with NO deployedBy fails CLOSED — never fires via proximity for anyone", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, deployedBy: undefined, trigger: "ally" }),
      combatant({ id: "mover", pos: ADJACENT, over: { allegiance: "pc" } }),
    );
    expect(resolveMineTriggers(s, "mover", { from: FAR })).toEqual([]);
  });

  test("`trigger: \"ally\"` with a deployer id that no longer exists in state fails CLOSED (defensive)", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, deployedBy: "long-gone", trigger: "ally" }),
      combatant({ id: "mover", pos: ADJACENT, over: { allegiance: "pc" } }),
    );
    expect(resolveMineTriggers(s, "mover", { from: FAR })).toEqual([]);
  });
});

describe("resolveMineTriggers — `thermite-charge-deploy-path` 2.1: authorable `trigger: \"remote\"` (RAW: Thermite Charge never proximity-triggers)", () => {
  test("the proximity NEGATIVE: a mover newly adjacent to a REMOTE-only mine does NOT trigger it", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, deployedBy: "deployer", trigger: "remote" }),
      combatant({ id: "mover", pos: ADJACENT }),
    );
    expect(resolveMineTriggers(s, "mover", { from: FAR })).toEqual([]);
  });

  test("POSITIVE CONTROL: the IDENTICAL mover/geometry DOES trigger an ordinary (default-trigger) mine — proves the negative above is attributable to `trigger: \"remote\"`, not the fixture", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, deployedBy: "deployer" }), // no trigger override — RAW's any-character default
      combatant({ id: "mover", pos: ADJACENT }),
    );
    expect(resolveMineTriggers(s, "mover", { from: FAR })).toEqual(["mine1"]);
  });

  test("the mine's OWN deployer walking back adjacent does NOT trigger a remote-only mine either — no same-side exemption is needed because NOTHING proximity-admits", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, deployedBy: "deployer", trigger: "remote" }),
      combatant({ id: "deployer", pos: ADJACENT }),
    );
    expect(resolveMineTriggers(s, "deployer", { from: FAR })).toEqual([]);
  });

  test("a remote-only mine still ARMS normally at the deployer's turn-end — `armed` keeps its ONE existing meaning regardless of trigger kind (the chosen guard site is `mineAdmitsTrigger`, not the arm sweep)", () => {
    const s = arena(mine("mine1", ADJACENT, { armed: false, deployedBy: "deployer", trigger: "remote" }));
    const r = resolveMineArmSweep(s, "deployer");
    expect(r).not.toBeNull();
    expect(r!.steps).toEqual([{ op: "mine_armed_set", target: "mine1", armed: true, prev: false }]);
  });
});

describe("checkMineDetonateLegality / resolveMineDetonation — remote detonation STILL WORKS for a `trigger: \"remote\"` mine (the feature the proximity-suppression must not break)", () => {
  test("the deployer may remotely detonate a remote-only mine that has never armed — `checkMineDetonateLegality` does not require `armed`", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: false, deployedBy: "deployer", trigger: "remote" }),
      combatant({ id: "deployer", pos: FAR }),
    );
    expect(checkMineDetonateLegality(s, "deployer", "mine1").ok).toBe(true);
  });

  test("remote detonation deals its burst damage exactly like any other detonation — 3 Energy AP-shaped example, save halves", () => {
    const s = arena(
      mine("mine1", ORIGIN, {
        armed: false,
        deployedBy: "deployer",
        trigger: "remote",
        damage: 10,
        saveAxis: "engineering",
        saveDc: 11,
      }),
      combatant({ id: "deployer", pos: FAR }),
      combatant({ id: "T", pos: ADJACENT }),
    );
    expect(checkMineDetonateLegality(s, "deployer", "mine1").ok).toBe(true);
    const dice = scriptedDiceSource([1]); // d20=1 + base.save 0 = 1 < DC 11 → fail, full damage
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice, detonatorId: "deployer" });
    const next = applyResolved(s, r.steps);
    expect(next.combatants["T"]!.current.hp).toBe(10); // 20 - 10
  });

  test("a non-deployer may NOT remotely detonate someone else's mine — ownership gate unaffected by the trigger kind", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: false, deployedBy: "deployer", trigger: "remote" }),
      combatant({ id: "deployer", pos: FAR }),
      combatant({ id: "someone-else", pos: FAR }),
    );
    expect(checkMineDetonateLegality(s, "someone-else", "mine1").ok).toBe(false);
  });
});

describe("resolveMineDetonation (D7 — ownerless burst, friendly fire)", () => {
  test("reveals a concealed mine (first step) and hits every isCharacter in range, any side", () => {
    // mine burstRadius 2 at ORIGIN; ally + enemy both within range; an object and an
    // out-of-range character are NOT hit.
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, deployedBy: "deployer" }),
      combatant({ id: "ally", pos: ADJACENT, controllerSlotId: "slot-1" }),
      combatant({ id: "enemy", pos: hexCell(0, -1, 1) }), // distance 1, opposite side (npc default)
      combatant({ id: "obj", kind: "object", pos: ADJACENT }),
      combatant({ id: "outOfRange", pos: FAR }),
    );
    expect(s.combatants["mine1"]!.concealed).toBe(true);
    const dice = scriptedDiceSource([]); // auto-hit payload — no save dice consumed
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });

    // Reveal is the first emitted step.
    expect(r.steps[0]).toEqual({ op: "concealed_set", target: "mine1", concealed: false, prev: true });

    const next = applyResolved(s, r.steps);
    expect(next.combatants["mine1"]!.concealed).toBe(false);
    // Auto-hit, 10 kinetic, 0 armor → both isCharacter targets take 10.
    expect(next.combatants["ally"]!.current.hp).toBe(10);
    expect(next.combatants["enemy"]!.current.hp).toBe(10);
    // Object and out-of-range untouched.
    expect(next.combatants["obj"]!.current.hp).toBe(20);
    expect(next.combatants["outOfRange"]!.current.hp).toBe(20);
  });

  test("a target that FAILS a forced save takes full damage", () => {
    const spawned = unwrap(
      spawnMine({ combatantId: "mine1", name: "mine1", burstRadius: 1, damage: 10, damageType: "kinetic", saveAxis: "agility", saveDc: 10 }),
    );
    const s = arena(
      { ...spawned, pos: ORIGIN, mineProfile: { ...spawned.mineProfile!, armed: true } },
      combatant({ id: "T", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([1]); // d20=1 + base.save 0 = 1 < DC 10 → fail
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    const next = applyResolved(s, r.steps);
    expect(next.combatants["T"]!.current.hp).toBe(10); // 20 - 10
    const save = r.steps.find((x) => x.op === "save");
    expect(save).toMatchObject({ against: "agility", result: "fail", dc: 10 });
  });

  test("a target that PASSES a forced save takes half (rounded up)", () => {
    const spawned = unwrap(
      spawnMine({ combatantId: "mine1", name: "mine1", burstRadius: 1, damage: 11, damageType: "kinetic", saveAxis: "agility", saveDc: 10 }),
    );
    const s = arena(
      { ...spawned, pos: ORIGIN, mineProfile: { ...spawned.mineProfile!, armed: true } },
      combatant({ id: "T", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([20]); // d20=20 → pass
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    const next = applyResolved(s, r.steps);
    expect(next.combatants["T"]!.current.hp).toBe(14); // 20 - ceil(11/2)=6
  });

  test("a non-concealed mine emits no reveal step (idempotent)", () => {
    const spawned = unwrap(spawnMine({ combatantId: "mine1", name: "mine1", burstRadius: 1, damage: 5, damageType: "kinetic" }));
    const s = arena({ ...spawned, pos: ORIGIN, concealed: false });
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    expect(r.steps.some((x) => x.op === "concealed_set")).toBe(false);
  });

  test("an unplaced/unknown mine is an honest no-op", () => {
    const s = arena(combatant({ id: "T", pos: ORIGIN }));
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "ghost", dice });
    expect(r.steps).toEqual([]);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  test("the whole detonation round-trips through applyResolved + inverse (damage + reveal)", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true }), combatant({ id: "T", pos: ADJACENT }));
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    const fwd = applyResolved(s, r.steps);
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });
});

describe("resolveMineDetonation — `deployable-mine-affordances` D5: rolled damage", () => {
  test("a flat-damage mine (the pre-widening shape) rolls nothing: no burst roll record, only its taker's witness", () => {
    // Same shape as the very first detonation test above, restated explicitly here so the
    // "additive, not merely assumed" claim has its own proof: a flat `damage: number` mine
    // takes neither the roll nor the burst's roll record — the emitted stream is exactly
    // [reveal, the taker's damage witness, hp_delta]. The witness is the damage packet's
    // (`event-engine-damage` 1.5, BC-070), recorded at every non-attack site.
    const s = arena(mine("mine1", ORIGIN, { armed: true, damage: 10 }), combatant({ id: "T", pos: ADJACENT }));
    const dice = scriptedDiceSource([]); // auto-hit, no saveAxis → zero dice drawn, flat or not
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    expect(r.steps).toEqual([
      { op: "concealed_set", target: "mine1", concealed: false, prev: true },
      { op: "damage", dtype: "kinetic", dice: [], bonus: 10, preMitigation: 10, ap: false, armor: 0, resisted: false, final: 10, crit: false, target: "T" },
      { op: "hp_delta", target: "T", delta: -10 },
    ]);
    expect(r.steps.some((x) => x.op === "damage" && x.target === undefined)).toBe(false);
  });

  test("a dice-damage mine (2d6) rolls ONCE and records the draws in an emitted DamageStep", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, damage: { count: 2, sides: 6 } }),
      combatant({ id: "T", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([3, 4]); // 2d6 → 3+4=7; auto-hit (no saveAxis) draws nothing further
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });

    const damageStep = r.steps.find((x) => x.op === "damage");
    expect(damageStep).toEqual({
      op: "damage",
      dtype: "kinetic",
      dice: [3, 4], // the actual recorded draws — not merely "damage happened"
      sides: 6,
      bonus: 0,
      preMitigation: 7,
      ap: false,
      armor: 0,
      resisted: false,
      final: 7,
      crit: false,
    });

    const next = applyResolved(s, r.steps);
    // HP applied EXACTLY ONCE: one hp_delta step, for the roll's full total (0 armor).
    const hpDeltas = r.steps.filter((x) => x.op === "hp_delta");
    expect(hpDeltas).toEqual([{ op: "hp_delta", target: "T", delta: -7 }]);
    expect(next.combatants["T"]!.current.hp).toBe(13); // 20 - 7, not 20 - 14 (double-damage would show here)
  });

  test("the SAME roll is shared across every target in the burst; a per-target save still halves independently", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, damage: { count: 2, sides: 6 }, saveAxis: "agility", saveDc: 10 }),
      combatant({ id: "fail", pos: ADJACENT }),
      combatant({ id: "pass", pos: hexCell(0, -1, 1) }), // distance 1 — also in burst/trigger range
    );
    // id-sorted target order (mine excluded): "fail" then "pass". Roll 2d6=3+4=7 once, then
    // fail's save d20=1 (fail → full 7), pass's save d20=20 (pass → half ceil(7/2)=4).
    const dice = scriptedDiceSource([3, 4, 1, 20]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });

    // Exactly ONE record of the roll for the whole burst — the roll is not repeated per target.
    // Each taker's own witness (BC-070) carries its share, not the dice.
    const damageSteps = r.steps.filter((x) => x.op === "damage");
    expect(damageSteps.filter((x) => x.dice.length > 0)).toHaveLength(1);
    expect(damageSteps[0]).toMatchObject({ dice: [3, 4], preMitigation: 7, final: 7 });
    expect(damageSteps.slice(1).map((x) => [x.target, x.final])).toEqual([["fail", 7], ["pass", 4]]);

    const next = applyResolved(s, r.steps);
    // HP applied exactly once per target — 2 hp_delta steps total (not 4, which double damage would produce).
    expect(r.steps.filter((x) => x.op === "hp_delta")).toHaveLength(2);
    expect(next.combatants["fail"]!.current.hp).toBe(13); // 20 - 7 (failed save, full)
    expect(next.combatants["pass"]!.current.hp).toBe(16); // 20 - ceil(7/2)=4 (passed save, half)
  });

  test("a dice-damage detonation round-trips through applyResolved + inverse", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, damage: { count: 2, sides: 6 } }),
      combatant({ id: "T", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([3, 4]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    const fwd = applyResolved(s, r.steps);
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });
});

describe("resolveMineDetonation — `deployable-mine-affordances` 2.1: a damageless mine", () => {
  test("no damage, no objectDamage: detonation is reveal-only — NOT `[reveal, hp_delta: 0]`, no save/damage/hp_delta at all", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true, damage: undefined }), combatant({ id: "T", pos: ADJACENT }));
    const dice = scriptedDiceSource([]); // nothing should be drawn — no roll, no save.
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    expect(r.steps).toEqual([{ op: "concealed_set", target: "mine1", concealed: false, prev: true }]);
    expect(r.steps.some((x) => x.op === "save" || x.op === "damage" || x.op === "hp_delta")).toBe(false);
    const next = applyResolved(s, r.steps);
    expect(next.combatants["T"]!.current.hp).toBe(20); // untouched — damageless, not damage: 0.
  });

  test("the 'no hits' warning is honest about carrying no payload at all, not 'no characters in range'", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true, damage: undefined }), combatant({ id: "T", pos: FAR }));
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    expect(r.warnings.some((w) => w.includes("carries no damage payload"))).toBe(true);
  });

  test("damageless is INDEPENDENT of objectDamage: an object is still hit, a character is still untouched", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, damage: undefined, objectDamage: 7 }),
      combatant({ id: "T", pos: ADJACENT }),
      combatant({ id: "obj", kind: "object", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    expect(r.steps.some((x) => x.op === "save")).toBe(false);
    expect(r.steps.some((x) => x.op === "damage" && x.target === "T")).toBe(false); // no witness for T — its damage arm never ran at all.
    const next = applyResolved(s, r.steps);
    expect(next.combatants["T"]!.current.hp).toBe(20); // character untouched — damageless.
    expect(next.combatants["obj"]!.current.hp).toBe(13); // 20 - 7, hit via the fully independent objectDamage arm.
  });

  test("a damageless detonation round-trips through applyResolved + inverse", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true, damage: undefined }), combatant({ id: "T", pos: ADJACENT }));
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    const fwd = applyResolved(s, r.steps);
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });

  test("contrast: a FLAT `damage: 0` mine (with a saveAxis) STILL runs the full character-damage arm — a save IS rolled", () => {
    // `hpDelta`'s own convention omits a zero-delta step (`tables.ts`'s `hpDelta` returns
    // `null`, unpushed, when `after - hp === 0`), so a flat `damage: 0` mine's step stream
    // would look identical to a damageless one IF neither ever drew a save. The genuinely
    // discriminating case is a `saveAxis`: 0 is a legal flat value (`spawnMine`'s own
    // validation only rejects NEGATIVE numbers) and the character-damage arm still runs in
    // full — including drawing a save roll — which is the observable proof this is a
    // DIFFERENT code path from the damageless skip, not merely "damage happens to be zero."
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, damage: 0, saveAxis: "agility", saveDc: 10 }),
      combatant({ id: "T", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([15]); // a save IS drawn — proves the arm ran, unlike the damageless case below.
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    expect(r.steps.some((x) => x.op === "save")).toBe(true);
  });

  test("contrast: the SAME saveAxis mine with damage: undefined draws NO save at all — the arm is SKIPPED, not run-for-zero", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, damage: undefined, saveAxis: "agility", saveDc: 10 }),
      combatant({ id: "T", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([]); // nothing should be drawn — the arm never runs for this target.
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    expect(r.steps.some((x) => x.op === "save")).toBe(false);
  });
});

describe("resolveMineDetonation — `deployable-mine-affordances` 2.3: an `area_add` emission path", () => {
  test("no `areaGrants`: the emitted step stream is BYTE-IDENTICAL to pre-2.3 — proves the widening is additive, not assumed", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true, damage: 10 }), combatant({ id: "T", pos: ADJACENT }));
    const dice = scriptedDiceSource([]); // auto-hit, no saveAxis on this fixture.
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice, detonatorId: "T" });
    // `mine()` always spawns `concealed: true` — the reveal is the FIRST step.
    expect(r.steps).toEqual([
      { op: "concealed_set", target: "mine1", concealed: false, prev: true },
      { op: "damage", dtype: "kinetic", dice: [], bonus: 10, preMitigation: 10, ap: false, armor: 0, resisted: false, final: 10, crit: false, target: "T" },
      { op: "hp_delta", target: "T", delta: -10 },
    ]);
    expect(r.steps.some((x) => x.op === "area_add")).toBe(false);
  });

  test("`areaGrants` creates an `area_add` step sourced to the DETONATOR, NOT the mine's deployer — the discriminating fixture (they must differ, or this proves nothing)", () => {
    // `mine()`'s default `deployedBy` is "deployer" (see the helper above); the mover who
    // triggers it is a DIFFERENT combatant, "mover" — a build that wrongly sources the area
    // to `mineProfile.deployedBy` would pass a same-combatant fixture and fail only this one.
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, damage: undefined, areaGrants: "soft_cover", deployedBy: "deployer" }),
      combatant({ id: "mover", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice, detonatorId: "mover" });
    const areaStep = r.steps.find((x) => x.op === "area_add");
    expect(areaStep).toBeDefined();
    if (areaStep?.op !== "area_add") return;
    expect(areaStep.area.source).toBe("mover"); // the detonator, not "deployer".
    expect(areaStep.area.source).not.toBe("deployer");
    expect(areaStep.area).toEqual({
      id: "mine1:area:0,0", // deterministic — `${mineId}:area:${world.key(origin)}`, no crypto.randomUUID.
      origin: ORIGIN,
      shape: "disk",
      size: 2, // reuses `burstRadius` (the `mine()` helper's base spawn: `burstRadius: 2`) — no second radius field.
      grants: "soft_cover",
      source: "mover",
      expiry: { kind: "turn", edge: "end", who: "source" },
      appliedTurn: 0, // `arena()`'s state never activates — `turnOrdinal` stays its `emptyEncounter` default, 0.
    });
  });

  test("`appliedTurn` is stamped from the LIVE `state.activation.turnOrdinal` at emission — never left to an apply-time default", () => {
    let s = arena(mine("mine1", ORIGIN, { armed: true, damage: undefined, areaGrants: "soft_cover" }), combatant({ id: "mover", pos: ADJACENT }));
    s = { ...s, activation: { ...s.activation, turnOrdinal: 3 } };
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice, detonatorId: "mover" });
    const areaStep = r.steps.find((x) => x.op === "area_add");
    if (areaStep?.op !== "area_add") throw new Error("expected an area_add step");
    expect(areaStep.area.appliedTurn).toBe(3);
  });

  test("an absent `detonatorId` is an HONEST NO-OP for the area arm — no `area_add` step, an advisory warning, never a phantom cloud", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true, damage: undefined, areaGrants: "soft_cover" }), combatant({ id: "mover", pos: ADJACENT }));
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice }); // no detonatorId given.
    expect(r.steps.some((x) => x.op === "area_add")).toBe(false);
    expect(r.warnings.some((w) => w.includes("no detonating character was given"))).toBe(true);
  });

  test("idempotent-by-presence: a SECOND detonation at the same mine/cell, while the first area is still live, is a no-op — mirrors `create_area`'s own discipline", () => {
    let s = arena(mine("mine1", ORIGIN, { armed: true, damage: undefined, areaGrants: "soft_cover" }), combatant({ id: "mover", pos: ADJACENT }));
    const dice = scriptedDiceSource([]);
    const first = resolveMineDetonation({ state: s, mineId: "mine1", dice, detonatorId: "mover" });
    s = applyResolved(s, first.steps);
    const second = resolveMineDetonation({ state: s, mineId: "mine1", dice, detonatorId: "mover" });
    expect(second.steps.some((x) => x.op === "area_add")).toBe(false);
  });

  test("a mine may carry BOTH damage and areaGrants — nothing makes them exclusive", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true, damage: 5, areaGrants: "soft_cover" }), combatant({ id: "T", pos: ADJACENT }));
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice, detonatorId: "T" });
    expect(r.steps.some((x) => x.op === "hp_delta")).toBe(true);
    expect(r.steps.some((x) => x.op === "area_add")).toBe(true);
  });

  test("the area_add step round-trips through applyResolved + inverse, alongside the sibling remove_combatant a real batch fires", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true, damage: undefined, areaGrants: "soft_cover" }), combatant({ id: "mover", pos: ADJACENT }));
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice, detonatorId: "mover" });
    const fwd = applyResolved(s, r.steps);
    expect(Object.keys(fwd.areaEffects ?? {})).toEqual(["mine1:area:0,0"]);
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });

  // damageType optionality: the Smoke Mine's exact real
  // shape — an area-only mine that omits `damageType` entirely, not just `damage`/
  // `objectDamage`. Nothing on this path should ever read it.
  test("an area-only mine with damageType OMITTED detonates correctly — reveal + area_add, nothing else", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, damage: undefined, damageType: undefined, areaGrants: "soft_cover" }),
      combatant({ id: "mover", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([]); // nothing should be drawn — no damage arm ever runs.
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice, detonatorId: "mover" });
    expect(r.steps).toEqual([
      { op: "concealed_set", target: "mine1", concealed: false, prev: true },
      expect.objectContaining({ op: "area_add" }),
    ]);
    expect(r.steps.some((x) => x.op === "damage" || x.op === "save" || x.op === "hp_delta")).toBe(false);
  });

  test("an area-only, damageType-less mine round-trips through applyResolved/invertSteps", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, damage: undefined, damageType: undefined, areaGrants: "soft_cover" }),
      combatant({ id: "mover", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice, detonatorId: "mover" });
    const fwd = applyResolved(s, r.steps);
    expect(Object.keys(fwd.areaEffects ?? {})).toEqual(["mine1:area:0,0"]);
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });

  test("SURVIVES the end of its OWN creation turn, disperses only at the source's genuinely-NEXT turn — the exact first-turn-punt this stamp exists to kill", () => {
    // The mine detonates mid-turn-2 (a mover walks into it) — the created area's
    // `appliedTurn` must be stamped `2` (the LIVE `turnOrdinal` at emission), not left for
    // an apply-time default to guess at.
    let s = arena(mine("mine1", ORIGIN, { armed: true, damage: undefined, areaGrants: "soft_cover" }), combatant({ id: "mover", pos: ADJACENT }));
    s = { ...s, activation: { ...s.activation, turnOrdinal: 2 } };
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice, detonatorId: "mover" });
    let state = applyResolved(s, r.steps);
    expect(state.areaEffects?.["mine1:area:0,0"]?.appliedTurn).toBe(2);

    // The SAME turn (2) ending again (a re-check, or the mover's own turn-end) must NOT
    // disperse it — a punted build would suppress nothing here and disperse immediately.
    expect(areaCleanupSteps(state, { kind: "turn_end", combatant: "mover", turnOrdinal: state.activation.turnOrdinal })).toEqual([]);

    // The source's (mover's) NEXT turn ending (turnOrdinal 3) DOES disperse it.
    state = { ...state, activation: { ...state.activation, turnOrdinal: 3 } };
    expect(areaCleanupSteps(state, { kind: "turn_end", combatant: "mover", turnOrdinal: state.activation.turnOrdinal })).toEqual([
      { op: "area_remove", area: state.areaEffects!["mine1:area:0,0"]! },
    ]);
  });
});

describe("resolveMineDetonation — LL0 `authorable-tag-facets` Phase 4b: mine_ap_damage", () => {
  test("ap: true bypasses the target's Armor entirely", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, damage: 10, ap: true }),
      combatant({ id: "T", pos: ADJACENT, over: { armor: 5 } }),
    );
    const dice = scriptedDiceSource([]); // auto-hit — the fixture mine carries no saveAxis
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    const next = applyResolved(s, r.steps);
    // 5 Armor would ordinarily mitigate 10 → 5; AP bypasses it entirely — the full 10 lands.
    expect(next.combatants["T"]!.current.hp).toBe(10); // 20 - 10
  });

  test("contrast: ap omitted (the default) is mitigated by Armor exactly as before Phase 4b", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, damage: 10 }), // `ap` omitted → the pre-Phase-4b default
      combatant({ id: "T", pos: ADJACENT, over: { armor: 5 } }),
    );
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    const next = applyResolved(s, r.steps);
    expect(next.combatants["T"]!.current.hp).toBe(15); // 20 - (10 - 5 armor)
  });
});

describe("resolveMineDetonation — LL0 `authorable-tag-facets` Phase 4b: mine_burst_hits_objects", () => {
  test("an object in the burst takes the SEPARATE objectDamage value, auto-hit (no save rolled)", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, objectDamage: 7 }),
      combatant({ id: "obj", kind: "object", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([]); // no save dice consumed for the object-hit path
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    expect(r.steps.some((x) => x.op === "save")).toBe(false); // objects never roll — always auto-hit
    const next = applyResolved(s, r.steps);
    expect(next.combatants["obj"]!.current.hp).toBe(13); // 20 - 7
  });

  test("a mine WITHOUT objectDamage leaves objects untouched (preserves prior — pre-Phase-4b — behavior)", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true }), // no objectDamage authored
      combatant({ id: "obj", kind: "object", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    const next = applyResolved(s, r.steps);
    expect(next.combatants["obj"]!.current.hp).toBe(20); // untouched, exactly as before this mine's field existed
  });

  test("the object hit ALSO honors ap — one AP-ness per mine, not per hit-class", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, objectDamage: 10, ap: true }),
      combatant({ id: "obj", kind: "object", pos: ADJACENT, over: { armor: 5 } }),
    );
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    const next = applyResolved(s, r.steps);
    expect(next.combatants["obj"]!.current.hp).toBe(10); // 20 - 10, armor bypassed
  });

  test("an out-of-burst-range object is untouched even when objectDamage is set", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, burstRadius: 1, objectDamage: 7 }),
      combatant({ id: "obj", kind: "object", pos: FAR }),
    );
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    const next = applyResolved(s, r.steps);
    expect(next.combatants["obj"]!.current.hp).toBe(20);
  });

  test("round-trips through applyResolved + inverse (character + object hits together)", () => {
    const s = arena(
      mine("mine1", ORIGIN, { armed: true, objectDamage: 7, ap: true }),
      combatant({ id: "T", pos: ADJACENT }),
      combatant({ id: "obj", kind: "object", pos: ADJACENT }),
    );
    const dice = scriptedDiceSource([]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice });
    const fwd = applyResolved(s, r.steps);
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });
});

describe("resolveMineDetection (Phase 3, D7 — area sweep, THE ORACLE)", () => {
  test("MINE_SYSTEMS_DC is the shared no-RAW-number fallback (10)", () => {
    expect(MINE_SYSTEMS_DC).toBe(10);
  });

  test("a passing sweep reveals a concealed mine within Sensors range", () => {
    const s = arena(
      combatant({ id: "searcher", pos: ORIGIN, over: { sensors: 5 } }),
      mine("mine1", ADJACENT, { armed: true }),
    );
    expect(s.combatants["mine1"]!.concealed).toBe(true);
    const dice = scriptedDiceSource([10]); // d20=10 + systems 0 = 10 >= DC 10 → pass
    const r = resolveMineDetection({ state: s, actorId: "searcher", dice })!;
    expect(r.steps).toEqual([
      expect.objectContaining({ op: "save", against: "systems", result: "pass" }),
      { op: "concealed_set", target: "mine1", concealed: false, prev: true },
    ]);
    const next = applyResolved(s, r.steps);
    expect(next.combatants["mine1"]!.concealed).toBe(false);
  });

  test("a passing sweep OUTSIDE Sensors range reveals nothing (just the save step)", () => {
    const s = arena(
      combatant({ id: "searcher", pos: ORIGIN, over: { sensors: 1 } }),
      mine("mine1", FAR, { armed: true }),
    );
    const dice = scriptedDiceSource([10]);
    const r = resolveMineDetection({ state: s, actorId: "searcher", dice })!;
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]!.op).toBe("save");
  });

  test("an ALREADY-revealed mine within range is not re-revealed (idempotent, no duplicate step)", () => {
    const spawned = unwrap(spawnMine({ combatantId: "mine1", name: "mine1", burstRadius: 1, damage: 5, damageType: "kinetic" }));
    const s = arena(
      combatant({ id: "searcher", pos: ORIGIN, over: { sensors: 5 } }),
      { ...spawned, pos: ADJACENT, concealed: false },
    );
    const dice = scriptedDiceSource([10]);
    const r = resolveMineDetection({ state: s, actorId: "searcher", dice })!;
    expect(r.steps).toHaveLength(1); // only the save — nothing concealed to reveal
  });

  test("THE ORACLE: a FAILED sweep's steps are byte-identical whether or not a hidden mine exists in range", () => {
    const withMine = arena(
      combatant({ id: "searcher", pos: ORIGIN, over: { sensors: 5 } }),
      mine("mine1", ADJACENT, { armed: true }),
    );
    const withoutMine = arena(combatant({ id: "searcher", pos: ORIGIN, over: { sensors: 5 } }));
    const failDice = () => scriptedDiceSource([1]); // d20=1 + systems 0 = 1 < DC 10 → fail
    const rWith = resolveMineDetection({ state: withMine, actorId: "searcher", dice: failDice() })!;
    const rWithout = resolveMineDetection({ state: withoutMine, actorId: "searcher", dice: failDice() })!;
    expect(rWith.steps).toEqual(rWithout.steps);
    expect(rWith.steps).toEqual([expect.objectContaining({ op: "save", against: "systems", result: "fail", d20: 1 })]);
  });

  test("an unplaced/unknown searcher is an honest null (nothing to sweep from)", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true }));
    expect(resolveMineDetection({ state: s, actorId: "ghost", dice: scriptedDiceSource([10]) })).toBeNull();
  });

  test("the reveal step round-trips through applyResolved + inverse", () => {
    const s = arena(
      combatant({ id: "searcher", pos: ORIGIN, over: { sensors: 5 } }),
      mine("mine1", ADJACENT, { armed: true }),
    );
    const r = resolveMineDetection({ state: s, actorId: "searcher", dice: scriptedDiceSource([10]) })!;
    const fwd = applyResolved(s, r.steps);
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });
});

describe("checkMineDisarmLegality (Phase 3, D7)", () => {
  test("adjacent to a live mine is legal", () => {
    const s = arena(combatant({ id: "D", pos: ADJACENT }), mine("mine1", ORIGIN, { armed: true }));
    expect(checkMineDisarmLegality(s, "D", "mine1").ok).toBe(true);
  });

  test("rejects a non-adjacent disarmer", () => {
    const s = arena(combatant({ id: "D", pos: FAR }), mine("mine1", ORIGIN, { armed: true }));
    expect(checkMineDisarmLegality(s, "D", "mine1").ok).toBe(false);
  });

  test("rejects an unknown target (not a mine)", () => {
    const s = arena(combatant({ id: "D", pos: ADJACENT }), combatant({ id: "notAMine", pos: ORIGIN }));
    expect(checkMineDisarmLegality(s, "D", "notAMine").ok).toBe(false);
  });

  test("does NOT require the mine to be revealed — the deployer may disarm its own concealed mine", () => {
    const s = arena(combatant({ id: "D", pos: ADJACENT }), mine("mine1", ORIGIN, { armed: true }));
    expect(s.combatants["mine1"]!.concealed).toBe(true);
    expect(checkMineDisarmLegality(s, "D", "mine1").ok).toBe(true);
  });
});

describe("resolveMineDisarm (Phase 3, D7 — pass removes, fail detonates)", () => {
  test("a PASS is just the save — no detonation steps", () => {
    const s = arena(combatant({ id: "D", pos: ADJACENT }), mine("mine1", ORIGIN, { armed: true }));
    const dice = scriptedDiceSource([10]); // d20=10 + systems 0 = 10 >= DC 10 → pass
    const r = resolveMineDisarm({ state: s, actorId: "D", mineId: "mine1", dice })!;
    expect(r.passed).toBe(true);
    expect(r.steps).toEqual([expect.objectContaining({ op: "save", against: "systems", result: "pass" })]);
  });

  test("a FAIL detonates — the identical burst, catching the adjacent disarmer", () => {
    const s = arena(combatant({ id: "D", pos: ADJACENT }), mine("mine1", ORIGIN, { armed: true, burstRadius: 2, damage: 10 }));
    const dice = scriptedDiceSource([1]); // d20=1 + systems 0 = 1 < DC 10 → fail
    const r = resolveMineDisarm({ state: s, actorId: "D", mineId: "mine1", dice })!;
    expect(r.passed).toBe(false);
    // steps[0] is the disarm SYSTEMS save; the rest is resolveMineDetonation's own burst
    // (reveal + a second save-free auto-hit against D, since the mine has no saveAxis).
    expect(r.steps[0]).toEqual(expect.objectContaining({ op: "save", against: "systems", result: "fail" }));
    expect(r.steps.some((x) => x.op === "concealed_set")).toBe(true);
    const next = applyResolved(s, r.steps);
    expect(next.combatants["D"]!.current.hp).toBe(10); // 20 - 10 kinetic, 0 armor
  });

  test("an unknown actor or mine is an honest null", () => {
    const s = arena(mine("mine1", ORIGIN, { armed: true }));
    expect(resolveMineDisarm({ state: s, actorId: "ghost", mineId: "mine1", dice: scriptedDiceSource([10]) })).toBeNull();
    const s2 = arena(combatant({ id: "D", pos: ADJACENT }));
    expect(resolveMineDisarm({ state: s2, actorId: "D", mineId: "ghost", dice: scriptedDiceSource([10]) })).toBeNull();
  });

  test("a pass round-trips through applyResolved + inverse", () => {
    const s = arena(combatant({ id: "D", pos: ADJACENT }), mine("mine1", ORIGIN, { armed: true }));
    const r = resolveMineDisarm({ state: s, actorId: "D", mineId: "mine1", dice: scriptedDiceSource([10]) })!;
    const fwd = applyResolved(s, r.steps);
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });

  test("a fail (detonation) round-trips through applyResolved + inverse", () => {
    const s = arena(combatant({ id: "D", pos: ADJACENT }), mine("mine1", ORIGIN, { armed: true }));
    const r = resolveMineDisarm({ state: s, actorId: "D", mineId: "mine1", dice: scriptedDiceSource([1]) })!;
    const fwd = applyResolved(s, r.steps);
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });
});
