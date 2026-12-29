/**
 * `resolveActivate`'s three-way `disposition` (`decisions/0162`) — pure over `(state, intent,
 * overlay)`, so the class boundaries are pinned here rather than in a room. The room-tier half (the
 * economy fold runs for `ran` and not for the other two) is
 * `backend/src/zeroStepActivationEconomy.integration.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, grantedAffordance, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";
import { diceInputSource, resolveActivate, type Resolved } from "./resolve";

const GATE = "Synth Gate";
const gate = { op: "not" as const, pred: { op: "has_status" as const, who: "self" as const, status: GATE } };
const bump = { op: "add_resource" as const, key: "bumped", delta: 1, target: "self" as const };
const emptyBlast = { op: "for_each" as const, as: "target" as const, in: { origin: "site" as const, select: "character" as const, shape: "disk" as const, size: 1 }, effect: [bump] };
const paint = {
  op: "choose" as const,
  prompt: "paint",
  options: [
    { id: "use", effect: [{ op: "roll" as const, count: 1, sides: 6, cmp: "==" as const, threshold: 6, on_hit: [bump] }] },
    { id: "save", effect: [] },
  ],
};

const entries: OverlayEntry[] = [
  { id: "fires", effects: [{ kind: "action", activation: "quick", effect: [bump] }] },
  { id: "blast", effects: [{ kind: "action", activation: "quick", effect: [emptyBlast] }] },
  { id: "paint", effects: [{ kind: "action", activation: "reaction", effect: [paint] }] },
  { id: "gated", effects: [{ kind: "action", activation: "quick", condition: gate, effect: [bump] }] },
  // Two clauses fired together: fired bare and not carried as a granted record, the id resolves to
  // the effect class, which gathers every clause on the entry.
  { id: "gated_then_declined", effects: [{ kind: "action", activation: "quick", condition: gate, effect: [bump] }, { kind: "action", activation: "quick", effect: [paint] }] },
  { id: "gated_then_empty", effects: [{ kind: "action", activation: "quick", condition: gate, effect: [bump] }, { kind: "action", activation: "quick", effect: [emptyBlast] }] },
];
const overlay = { ...SEED_OVERLAY, ...Object.fromEntries(entries.map((e) => [e.id, e])) };

function arena(gated: boolean): EncounterState {
  const a: Combatant = {
    id: "a",
    kind: "mech",
    name: "a",
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, affordances: entries.filter((e) => e.effects.length === 1).map((e) => grantedAffordance(e.id, 0)) },
    current: { hp: 10, heat: 0 },
    statuses: gated ? [{ name: GATE, expiry: { kind: "until_removed" } }] : [],
    pos: { grid: "square", x: 0, y: 0 },
  };
  return unwrap(applyEncounter(emptyEncounter("e", "e"), { type: "add_combatant", actorId: "gm", combatant: a })).state;
}

function fire(action: string, opts: { gated?: boolean; choices?: Record<string, string>; dice?: number[] } = {}): Resolved {
  const intent: RequestActivate = { type: "request_activate", actor: "a", action, site: { grid: "square", x: 5, y: 5 }, ...(opts.choices ? { choices: opts.choices } : {}) };
  const r = resolveActivate({ state: arena(opts.gated ?? false), intent, input: diceInputSource(scriptedDiceSource(opts.dice ?? [])), effects: { overlay } });
  if (r.kind !== "resolved") throw new Error("expected a resolution");
  return r;
}

describe("resolveActivate's disposition (decisions/0162)", () => {
  test("a body that emits is `ran`", () => {
    const r = fire("fires:0");
    expect(r.steps.length).toBeGreaterThan(0);
    expect(r.disposition).toBe("ran");
  });
  test("a body that runs and emits nothing (an empty blast) is `ran`, not a no-op", () => {
    const r = fire("blast:0");
    expect(r.steps).toEqual([]);
    expect(r.disposition).toBe("ran");
  });
  test("an authored empty `choose` option is `declined`", () => {
    const r = fire("paint:0", { choices: { paint: "save" } });
    expect(r.steps).toEqual([]);
    expect(r.disposition).toBe("declined");
  });
  test("the same prompt's other option, rolled and missed, is `ran`", () => {
    const r = fire("paint:0", { choices: { paint: "use" }, dice: [3] });
    expect(r.steps).toEqual([]);
    expect(r.disposition).toBe("ran");
  });
  test("every clause's condition false is `gated`; the same action ungated fires", () => {
    const gated = fire("gated:0", { gated: true });
    expect(gated.steps).toEqual([]);
    expect(gated.disposition).toBe("gated");
    expect(gated.unmetCondition).toBe(`a is not ${GATE}`);
    expect(fire("gated:0").disposition).toBe("ran");
  });
  test("one clause gated and the other declined is `declined`", () => {
    expect(fire("gated_then_declined", { gated: true, choices: { paint: "save" } }).disposition).toBe("declined");
  });
  test("one clause gated and the other ran empty is `ran`", () => {
    expect(fire("gated_then_empty", { gated: true }).disposition).toBe("ran");
  });
  test("transient: the disposition never rides the apply_resolved command", () => {
    expect("disposition" in fire("blast:0").command).toBe(false);
    expect("unmetCondition" in fire("gated:0", { gated: true }).command).toBe(false);
  });
});
