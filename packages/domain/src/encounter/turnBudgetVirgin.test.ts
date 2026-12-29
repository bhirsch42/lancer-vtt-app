/**
 * **The "must be done first" window** — `turnBudgetVirgin`, the ONE shared predicate behind
 * Ordnance's firing window (Core p.105), Protocol start-of-turn timing (p.62) and the same-Size
 * grapple tiebreak (p.69). Landed by `action-ordering-audit` Phase 1.2/1.3 (tracker D1/D3/D4).
 *
 * Two tiers here, and both are needed:
 *
 *   1. **Pure**, over hand-built `TurnBudget` literals — the predicate takes nothing else, so
 *      this tier can state the contract exhaustively (including the absent-`spent` legacy shape
 *      a pre-v14 blob carries before `coerceTurn` synthesizes one).
 *   2. **Driven through the real reducer**, so the claim is about what the engine actually
 *      writes rather than about literals a test author chose. This is where the D2 case lives:
 *      a grant ABSORBS a spend, so the remaining budget goes back to looking pristine and only
 *      the counter still sees it.
 *
 * **Non-circularity discipline** (`projects/action-ordering-audit.md` Phase 1): every "the
 * window is open" assertion is paired with a "still closed" from the same fixture. A predicate
 * hardcoded to `true` passes the first half of every test in this file and fails the second.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { squareCell } from "./types";
import type { Cell, Combatant, EncounterState, TurnBudget } from "./types";
import { ACTIONS_PER_TURN, turnBudgetVirgin } from "./model/actionEconomy";
import { freeActionUseKey } from "./model/actionEconomy";

const ACTOR = "gm";
const ORIGIN: Cell = squareCell(0, 0);

/** A square-shaped budget literal at the given counter — the pure tier's fixture. */
function budget(spent?: { actions: number; move: number }, rest: Partial<TurnBudget> = {}): TurnBudget {
  return { actions: ACTIONS_PER_TURN, move: 4, ...rest, ...(spent ? { spent } : {}) };
}

describe("turnBudgetVirgin — pure over TurnBudget", () => {
  test("a freshly reset budget is virgin; one spent action point closes it", () => {
    expect(turnBudgetVirgin(budget({ actions: 0, move: 0 }))).toBe(true);
    expect(turnBudgetVirgin(budget({ actions: 1, move: 0 }))).toBe(false);
  });

  test("spent MOVE closes it too — both legs, independently", () => {
    expect(turnBudgetVirgin(budget({ actions: 0, move: 1 }))).toBe(false);
    expect(turnBudgetVirgin(budget({ actions: 0, move: 0 }))).toBe(true);
  });

  test("an ABSENT counter reads as 0/0 — virgin, the legacy-blob shape", () => {
    // A pre-v14 persisted blob has no `spent` at all until `coerceTurn` synthesizes one. It must
    // read as virgin rather than throwing or reading as dirty…
    expect(turnBudgetVirgin(budget(undefined))).toBe(true);
    // …and the absence must not swallow a real counter that IS present.
    expect(turnBudgetVirgin(budget({ actions: 2, move: 0 }))).toBe(false);
  });

  test("it reads NEITHER the remaining budget NOR actionUses — the two legs D2/D4 removed", () => {
    // A budget RAISED above its allotment with nothing spent (Everest's Initiative, Overcharge)
    // is virgin, where the old `actions === ACTIONS_PER_TURN` equality read it as dirty…
    expect(turnBudgetVirgin(budget({ actions: 0, move: 0 }, { actions: ACTIONS_PER_TURN + 1 }))).toBe(true);
    // …and a stamped `actionUses` with nothing spent is virgin, where the old ledger leg closed
    // it. `actionUses` is untouched by this project (D4) — the window simply stopped reading it.
    expect(turnBudgetVirgin(budget({ actions: 0, move: 0 }, { actionUses: { everest_initiative: 1 } }))).toBe(true);
    // The paired refusals: neither exemption survives an actual spend.
    expect(turnBudgetVirgin(budget({ actions: 1, move: 0 }, { actions: ACTIONS_PER_TURN + 1 }))).toBe(false);
    expect(turnBudgetVirgin(budget({ actions: 1, move: 0 }, { actionUses: { skirmish: 1 } }))).toBe(false);
  });
});

