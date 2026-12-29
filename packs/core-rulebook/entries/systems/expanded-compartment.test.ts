/**
 * Entry test — `ms_expanded_compartment`: "… You can hand over or take back control to or from them
 * as a protocol (following the same rules as pilot and AIs), but if they take over the controls
 * from you, the mech becomes Impaired and Slowed to reflect the lack of appropriate licenses and
 * integration."
 *
 * The passenger seat and "untargetable as if a pilot" have nothing to author: no capacity exists
 * in the engine, and no passenger is spawned. The entry is the Transfer Control protocol, a binary
 * `choose`: "hand_over" lands Impaired+Slowed on the mech (`until_removed`, sourced to the entry's
 * own id), and "take_back" lifts only those instances, so an Impaired from anything else survives.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type StatusAddStep,
  type StatusRemoveStep,
} from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_expanded_compartment";

function mech(id: string, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

const activate = (choice: "hand_over" | "take_back"): RequestActivate => ({
  type: "request_activate",
  actor: "A",
  action: ENTITY_ID,
  choices: { [ENTITY_ID]: choice },
});

describe("ms_expanded_compartment — Transfer Control protocol: hand over control adds Impaired+Slowed, taking it back lifts them", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the protocol/choose transfer action", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "protocol",
          effect: [
            {
              op: "choose",
              prompt: ENTITY_ID,
              options: [
                {
                  id: "hand_over",
                  label: "Hand over control to the passenger — the mech becomes Impaired and Slowed",
                  effect: [
                    { op: "add_status", status: "Impaired", until: { kind: "until_removed" }, target: "self", sourceOverride: ENTITY_ID },
                    { op: "add_status", status: "Slowed", until: { kind: "until_removed" }, target: "self", sourceOverride: ENTITY_ID },
                  ],
                },
                {
                  id: "take_back",
                  label: "Take back control from the passenger — the lack-of-licensure penalty lifts",
                  effect: [
                    { op: "if", cond: { op: "has_status", who: "self", status: "Impaired", source: { id: ENTITY_ID } }, then: [{ op: "remove_status", status: "Impaired", target: "self" }] },
                    { op: "if", cond: { op: "has_status", who: "self", status: "Slowed", source: { id: ENTITY_ID } }, then: [{ op: "remove_status", status: "Slowed", target: "self" }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("choose 'hand_over': the mech itself becomes Impaired and Slowed (until_removed)", () => {
    const state = arena(mech("A"));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolveActivate({ state, intent: activate("hand_over"), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds).toEqual([
      { op: "status_add", target: "A", status: "Impaired", expiry: { kind: "until_removed" }, source: ENTITY_ID },
      { op: "status_add", target: "A", status: "Slowed", expiry: { kind: "until_removed" }, source: ENTITY_ID },
    ]);
  });

  test("choose 'take_back' after a hand-over: both of the compartment's statuses lift off the mech", () => {
    const state = arena(mech("A", [
      { name: "Impaired", expiry: { kind: "until_removed" }, source: ENTITY_ID },
      { name: "Slowed", expiry: { kind: "until_removed" }, source: ENTITY_ID },
    ]));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolveActivate({ state, intent: activate("take_back"), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const removes = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    // Each removal records the live instance's facets (`ad-hoc-gm-rulings` D6) so undoing the
    // take-back restores the exact instances rather than default-expiry stand-ins.
    expect(removes).toEqual([
      { op: "status_remove", target: "A", status: "Impaired", expiry: { kind: "until_removed" }, source: ENTITY_ID },
      { op: "status_remove", target: "A", status: "Slowed", expiry: { kind: "until_removed" }, source: ENTITY_ID },
    ]);
  });

  test("'take_back' leaves an Impaired the compartment didn't give (an enemy's), and lifts its own Slowed", () => {
    const state = arena(mech("A", [
      { name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "enemy" },
      { name: "Slowed", expiry: { kind: "until_removed" }, source: ENTITY_ID },
    ]), mech("enemy"));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolveActivate({ state, intent: activate("take_back"), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove").map((s) => s.status)).toEqual(["Slowed"]);
  });

  test("control: choose 'take_back' when NOT Impaired/Slowed — idempotent no-op, no steps", () => {
    const state = arena(mech("A"));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolveActivate({ state, intent: activate("take_back"), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([]);
  });

  test("control: 'hand_over' called twice — the second call is idempotent (statuses already present, no duplicate steps)", () => {
    const state = arena(mech("A", [
      { name: "Impaired", expiry: { kind: "until_removed" } },
      { name: "Slowed", expiry: { kind: "until_removed" } },
    ]));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolveActivate({ state, intent: activate("hand_over"), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([]);
  });
});
