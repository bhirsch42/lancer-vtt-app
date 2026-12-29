/**
 * **The GM-override floor lives in settlement** (`event-engine-costs` D5, 5.2; `decisions/0209` §3):
 * "costs are spent normally, floored at zero"; on the unit's own turn the action spend and the
 * once-per-turn ledger, off it no action spend; Limited and granted pools floor at zero.
 *
 * One row per cost kind, each settled over an exhausted board under the three policies: the
 * gameplay door's (`rules`, legality already proved the spend), forced on the unit's turn, and
 * forced off it. The kinds whose spend is checked when it is proposed (a cap use, a charge pool, a
 * counter, a consumed status, a reaction: D2) never reach settlement unaffordable, so settlement
 * grounds them the same under every policy.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, loadedResourceKey, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { createResolutionLedger } from "../effects";
import { economyCommands, emitEvent, settleEvents, type GameEvent, type SpendPolicy } from "./gameEvents";

const POLICIES: [string, SpendPolicy][] = [
  ["rules", { kind: "rules" }],
  ["forced, on its turn", { kind: "forced", onTurn: true }],
  ["forced, off its turn", { kind: "forced", onTurn: false }],
];

/** A's turn is acting; every pool, rate, Loading weapon and Recharge item it carries is spent. */
function exhausted(): EncounterState {
  const a: Combatant = {
    id: "A",
    kind: "mech",
    name: "A",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: {
      hp: 20,
      heat: 0,
      resources: { [loadedResourceKey("w_load")]: 0 },
      affordanceState: { pool: { uses: 2 }, w_limited: { uses: 3 }, recharge: { discharged: true } },
    },
    statuses: [],
    pos: squareCell(0, 0),
  };
  let state = emptyEncounter("enc", "Arena");
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: a })).state;
  state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
  return { ...state, activation: { ...state.activation, actionRoundUses: { A: { rate: 1 } } } };
}

/** What settling one cost grounds under `policy`: its steps and its sibling commands. */
function settle(cost: GameEvent, policy: SpendPolicy): unknown[] {
  const state = exhausted();
  const ledger = createResolutionLedger("settles");
  emitEvent(ledger, cost);
  const settled = settleEvents(ledger, { state, overlay: undefined, policy });
  return [...settled.capSteps, ...settled.steps, ...(settled.reactions ?? []), ...economyCommands("gm", settled.economy)];
}

const SPEND_ACTION = { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" };
const EARMARK = { type: "apply_resolved", actorId: "gm", steps: [{ op: "resource_delta", target: "A", key: "free_action_use:skirmish", delta: -1 }], kind: "free_action_use_consume" };

/** [kind, cost, grounded under rules, forced on its turn, forced off it]. */
const TABLE: [string, GameEvent, unknown[], unknown[], unknown[]][] = [
  ["action points: the turn budget's, so only on the unit's turn", { kind: "action_points", carrier: "A", points: 1, actionId: "skirmish" }, [SPEND_ACTION], [SPEND_ACTION], []],
  ["the free-action earmark: the turn budget's, so only on the unit's turn", { kind: "earmark", carrier: "A", verb: "skirmish" }, [EARMARK], [EARMARK], []],
  [
    "a spent round rate: forced floors at zero",
    { kind: "action_use", carrier: "A", key: "rate", grain: "round", max: 1 },
    [{ type: "spend_action_use", actorId: "gm", combatantId: "A", actionId: "rate", grain: "round", max: 1 }],
    [],
    [],
  ],
  [
    "a spent Limited pool: forced floors at zero",
    { kind: "action_use", carrier: "A", key: "act", grain: "scene", max: 2, pool: "pool" },
    [{ type: "spend_action_use", actorId: "gm", combatantId: "A", actionId: "act", grain: "scene", max: 2, pool: "pool" }],
    [],
    [],
  ],
  ["a Limited weapon at its limit: floored under every policy", { kind: "weapon", carrier: "A", key: "w_limited", spend: "limited", limit: 3 }, [], [], []],
  ["an unloaded Loading weapon: nothing to unload", { kind: "weapon", carrier: "A", key: "w_load", spend: "loading" }, [], [], []],
  ["a discharged Recharge item: nothing to discharge", { kind: "weapon", carrier: "A", key: "recharge", spend: "discharge" }, [], [], []],
];

describe("one floor, in settlement (decisions/0209 §3)", () => {
  for (const [name, cost, ...expected] of TABLE) {
    describe(name, () => {
      POLICIES.forEach(([policyName, policy], i) => {
        test(policyName, () => expect(settle(cost, policy)).toEqual(expected[i]!));
      });
    });
  }

  test("a granted pool with room spends under force off the unit's turn: pools are not the turn budget", () => {
    expect(settle({ kind: "action_use", carrier: "A", key: "act", grain: "scene", max: 3, pool: "pool" }, { kind: "forced", onTurn: false })).toEqual([
      { type: "spend_action_use", actorId: "gm", combatantId: "A", actionId: "act", grain: "scene", max: 3, pool: "pool" },
    ]);
  });

  const PROPOSE_CHECKED: GameEvent[] = [
    { kind: "resource_cap_use", carrier: "A", key: "k" },
    { kind: "expend_charges", carrier: "A", pool: "pool", amount: 1 },
    { kind: "counter", carrier: "A", key: "repairs", delta: -1 },
    { kind: "consume_status", carrier: "A", status: "Lock On" },
    { kind: "reaction_use", carrier: "A", name: "brace" },
  ];
  for (const cost of PROPOSE_CHECKED) {
    test(`${cost.kind}: checked when proposed (D2), so settled the same under every policy`, () => {
      const [rules, ...forced] = POLICIES.map(([, policy]) => settle(cost, policy));
      expect(rules!.length).toBe(1);
      for (const f of forced) expect(f).toEqual(rules!);
    });
  }
});
