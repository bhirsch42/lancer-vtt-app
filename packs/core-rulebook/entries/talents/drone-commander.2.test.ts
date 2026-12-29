/**
 * Entry test — `t_drone_commander:2` (Drone Commander rank 2, "Energized Swarm").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_drone_commander.ranks[1]; Core p.93): "1/round,
 * when you make an attack that consumes the LOCK ON condition, your DRONES immediately emit a
 * vicious pulse of energy. All characters of your choice within Burst 1 areas centered on each of
 * your drones take 1d6 Energy damage. Each character can only be affected by the pulse from one
 * drone, even if the areas overlap."
 *
 * The board (square grid): A (the attacker, carrying the talent) at (0,0) shoots B (hostile, Lock
 * On) at (6,0). A's drones D1 at (5,1) and D2 at (7,1) both hold B in their Burst 1. E (hostile) at
 * (8,2) is in D2's only, F (allied) at (4,2) in D1's only. A's Destroyed drone DX at (10,1) has X
 * (hostile) at (10,0) beside it, and B's own drone BD at (0,5) has W (hostile) at (0,6) beside it:
 * neither X nor W is offered.
 *
 * Dice order: d20, then Lock On's +1 accuracy d6 (only while the target carries Lock On), then the
 * weapon's damage die on a hit, then the pulse's one d6.
 */
import { describe, expect, test } from "bun:test";
import { resourceCapKey, squareCell, type Cell, type Combatant, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "t_drone_commander:2";
const CAP_KEY = resourceCapKey(ENTITY_ID);
const PROMPT = "t_drone_commander:2#pulse";
const LOCK_ON: Combatant["statuses"] = [{ name: "Lock On", expiry: { kind: "until_removed" } }];

const RIFLE: WeaponProfile = {
  id: "mw_plain_rifle",
  name: "Plain Rifle",
  type: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function drone(id: string, pos: Cell, opts: { owner: string; destroyed?: true }): Combatant {
  const { owner } = opts;
  const c = combatant(id, { allegiance: owner === "A" ? "pc" : "npc", pos, maxHp: 5, size: 0.5, ...(opts.destroyed ? { statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] } : {}) });
  return { ...c, kind: "drone", deployedFrom: { combatantId: owner, entryId: "ms_hive_drone" } };
}

type FieldOpts = { lockOn?: boolean; resources?: Record<string, number>; drones?: boolean; talentOn?: "A" | "B"; attackerAt?: Cell };

function field(opts: FieldOpts = {}) {
  const { lockOn = true, resources, drones = true, talentOn = "A", attackerAt = squareCell(0, 0) } = opts;
  const talent = (id: string) => (talentOn === id ? { pilotEffectIds: [ENTITY_ID] } : {});
  return arena(
    combatant("A", { weapons: [RIFLE], pos: attackerAt, resources, ...talent("A") }),
    combatant("B", { allegiance: "npc", pos: squareCell(6, 0), statuses: lockOn ? LOCK_ON : [], ...talent("B") }),
    combatant("E", { allegiance: "npc", pos: squareCell(8, 2) }),
    combatant("F", { pos: squareCell(4, 2) }),
    combatant("X", { allegiance: "npc", pos: squareCell(10, 0) }),
    combatant("W", { allegiance: "npc", pos: squareCell(0, 6) }),
    drone("BD", squareCell(0, 5), { owner: "B" }),
    ...(drones ? [drone("D1", squareCell(5, 1), { owner: "A" }), drone("D2", squareCell(7, 1), { owner: "A" }), drone("DX", squareCell(10, 1), { owner: "A", destroyed: true })] : []),
  );
}

const shipped = loadEntry(ENTITY_ID);
const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

function fire(args: FieldOpts & { dice: number[]; choices?: Record<string, string>; overlay?: Record<string, OverlayEntry>; interactive?: true }) {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RIFLE.id, accuracy: 0, ...(args.choices ? { choices: args.choices } : {}) };
  return resolve({
    state: field(args),
    intent,
    input: diceInputSource(scriptedDiceSource(args.dice)),
    actorId: "authority",
    effects: { overlay: args.overlay ?? overlay, ...(args.interactive ? { interactive: true } : {}) },
  });
}

const shot = (args: Parameters<typeof fire>[0]): Resolved => resolvedOrThrow(fire(args));
/** The energy damage the pulse dealt, per target (the rifle's is kinetic). */
const pulseDamage = (r: Resolved): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const s of r.steps as ResolvedStep[]) if (s.op === "damage" && s.dtype === "energy" && s.target !== undefined) out[s.target] = (out[s.target] ?? 0) + s.final;
  return out;
};

