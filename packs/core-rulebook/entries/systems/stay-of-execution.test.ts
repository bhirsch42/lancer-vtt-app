/**
 * Entry test — `ms_stay_of_execution` (Long Rim), Quick Tech: "Choose yourself or another character
 * within Sensors and line of sight. Your target gains Immunity to all damage and effects from
 * external sources until the end of their next turn, at which point they become STUNNED until the
 * end of their following turn. … An unwilling character can ignore this effect with a successful
 * Systems save."
 *
 * Proves the PLANT half only, like Argonaut Shield and Projected Shield. The marker's own
 * behavior is `statuses/stay-of-execution.test.ts`'s job. "Quick Tech" is the plain `quick`
 * activation. A HOSTILE (unwilling) target rolls a Systems save and is marked only on a FAIL; the
 * carrier or a willing ally gets no save. The time freeze stays an open demand
 * (`enumerate_and_pause_all_active_statuses`).
 *
 * **Reachability** (`decisions/0083`): the fixture carries the entry in `base.equippedSystems`,
 * never `pilotEffectIds`, and `verifyEntryCarrier` checks that.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_stay_of_execution";
const SYSTEM_NAME = "Stay of Execution";

/** The activating combatant — carries `ms_stay_of_execution` WHERE A SYSTEM REALLY LIVES: `base.equippedSystems`. */
function systemCarrier(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [],
      equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: SYSTEM_NAME }],
      ...over,
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A save/status TARGET — no system of its own; `allegiance`/`save` vary per test. */
function target(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("ms_stay_of_execution — Quick (Tech) action plants the Stay of Execution marker, hostile-only Systems save", () => {
  const entry = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: entry };

  test("the shipped entry schema-validates as an if/hostile_to-gated force_save wrapping the plant", () => {
    expect(entry).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "if",
              cond: { op: "hostile_to", who: "target", relativeTo: "self" },
              then: [
                {
                  op: "force_save",
                  stat: "systems",
                  actor: "target",
                  on_fail: [{ op: "add_status", status: "Stay of Execution", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
                },
              ],
              else: [{ op: "add_status", status: "Stay of Execution", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
            },
          ],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(systemCarrier("A"), target("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const hacked: Combatant = {
      id: "A",
      kind: "mech",
      name: "A",
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], pilotEffectIds: [ENTITY_ID] },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    const state = arena(hacked, target("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("activating plants Stay of Execution on a WILLING ALLY (same side) — no save, expiring target_next_turn_end", () => {
    const state = arena(systemCarrier("A"), target("B"));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    // dice: [] — a willing ally never draws a save die; an empty scripted source proves it.
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([{ op: "status_add", target: "B", status: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" }]);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.statuses).toEqual([{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" }]);
  });

  test("RAW 'choose yourself' — self-targeting is never hostile to oneself, so no save either", () => {
    const state = arena(systemCarrier("A"));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "A" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([{ op: "status_add", target: "A", status: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" }]);
  });

  test("a HOSTILE (unwilling) target draws a Systems save; a FAIL plants the marker", () => {
    // defaultSaveDc = A's base.saveTarget ?? 10 = 10; B's save 0; d20=8 → total 8 < 10 → fail.
    const state = arena(systemCarrier("A"), target("B", { allegiance: "npc"}));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([8])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([
      { op: "save", actor: "B", against: "systems", d20: 8, accuracy: 0, bonus: 0, total: 8, dc: 10, result: "fail" },
      { op: "status_add", target: "B", status: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
    ]);
  });

  test("a HOSTILE (unwilling) target draws a Systems save; a PASS ignores the whole effect — the marker never lands", () => {
    // Same DC 10, save 0; d20=15 → total 15 >= 10 → pass.
    const state = arena(systemCarrier("A"), target("B", { allegiance: "npc"}));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([15])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "systems", d20: 15, accuracy: 0, bonus: 0, total: 15, dc: 10, result: "pass" }]);
  });
});
