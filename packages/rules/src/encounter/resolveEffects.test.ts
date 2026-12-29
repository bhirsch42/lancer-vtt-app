/**
 * Resolve-integration tests — the v1 human-gate North Star. These drive the FULL `resolve`
 * path with an `EffectsConfig` (the seed
 * overlay): an actual `request_attack` against a Concussion-Missiles-equipped attacker
 * fires the on-hit trigger bus, forces a Hull save, and on a fail lands Impaired with
 * its expiry — emitted as grounded steps in the same resolution. Then the Impaired
 * modifier bites the carrier's next attack, and the duration bus expires it.
 *
 * The whole path runs through the **data path** (atoms interpreted into steps), and
 * the emitted steps round-trip through `applyResolved`/`invertSteps`, so this is the v1
 * acceptance shape proven at the resolver layer (the
 * `lvtt`-drivable + ws round-trip equivalent is the CLI/backend test).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  invertSteps,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, statusCleanupSteps, foldModifiers, attackPredicateContext, seedModifiers } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

/**
 * `mw_concussion_missiles` lives in `packs/core-rulebook`; this local literal is a
 * byte-identical copy, kept here so this North Star resolve-integration test stays hermetic (it
 * exercises the ENGINE mechanism, not content faithfulness — that's the pack's
 * `weapons/concussion-missiles.test.ts`'s job).
 */
const CONCUSSION_MISSILES: OverlayEntry = {
  id: "mw_concussion_missiles",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      effect: [
        {
          op: "force_save",
          stat: "hull",
          actor: "target",
          on_fail: [{ op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
        },
      ],
    },
  ],
};

/** Concussion Missiles as a frozen weapon profile (explosive 1d6, the seed weapon). */
const CONCUSSION_WEAPON: WeaponProfile = {
  id: CONCUSSION_MISSILES.id,
  name: "Concussion Missiles",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function mech(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: CONCUSSION_MISSILES.id,
  accuracy: 0,
  ...over,
});

// The default seed overlay + the local Concussion Missiles literal (see above) — the tests below
// that pass `EFFECTS` unmodified still need Concussion Missiles' on-hit rider to resolve.
const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [CONCUSSION_MISSILES.id]: CONCUSSION_MISSILES } };