describe("t_drone_commander:2 — Energized Swarm: 1/round, an attack that consumes Lock On pulses 1d6 energy around each of your drones", () => {
  test("shape: the Lock-On-consume trigger, attacker-only and 1/round, rolls once and picks any characters around the attacker's own drones", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "resolved", consumes: "Lock On" },
          condition: { op: "attacker_is", who: "self" },
          consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          effect: [
            {
              op: "roll",
              count: 1,
              sides: 6,
              threshold: 0,
              bind: "energized_swarm",
              on_hit: [
                {
                  op: "choose_from_area",
                  prompt: PROMPT,
                  in: { shape: "disk", size: 1, origin: "own_drones", select: "character" },
                  as: "target",
                  include_self: true,
                  count: "any",
                  effect: [{ op: "damage", amount: { rolled: "energized_swarm" }, dtype: "energy", target: "target" }],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("reachability: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier ACCEPTS it", () => {
    expect(verifyEntryCarrier({ state: field(), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "talent" });
  });

  test("the pick is a board multi-pick of every character in the union of the Burst 1 areas, B (in two) offered once", () => {
    const r = fire({ dice: [10, 2, 4, 5], choices: { "consume:Lock On": "consume" }, interactive: true });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.promptId).toBe(PROMPT);
    expect(r.answerKind).toBe("combatants");
    // X (beside the Destroyed drone), W (beside B's drone) and A (beside neither) are not offered.
    expect(r.options.map((o) => o.id)).toEqual(["B", "D1", "D2", "E", "F"]);
  });

  test("POSITIVE (the golden): one roll for all, B in two areas takes it once, E takes the same roll, and the round budget is spent", () => {
    // d20=10, Lock On d6=2 -> 14 vs EVA 8: a hit; rifle 1d6=4 kinetic; the pulse d6=5. A second
    // pulse roll would run the script dry and throw.
    const r = shot({ dice: [10, 2, 4, 5], choices: { [PROMPT]: "B,E" } });
    expect(toHitStepOf(r).result).toBe("hit");
    expect(pulseDamage(r)).toEqual({ B: 5, E: 5 });
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("POSITIVE: a MISS that consumes Lock On still pulses (RAW: \"an attack that consumes\", not a hit)", () => {
    // d20=1, Lock On d6=1 -> 4 < EVA 8: a miss; the pulse d6=3.
    const r = shot({ dice: [1, 1, 3], choices: { [PROMPT]: "F" } });
    expect(toHitStepOf(r).result).toBe("miss");
    expect(pulseDamage(r)).toEqual({ F: 3 });
  });

  test("the attacker standing beside its own drone is offered too (\"characters of your choice\")", () => {
    const r = fire({ attackerAt: squareCell(4, 0), dice: [10, 2, 4, 5], choices: { "consume:Lock On": "consume" }, interactive: true });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.options.map((o) => o.id)).toEqual(["A", "B", "D1", "D2", "E", "F"]);
  });

  test("an answer naming a character outside the areas is ignored", () => {
    const r = shot({ dice: [10, 2, 4, 5], choices: { [PROMPT]: "X,W,E" } });
    expect(pulseDamage(r)).toEqual({ E: 5 });
  });

  test("NEGATIVE: a hit on a target WITHOUT Lock On fires nothing", () => {
    const r = shot({ lockOn: false, dice: [10, 4], choices: { [PROMPT]: "B,E" } });
    expect(toHitStepOf(r).result).toBe("hit");
    expect(pulseDamage(r)).toEqual({});
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("NEGATIVE: the attacker KEEPS Lock On, so nothing is consumed and nothing pulses", () => {
    const r = shot({ dice: [10, 4], choices: { "consume:Lock On": "keep", [PROMPT]: "B,E" } });
    expect(pulseDamage(r)).toEqual({});
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("NEGATIVE (1/round): with the budget spent, a second Lock-On-consuming hit still consumes Lock On but does not pulse", () => {
    const r = shot({ resources: { [CAP_KEY]: 1 }, dice: [10, 2, 4], choices: { [PROMPT]: "B,E" } });
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === "Lock On" && s.target === "B")).toBe(true);
    expect(pulseDamage(r)).toEqual({});
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("NEGATIVE: with no drones deployed nobody is offered or damaged; the 1/round is still spent (driver pick: RAW-literal)", () => {
    const r = shot({ drones: false, dice: [10, 2, 4, 5], choices: { [PROMPT]: "B,E" } });
    expect(pulseDamage(r)).toEqual({});
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("NEGATIVE: the talent on the DEFENDER does not pulse when the attacker consumes the defender's Lock On", () => {
    const r = shot({ talentOn: "B", dice: [1, 1], choices: { [PROMPT]: "E" } });
    expect(toHitStepOf(r).result).toBe("miss");
    expect(pulseDamage(r)).toEqual({});
  });

  test("control: the same hit with the entity OUT of the overlay consumes Lock On but does not pulse", () => {
    const r = shot({ dice: [10, 2, 4], choices: { [PROMPT]: "B,E" }, overlay: { ...SEED_OVERLAY } });
    expect(pulseDamage(r)).toEqual({});
  });
});
