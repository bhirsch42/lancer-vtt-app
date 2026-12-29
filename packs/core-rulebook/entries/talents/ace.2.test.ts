/**
 * Entry test — `t_ace:2` (Ace rank 2, "Afterburners"): "When you Boost while flying, you may move
 * an additional 1d6 spaces, but take heat equal to half that amount."
 *
 * The clause fires after the Boost (`on: "action"`, `actionId: "boost"`), gated on Flying and on
 * the `optIn:ace_afterburners` consent. It rolls 1d6 once, `grant_move`s that many spaces onto the
 * move budget the Boost filled, and adds half of it, rounded up, as heat on the Ace.
 *
 * The goldens drive the real Boost through `refereeCommand` (the room's command path, which fires
 * `on_action_taken` after the Boost commits) and then a real `refereeMove`, so the extra spaces are
 * proven usable, not just recorded.
 *
 * **Reachability (`decisions/0083`):** a talent lives in `base.pilotEffectIds`; `verifyEntryCarrier`
 * accepts that vector, and `previewOptInActionRiders` (the same `gatherHandlersAt(family:
 * "action")` the fire site uses) surfaces the checkbox on the carrier's Boost row.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import type { LoadedOverlay } from "@lancer-vtt/rules";
import { previewOptInActionRiders, refereeCommand, refereeMove, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_ace:2";
const RIDER_NAME = "ace_afterburners";
const OPT_IN_KEY = `optIn:${RIDER_NAME}`;
const OPT_IN = { [OPT_IN_KEY]: "true" };

/** A Speed 4 mech carrying the talent where a talent really lives, `base.pilotEffectIds`. */
function ace(id: string, opts: { flying?: boolean; pilotEffectIds?: string[] } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(0, 0),
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons: [],
      pilotEffectIds: opts.pilotEffectIds ?? [ENTITY_ID],
    },
    current: { hp: 10, heat: 0 },
    statuses: opts.flying ? [{ name: "Flying", expiry: { kind: "until_removed" } }] : [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 20 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** The carrier on its own turn, before any action. */
const onTurn = (c: Combatant): EncounterState => unwrap(applyEncounter(arena(c), { type: "activate_unit", actorId: "gm", combatantId: c.id })).state;

const moveLeft = (s: EncounterState) => (s.activation.turn.phase === "acting" ? s.activation.turn.budget.move : null);
const heat = (s: EncounterState) => s.combatants["A"]!.current.heat;

describe("t_ace:2 — Afterburners (Boost while Flying: +1d6 move, half as heat)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  function boost(state: EncounterState, args: { dice: number[]; choices?: Record<string, string>; overlay?: LoadedOverlay }) {
    const plan = refereeCommand(state, { type: "boost", actorId: "gm", combatantId: "A", ...(args.choices ? { choices: args.choices } : {}) }, { actorId: "gm", dice: scriptedDiceSource(args.dice), overlay: args.overlay ?? overlay });
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  }

  test("the entry is one Boost-gated, Flying-gated, opt-in clause that rolls 1d6 into move and half into heat", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "action",
          match: { family: "action", actionId: "boost" },
          condition: { op: "has_status", who: "self", status: "Flying" },
          requiresOptIn: true,
          name: RIDER_NAME,
          optInDefault: false,
          effect: [
            {
              op: "roll",
              count: 1,
              sides: 6,
              threshold: 1,
              bind: "afterburn",
              on_hit: [
                { op: "grant_move", cells: { rolled: "afterburn" } },
                { op: "add_heat", target: "self", amount: { rolled: "afterburn", mult: 0.5 } },
              ],
            },
          ],
        },
      ],
    });
  });

  // ── reachability ────────────────────────────────────────────────────────────────────

  test("reachability: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier accepts it", () => {
    expect(verifyEntryCarrier({ state: arena(ace("A", { flying: true })), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "talent" });
  });

  test("the real gather surfaces the Afterburners checkbox on the carrier's Boost row (optInDefault false)", () => {
    // `previewOptInActionRiders` never evaluates `condition`, so a grounded Ace sees the box too;
    // the Flying gate applies at fire time (below).
    expect(previewOptInActionRiders({ state: arena(ace("A")), carrierId: "A", overlay })).toEqual({
      boost: [{ key: OPT_IN_KEY, name: RIDER_NAME, optInDefault: false }],
    });
  });

  test("control: a mech without the talent gets no checkbox", () => {
    expect(previewOptInActionRiders({ state: arena(ace("A", { flying: true, pilotEffectIds: [] })), carrierId: "A", overlay })).toEqual({});
  });

  // ── the golden: the real Boost, then a real move ───────────────────────────────────

  test("GOLDEN: a Flying Ace that Boosts with Afterburners on and rolls 5 has Speed + Speed + 5 = 13 spaces and takes 3 heat (half of 5, rounded up)", () => {
    const after = boost(onTurn(ace("A", { flying: true })), { dice: [5], choices: OPT_IN });
    expect(moveLeft(after)).toBe(13);
    expect(heat(after)).toBe(3);
  });

  test("GOLDEN: the extra spaces are usable — the Ace moves 13 spaces in one move after the Boost", () => {
    const after = boost(onTurn(ace("A", { flying: true })), { dice: [5], choices: OPT_IN });
    const moved = refereeMove(after, { type: "request_move", combatantId: "A", to: squareCell(13, 0) }, { actorId: "gm", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
    expect(moved.rejection).toBeUndefined();
    expect(moved.finalState.combatants["A"]!.pos).toEqual(squareCell(13, 0));
  });

  test("a roll of 2 adds 2 spaces and 1 heat", () => {
    const after = boost(onTurn(ace("A", { flying: true })), { dice: [2], choices: OPT_IN });
    expect(moveLeft(after)).toBe(10);
    expect(heat(after)).toBe(1);
  });

  // ── a drop past the bare Boost ring auto-Boosts with Afterburners (`auto-boost-bonus-move-reach`) ──

  const drop = (state: EncounterState, args: { x: number; dice: number[]; choices?: Record<string, string> }) =>
    refereeMove(state, { type: "request_move", combatantId: "A", to: squareCell(args.x, 0), ...(args.choices ? { choices: args.choices } : {}) }, { actorId: "gm", dice: scriptedDiceSource(args.dice), overlay, checkpointConsumers: [] });

  test("GOLDEN: a drop only Afterburners reaches (11 spaces, bare Boost reach 8) Boosts, rolls 5, and moves there", () => {
    const moved = drop(onTurn(ace("A", { flying: true })), { x: 11, dice: [5], choices: OPT_IN });
    expect(moved.rejection).toBeUndefined();
    expect(moved.finalState.combatants["A"]!.pos).toEqual(squareCell(11, 0));
    expect(moveLeft(moved.finalState)).toBe(2);
    expect(heat(moved.finalState)).toBe(3);
  });

  test("GOLDEN: when the roll falls short of the drop, the Boost and its roll stand and the Ace stays put with the move it rolled", () => {
    const moved = drop(onTurn(ace("A", { flying: true })), { x: 12, dice: [2], choices: OPT_IN });
    expect(moved.rejection).toBeUndefined();
    expect(moved.finalState.combatants["A"]!.pos).toEqual(squareCell(0, 0));
    expect(moveLeft(moved.finalState)).toBe(10);
    expect(heat(moved.finalState)).toBe(1);
  });

  test("control: the same drop without the opt-in is refused, and nothing is Boosted", () => {
    const state = onTurn(ace("A", { flying: true }));
    const moved = drop(state, { x: 11, dice: [5] });
    expect(moved.rejection).toBeDefined();
    expect(moveLeft(moved.finalState)).toBe(4);
  });

  test("control: a grounded Ace's drop past the bare ring is refused even opted in", () => {
    const moved = drop(onTurn(ace("A")), { x: 11, dice: [5], choices: OPT_IN });
    expect(moved.rejection).toBeDefined();
    expect(heat(moved.finalState)).toBe(0);
  });

  // ── the wrong carrier, and every gate, gets a plain Boost ───────────────────────────

  test("WRONG CARRIER: the same Flying Boost on a mech without the talent is a plain Boost — 8 spaces, no heat, and the 13-space move is refused", () => {
    const after = boost(onTurn(ace("A", { flying: true, pilotEffectIds: [] })), { dice: [5], choices: OPT_IN });
    expect(moveLeft(after)).toBe(8);
    expect(heat(after)).toBe(0);
    const moved = refereeMove(after, { type: "request_move", combatantId: "A", to: squareCell(13, 0) }, { actorId: "gm", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
    expect(moved.rejection).toBeDefined();
  });

  test("the Flying gate: a grounded Ace's Boost is plain", () => {
    const after = boost(onTurn(ace("A")), { dice: [5], choices: OPT_IN });
    expect(moveLeft(after)).toBe(8);
    expect(heat(after)).toBe(0);
  });

  test("the consent gate: no recorded opt-in, or a decline, is a plain Boost", () => {
    for (const choices of [undefined, { [OPT_IN_KEY]: "false" }]) {
      const after = boost(onTurn(ace("A", { flying: true })), { dice: [5], ...(choices ? { choices } : {}) });
      expect(moveLeft(after)).toBe(8);
      expect(heat(after)).toBe(0);
    }
  });

  test("control: without the entry in the overlay the carrier's Boost is plain", () => {
    const after = boost(onTurn(ace("A", { flying: true })), { dice: [5], choices: OPT_IN, overlay: SEED_OVERLAY });
    expect(moveLeft(after)).toBe(8);
    expect(heat(after)).toBe(0);
  });
});