describe("E2 resolve North Star — Concussion Missiles through the atom data path", () => {
  test("a HIT fires on_hit force_save; a FAILED Hull save lands Impaired (target_next_turn_end)", () => {
    // A (atk bonus +2) vs B (evasion 8). Dice: to-hit d20=10 (total 12 → hit), damage d6=3,
    // then the save d20=7.
    //
    // The Lancer model: the save DC is set by the *attacker's* system save, and the defender
    // rolls d20 + its own save bonus. A seed `force_save` that omits `dc` defaults to the
    // TARGET's own `save` — which makes the DC and the bonus the same number, so the save can
    // never fail. Hence the per-test overlay below carrying an explicit DC, which keeps the
    // fixture hand-checkable.
    const s = arena(mech("A", {}, [CONCUSSION_WEAPON]), mech("B"));
    // Per-test overlay: force_save Hull dc 11 → on_fail Impaired.
    const overlay = {
      [CONCUSSION_MISSILES.id]: {
        id: CONCUSSION_MISSILES.id,
        effects: [
          {
            kind: "triggered" as const,
            on: "attack" as const,
            match: { family: "attack", hit: true } as const,
            effect: [
              {
                op: "force_save" as const,
                stat: "hull",
                dc: 11,
                actor: "target" as const,
                on_fail: [{ op: "add_status" as const, status: "Impaired", until: { kind: "turn", edge: "end", who: "target" } as const, target: "target" as const }],
              },
            ],
          },
        ],
      },
    };
    // to-hit d20=10 → 12 hit; damage d6=3; save d20=7 → 7 < 11 → fail.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 7])), actorId: "atk", effects: { overlay } }));
    const ops = r.steps.map((x) => x.op);
    expect(ops).toEqual(["to_hit", "damage", "hp_delta", "save", "status_add"]);

    const save = r.steps.find((x) => x.op === "save");
    expect(save).toMatchObject({ op: "save", actor: "B", against: "hull", dc: 11, result: "fail" });
    const add = r.steps.find((x) => x.op === "status_add");
    expect(add).toEqual({ op: "status_add", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" });
  });

  test("the SEED overlay (no explicit dc) fails the save via the attacker's saveTarget (decisions/0004)", () => {
    // The ratified DC model: a seed `force_save` with no explicit `dc` defaults to the
    // **attacker's** frozen `saveTarget`. Attacker saveTarget 13 vs defender save bonus
    // 10: a low d20 → fail → Impaired, all through the *default* seed overlay path (the
    // win the old broken model — DC = defender's own save bonus — could never produce).
    const s = arena(mech("A", { saveTarget: 13 }, [CONCUSSION_WEAPON]), mech("B"));
    // to-hit d20=10 → 12 hit; damage d6=3; save d20=1 → 1 + 10 = 11 < 13 → fail.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "damage", "hp_delta", "save", "status_add"]);
    expect(r.steps.find((x) => x.op === "save")).toMatchObject({ op: "save", dc: 13, result: "fail" });
    expect(r.steps.find((x) => x.op === "status_add")).toMatchObject({ status: "Impaired", source: "A" });
  });

  test("the SEED overlay passes the save when d20 + defender save meets the attacker's saveTarget", () => {
    // Concussion Missiles force a HULL save, so the defender's bonus is its HULL axis
    // (`decisions/0163`), not the deleted flat `save`.
    const s = arena(mech("A", { saveTarget: 13 }, [CONCUSSION_WEAPON]), mech("B", { hull: 10 }));
    // save d20=5 → 5 + 10 = 15 >= 13 → pass → no Impaired.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 5])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "damage", "hp_delta", "save"]);
    expect(r.steps.find((x) => x.op === "save")).toMatchObject({ op: "save", dc: 13, result: "pass" });
  });

  test("a PASSED save lands no status (only the save record rides)", () => {
    const s = arena(mech("A", {}, [CONCUSSION_WEAPON]), mech("B"));
    const overlay = {
      [CONCUSSION_MISSILES.id]: {
        id: CONCUSSION_MISSILES.id,
        effects: [
          {
            kind: "triggered" as const,
            on: "attack" as const,
            match: { family: "attack", hit: true } as const,
            effect: [{ op: "force_save" as const, stat: "hull", dc: 5, actor: "target" as const, on_fail: [{ op: "add_status" as const, status: "Impaired", target: "target" as const }] }],
          },
        ],
      },
    };
    // save d20=18 → 18 >= 5 → pass.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 18])), actorId: "atk", effects: { overlay } }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "damage", "hp_delta", "save"]);
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
  });

  test("a MISS fires no on_hit trigger at all", () => {
    const s = arena(mech("A", {}, [CONCUSSION_WEAPON]), mech("B", { evasion: 20}));
    // d20=1 → total 3 < 20 → miss. No save, no status.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit"]);
  });

  test("the Impaired modifier then bites B's next attack (−1 accuracy folded into to_hit)", () => {
    // B carries Impaired; B attacks A with a *plain* weapon (no on-hit trigger), so
    // we isolate the modifier's accuracy bite. The effects engine is on.
    const plain: WeaponProfile = { id: "mw_plain", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
    const b = mech("B", { }, [plain]);
    b.statuses = [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }];
    const s = arena(mech("A"), b);

    // Sanity: the modifier folds to −1 for B-as-attacker.
    const sum = foldModifiers(seedModifiers(s, "B"), "attacker", attackPredicateContext({ state: s, attacker: "B", target: "A" }));
    expect(sum.attackerAccuracy).toBe(-1);

    // B attacks A: net accuracy −1 → a difficulty die rolled alongside the d20.
    // d20=10, difficulty d6=4 → total 8 == evasion 8 → hit → damage d6=2.
    const r = resolved(resolve({ state: s, intent: { type: "request_attack", attacker: "B", target: { kind: "unit", id: "A" }, weapon: "mw_plain", accuracy: 0 }, input: diceInputSource(scriptedDiceSource([10, 4, 2])), actorId: "atk", effects: EFFECTS }));
    const toHit = r.steps.find((x) => x.op === "to_hit");
    expect(toHit).toMatchObject({ op: "to_hit" });
    if (toHit && toHit.op === "to_hit") {
      expect(toHit.accuracy).toBe(-4); // a difficulty die was rolled (−1 net accuracy)
      expect(toHit.total).toBe(10 + 2 - 4); // d20 + bonus − difficulty
    }
  });

  test("the emitted E2 step list round-trips through applyResolved + invertSteps (E1 invariant)", () => {
    const s = arena(mech("A", {}, [CONCUSSION_WEAPON]), mech("B"));
    const overlay = {
      [CONCUSSION_MISSILES.id]: {
        id: CONCUSSION_MISSILES.id,
        effects: [
          {
            kind: "triggered" as const,
            on: "attack" as const,
            match: { family: "attack", hit: true } as const,
            effect: [{ op: "force_save" as const, stat: "hull", dc: 11, actor: "target" as const, on_fail: [{ op: "add_status" as const, status: "Impaired", until: { kind: "turn", edge: "end", who: "target" } as const, target: "target" as const }] }],
          },
        ],
      },
    };
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 7])), actorId: "atk", effects: { overlay } }));

    const afterApply = applyResolved(s, r.steps);
    expect(afterApply.combatants.B!.current.hp).toBe(7); // 10 − 3 explosive
    expect(afterApply.combatants.B!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" }]);

    // Undo: fold the inverse → byte-identical to the entry state.
    const afterUndo = applyResolved(afterApply, invertSteps(r.steps));
    expect(afterUndo).toEqual(s);

    // Redo: re-fold forward → byte-identical to the first apply.
    const afterRedo = applyResolved(afterUndo, r.steps);
    expect(afterRedo).toEqual(afterApply);

    // The first-turn punt: B's turn_end carrying the SAME turnOrdinal (0) it was applied on
    // must NOT expire it.
    const sameTurn = statusCleanupSteps(afterApply, { kind: "turn_end", combatant: "B", turnOrdinal: 0 });
    expect(sameTurn).toEqual([]);

    // The duration bus expires Impaired at the end of B's GENUINELY next turn (eager-logged).
    const expire = statusCleanupSteps(afterApply, { kind: "turn_end", combatant: "B", turnOrdinal: 1 });
    const afterExpire = applyResolved(afterApply, expire);
    expect(afterExpire.combatants.B!.statuses).toEqual([]);
    // ...and that expiry round-trips too.
    expect(applyResolved(afterExpire, invertSteps(expire)).combatants.B!.statuses).toEqual([
      { name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
    ]);
  });
});

describe("E2 resolve — effects engine is opt-in (no config = A4 behavior)", () => {
  test("without an EffectsConfig, no on_hit trigger fires and no modifier folds", () => {
    const b = mech("B", { }, [CONCUSSION_WEAPON]);
    b.statuses = [{ name: "Impaired", expiry: { kind: "until_removed" } }];
    const s = arena(mech("A", {}, [CONCUSSION_WEAPON]), b);
    // No effects config → the overlay path is skipped entirely. A hit emits only the
    // A2 attack steps; the on_hit save never fires.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3])) }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });
});
