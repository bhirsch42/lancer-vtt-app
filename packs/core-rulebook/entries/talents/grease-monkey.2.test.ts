/**
 * Entry test — `t_grease_monkey:2` (Grease Monkey rank 2, Machine Bond): "When you STABILIZE, you
 * clear all IMPAIRED, JAMMED, IMMOBILIZED, SLOWED, and LOCK ON conditions that weren't caused
 * by your own systems, talents, etc."
 *
 * **The shape:** ONE `triggered` clause, `on: "action"`, `match:
 * { family: "action", actionId: "stabilize" }`, gated `or(has_status self ×5)`, whose body is
 * five `remove_status { target: "self", exceptSource: "self" }` atoms. The
 * Stabilize trigger is real: a `request_stabilize` intent derives the ledger id `"stabilize"` (`actionIdForIntent`), and `refereeIntent`'s
 * `fireActionTaken` hands that id to `resolveActionTakenTrigger`, which gathers a talent's
 * `on:"action"` handlers off `base.pilotEffectIds`. The "weren't caused by your own systems"
 * carve-out is `exceptSource` (`ll1-features` 9.1).
 *
 * **Reachability convention** (`decisions/0083`): the fixture carries the entry via
 * `base.pilotEffectIds` — WHERE A TALENT REALLY LIVES — verified by `verifyEntryCarrier`. The
 * fire is driven through the REAL `resolveActionTakenTrigger` (the same call the referee's
 * `fireActionTaken` makes), never by hand-stamping a status removal; the join from a real
 * `request_stabilize` to the `"stabilize"` id is pinned separately via `actionIdForIntent`.
 *
 * **This test proves:** (1) the shape; (2) the carrier vector; (3) the intent→actionId join; (4) POSITIVE: a
 * Stabilize fire clears exactly the five listed conditions (and none other — Shredded/Exposed
 * survive); (5) NEGATIVE: a different action
 * (Boost) by the same conditioned carrier fires nothing; a carrier holding none of the five
 * (only Shredded, or nothing at all) fires nothing — no steps, no advisory; without the entry
 * in the overlay nothing fires; (6) RAW's carve-out: a SELF-sourced Slowed survives while an
 * enemy-sourced Impaired clears.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type StatusRemoveStep } from "@lancer-vtt/domain";
import {
  actionIdForIntent,
  diceInputSource,
  resolveActionTakenTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
  verifyEntryCarrier,
  type EffectsConfig,
} from "@lancer-vtt/rules";
import type { RequestStabilize } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_grease_monkey:2";
const GM = "gm";

/** A hostile-applied condition instance (source = the enemy "B"), the ordinary RAW case. */
function fromEnemy(name: string): Combatant["statuses"][number] {
  return { name, expiry: { kind: "save_ends" }, source: "B" };
}

/** The talent carrier — carries Machine Bond WHERE A TALENT REALLY LIVES: `base.pilotEffectIds`. */
function carrier(statuses: Combatant["statuses"] = []): Combatant {
  return {
    id: "A",
    kind: "mech",
    name: "A",
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], pilotEffectIds: [ENTITY_ID] },
    current: { hp: 20, heat: 0 },
    statuses,
  };
}

