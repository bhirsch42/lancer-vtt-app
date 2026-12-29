/**
 * Entry test — `t_spotter:2` (Spotter rank 2, "[rules text omitted]
 * not move and took the Lock On Quick Tech action, you may Lock On once as a free action.
 * Additionally, when you Lock On, you learn your target's Armor, Speed, Evasion, E-Defense, Mech
 * Skills, and current HP, and can share this information with allies."
 *
 * The goldens drive the real table path: a `request_activate` Lock On through `refereeIntent`
 * (which fires `on_action_taken` with `verb: "lock_on"` and the Lock On's target), a
 * `request_move` through `refereeMove`, and `request_end_turn` through `refereeEndTurn`, which
 * halts on the turn-end prompts and resolves once they are answered.
 *
 * **Reachability (`decisions/0083`):** the talent rides `base.pilotEffectIds`, and
 * `verifyEntryCarrier` accepts it.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import type { GenericResolutionIntent, LoadedOverlay } from "@lancer-vtt/rules";
import { refereeEndTurn, refereeIntent, refereeMove, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_spotter:2";

function mech(id: string, opts: { pos: [number, number]; allegiance?: "pc" | "npc"; pilotEffectIds?: string[] }): Combatant {
  return {
    id,
    kind: opts.allegiance === "npc" ? "npc" : "mech",
    name: id,
    pos: squareCell(...opts.pos),
    base: {
      allegiance: opts.allegiance ?? "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 1,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      sensors: 10,
      weapons: [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** The Spotter A at (0,0) on its turn; hostiles B (3,0) and C (6,0), both within Sensors 10. */
function onTurn(pilotEffectIds: string[] = [ENTITY_ID]): EncounterState {
  let s = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 20 };
  for (const c of [mech("A", { pos: [0, 0], pilotEffectIds }), mech("B", { pos: [3, 0], allegiance: "npc" }), mech("C", { pos: [6, 0], allegiance: "npc" })]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

const hasLockOn = (s: EncounterState, id: string) => s.combatants[id]!.statuses.some((x) => x.name === "Lock On");
const disclosure = (s: EncounterState, id: string) => s.combatants[id]!.disclosure;

describe("t_spotter:2 — Panopticon (Lock On reveals stats; a still Spotter Locks On again free at turn end)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  function lockOn(state: EncounterState, target: string, ov: LoadedOverlay = overlay): EncounterState {
    const intent = { type: "request_activate", actor: "A", action: "act_lock_on", target } as GenericResolutionIntent;
    const plan = refereeIntent(state, intent, { actorId: "A", dice: scriptedDiceSource([]), overlay: ov, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  }

  function endTurn(state: EncounterState, choices?: Record<string, string>, ov: LoadedOverlay = overlay) {
    return refereeEndTurn(state, { type: "request_end_turn", combatantId: "A", ...(choices ? { choices } : {}) }, { actorId: "A", dice: scriptedDiceSource([]), overlay: ov });
  }

  test("reachability: the talent rides base.pilotEffectIds and verifyEntryCarrier accepts it", () => {
    expect(verifyEntryCarrier({ state: onTurn(), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "talent" });
  });

  // ── the reveal ──────────────────────────────────────────────────────────────────────

  test("GOLDEN (reveal): the Spotter's Lock On sets its target's disclosure to full, and leaves the bystander alone", () => {
    const after = lockOn(onTurn(), "B");
    expect(hasLockOn(after, "B")).toBe(true);
    expect(disclosure(after, "B")).toBe("full");
    expect(disclosure(after, "C")).toBeUndefined();
  });

  test("WRONG CARRIER (reveal): a mech without the talent Locks On and learns nothing", () => {
    const after = lockOn(onTurn([]), "B");
    expect(hasLockOn(after, "B")).toBe(true);
    expect(disclosure(after, "B")).toBeUndefined();
  });

  test("the verb gate: a Scan is a Quick Tech too, but not a Lock On, so Panopticon plants nothing", () => {
    const intent = { type: "request_activate", actor: "A", action: "act_scan", target: "B" } as GenericResolutionIntent;
    const after = refereeIntent(onTurn(), intent, { actorId: "A", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] }).finalState;
    expect(after.combatants["A"]!.statuses.map((x) => x.name)).toEqual([]);
  });

  // ── the free Lock On at turn end ────────────────────────────────────────────────────

  test("GOLDEN (free Lock On): a Spotter that Locked On and did not move is asked at End Turn, then picks C, which gains Lock On and the reveal", () => {
    const locked = lockOn(onTurn(), "B");
    const asked = endTurn(locked);
    expect(asked.needsDecision?.promptId).toBe("panopticon");
    expect(asked.needsDecision?.who).toBe("A");
    const picking = endTurn(locked, { panopticon: "lock_on" });
    expect(picking.needsDecision?.promptId).toBe("panopticon_target");
    expect(picking.needsDecision?.options?.map((o) => o.id)).toEqual(["B", "C"]);
    const done = endTurn(locked, { panopticon: "lock_on", panopticon_target: "C" });
    expect(done.rejection).toBeUndefined();
    expect(done.needsDecision).toBeUndefined();
    expect(hasLockOn(done.finalState, "C")).toBe(true);
    expect(disclosure(done.finalState, "C")).toBe("full");
    expect(done.finalState.combatants["A"]!.statuses.map((x) => x.name)).toEqual([]);
  });

  test("the may: answering Skip ends the turn with no second Lock On", () => {
    const done = endTurn(lockOn(onTurn(), "B"), { panopticon: "skip" });
    expect(done.needsDecision).toBeUndefined();
    expect(hasLockOn(done.finalState, "C")).toBe(false);
    expect(done.finalState.combatants["A"]!.statuses.map((x) => x.name)).toEqual([]);
  });

  test("did not move: a Spotter that moved before its Lock On is not asked", () => {
    const moved = refereeMove(onTurn(), { type: "request_move", combatantId: "A", to: squareCell(0, 1) }, { actorId: "A", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
    expect(moved.rejection).toBeUndefined();
    const done = endTurn(lockOn(moved.finalState, "B"));
    expect(done.needsDecision).toBeUndefined();
    expect(hasLockOn(done.finalState, "C")).toBe(false);
  });

  test("did not move: a Spotter that moves after its Lock On loses the free one", () => {
    const moved = refereeMove(lockOn(onTurn(), "B"), { type: "request_move", combatantId: "A", to: squareCell(0, 1) }, { actorId: "A", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
    expect(moved.rejection).toBeUndefined();
    const done = endTurn(moved.finalState);
    expect(done.needsDecision).toBeUndefined();
    expect(hasLockOn(done.finalState, "C")).toBe(false);
  });

  test("took Lock On: a Spotter that never Locked On is not asked", () => {
    const done = endTurn(onTurn());
    expect(done.needsDecision).toBeUndefined();
  });

  test("WRONG CARRIER (free Lock On): a still mech without the talent that Locked On is not asked", () => {
    const done = endTurn(lockOn(onTurn([]), "B"), undefined, SEED_OVERLAY);
    expect(done.needsDecision).toBeUndefined();
    expect(hasLockOn(done.finalState, "C")).toBe(false);
  });
});