// ── The same claims, driven through the real reducer ──────────────────────────────────

function mech(id: string, speed = 4): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** An NPC fixture — the second side, so a round can turn over. */
function npc(id: string): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 8, armor: 1, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc" },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos: null,
  };
}

function withCombatants(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc-window", "Turn-virgin window", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

/** An activated mech at the origin — a genuine `activate`-reset budget, counter at 0/0. */
function acting(c: Combatant = mech("p1")): EncounterState {
  let s = withCombatants(c);
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: c.id, to: ORIGIN })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: c.id })).state;
}

const windowOpen = (s: EncounterState) =>
  s.activation.turn.phase === "acting" ? turnBudgetVirgin(s.activation.turn.budget) : undefined;

describe("turnBudgetVirgin — driven through the reducer", () => {
  test("a fresh activation is open; a Skirmish's point spend closes it", () => {
    let s = acting();
    expect(windowOpen(s)).toBe(true);
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1, actionId: "skirmish" })).state;
    expect(windowOpen(s)).toBe(false);
  });

  test("THE D2 CASE — a grant absorbs the spend, so the remaining budget lies and the counter doesn't", () => {
    // Overcharge grants +1 action point and spends nothing: still open…
    let s = acting();
    s = unwrap(applyEncounter(s, { type: "grant_overcharge", actorId: ACTOR, combatantId: "p1" })).state;
    const raised = s.activation.turn.phase === "acting" ? s.activation.turn.budget : undefined;
    expect(raised?.actions).toBe(ACTIONS_PER_TURN + 1);
    expect(windowOpen(s)).toBe(true);
    // …then a Skirmish takes it back to exactly ACTIONS_PER_TURN, byte-identical to a pristine
    // turn on every field the OLD predicate read. Only the counter separates them, which is the
    // entire argument for `TurnBudget.spent` existing.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1, actionId: "skirmish" })).state;
    const absorbed = s.activation.turn.phase === "acting" ? s.activation.turn.budget : undefined;
    expect(absorbed?.actions).toBe(ACTIONS_PER_TURN);
    expect(absorbed?.move).toBe(4);
    expect(windowOpen(s)).toBe(false);
  });

  test("a grant-only zero-point activation leaves it open; the granted point, once SPENT, closes it", () => {
    let s = acting();
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, actionId: "everest_initiative" })).state;
    expect(windowOpen(s)).toBe(true);
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1, actionId: "skirmish" })).state;
    expect(windowOpen(s)).toBe(false);
  });

  test("an earmarked FREE Boost leaves it open (D1's knowing divergence); a PAID Boost closes it", () => {
    const earmarked = unwrap(
      applyEncounter(acting(), {
        type: "apply_resolved",
        actorId: ACTOR,
        steps: [{ op: "resource_delta", target: "p1", key: freeActionUseKey("boost"), delta: 1 }],
        kind: "test_seed",
      }),
    ).state;
    expect(windowOpen(unwrap(applyEncounter(earmarked, { type: "boost", actorId: ACTOR, combatantId: "p1" })).state)).toBe(true);
    expect(windowOpen(unwrap(applyEncounter(acting(), { type: "boost", actorId: ACTOR, combatantId: "p1" })).state)).toBe(false);
  });

  test("real movement closes it — and a grant_move that raises the pool without spending does not", () => {
    let granted = unwrap(applyEncounter(acting(), { type: "grant_move", actorId: ACTOR, combatantId: "p1", cells: 2 })).state;
    expect(windowOpen(granted)).toBe(true);
    granted = unwrap(applyEncounter(granted, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: squareCell(1, 0) })).state;
    expect(windowOpen(granted)).toBe(false);
  });

  test("a second activation reopens the window — the counter is per-turn, not per-encounter", () => {
    // Two sides, so the round can actually turn over (activation alternates sides).
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: ORIGIN })).state;
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "e1", to: squareCell(5, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 2, actionId: "barrage" })).state;
    expect(windowOpen(s)).toBe(false);
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expect(windowOpen(s)).toBe(true);
  });
});