function enemy(): Combatant {
  return {
    id: "B",
    kind: "npc",
    name: "B",
    base: { allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

const removals = (steps: readonly { op: string }[]) => steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
const statusNames = (state: EncounterState, id: string) => state.combatants[id]!.statuses.map((s) => s.name).sort();

describe("t_grease_monkey:2 — Machine Bond clears the five listed conditions on a Stabilize (action-family fire)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } };

  /** The REAL fire: `resolveActionTakenTrigger` with the id the referee derives for a Stabilize. */
  function fire(state: EncounterState, actionId = "stabilize", overlay = EFFECTS.overlay) {
    return resolveActionTakenTrigger({ state, carrierId: "A", actionId, input: diceInputSource(scriptedDiceSource([])), overlay });
  }

  test("the entry is ONE action-family clause keyed on 'stabilize'", () => {
    expect(shipped.effects).toHaveLength(1);
    expect(shipped.effects[0]).toMatchObject({ kind: "triggered", on: "action", match: { family: "action", actionId: "stabilize" } });
  });

  test("reachability convention: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier ACCEPTS it", () => {
    const verdict = verifyEntryCarrier({ state: arena(carrier(), enemy()), combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "talent" });
  });

  test("the join: a real request_stabilize derives the action id 'stabilize' — the id fireActionTaken hands to this fire", () => {
    const intent: RequestStabilize = { type: "request_stabilize", actor: "A", primary: "cool" };
    expect(actionIdForIntent(intent)).toBe("stabilize");
  });

  test("POSITIVE: a Stabilize fire clears EXACTLY Impaired/Jammed/Immobilized/Slowed/Lock On — Shredded and Exposed survive", () => {
    let state = arena(
      carrier([fromEnemy("Impaired"), fromEnemy("Jammed"), fromEnemy("Immobilized"), fromEnemy("Slowed"), fromEnemy("Lock On"), fromEnemy("Shredded"), { name: "Exposed", expiry: { kind: "until_removed" } }]),
      enemy(),
    );
    const r = fire(state);
    if (r === null) throw new Error("expected the Stabilize action-family fire to resolve, got null");
    expect(removals(r.steps)).toEqual([
      { op: "status_remove", target: "A", status: "Impaired", expiry: { kind: "save_ends" }, source: "B" },
      { op: "status_remove", target: "A", status: "Jammed", expiry: { kind: "save_ends" }, source: "B" },
      { op: "status_remove", target: "A", status: "Immobilized", expiry: { kind: "save_ends" }, source: "B" },
      { op: "status_remove", target: "A", status: "Slowed", expiry: { kind: "save_ends" }, source: "B" },
      { op: "status_remove", target: "A", status: "Lock On", expiry: { kind: "save_ends" }, source: "B" },
    ]);
    expect(r.steps).toHaveLength(5); // nothing but the five removals — no heat, no HP, no other status touched.

    state = unwrap(applyEncounter(state, r.command)).state;
    expect(statusNames(state, "A")).toEqual(["Exposed", "Shredded"]);
  });

  test("POSITIVE (partial set): a carrier holding ONLY Lock On clears just that one", () => {
    const r = fire(arena(carrier([fromEnemy("Lock On")]), enemy()));
    if (r === null) throw new Error("expected a fired resolution, got null");
    expect(removals(r.steps).map((s) => s.status)).toEqual(["Lock On"]);
  });

  test("NEGATIVE (outside the window): the SAME conditioned carrier taking a different action (Boost) fires nothing", () => {
    const state = arena(carrier([fromEnemy("Impaired"), fromEnemy("Lock On")]), enemy());
    expect(fire(state, "boost")).toBeNull();
    expect(fire(state, "overcharge")).toBeNull();
  });

  test("NEGATIVE (before the condition): a carrier holding NONE of the five (only Shredded) fires nothing", () => {
    expect(fire(arena(carrier([fromEnemy("Shredded")]), enemy()))).toBeNull();
    expect(fire(arena(carrier([]), enemy()))).toBeNull();
  });

  test("control: without the entry in the overlay, a conditioned Stabilize clears nothing", () => {
    expect(fire(arena(carrier([fromEnemy("Impaired"), fromEnemy("Slowed")]), enemy()), "stabilize", SEED_OVERLAY)).toBeNull();
  });

  test("RAW's carve-out: a SELF-sourced Slowed survives the Stabilize; the enemy's Impaired clears", () => {
    let state = arena(carrier([{ name: "Slowed", expiry: { kind: "until_removed" }, source: "A" }, fromEnemy("Impaired")]), enemy());
    const r = fire(state);
    if (r === null) throw new Error("expected a fired resolution, got null");
    expect(removals(r.steps).map((s) => s.status)).toEqual(["Impaired"]);
    state = unwrap(applyEncounter(state, r.command)).state;
    expect(statusNames(state, "A")).toEqual(["Slowed"]);
  });
});
