/**
 * The resolution event ledger (`decisions/0211`, `resolution-events` Phase 1): settlement order,
 * and the "no event may be silently lost" guard at every ledger an entry point creates.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyEncounter, emptyEncounter, resourceCapKey, type Combatant, type EncounterState, type ResourceDeltaStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { emitEvent, settleEvents, UnsettledEventError, type GameEvent } from "./gameEvents";
import { createResolutionLedger } from "../effects/resolutionLedger";
import { interpretEffect, type EffectContext, type LoadedOverlay, type CostReplacementEffect } from "../effects";
import { scriptedDiceSource } from "../../dice";

const cap = (carrier: string, key: string): GameEvent => ({ kind: "resource_cap_use", carrier, key });
const step = (carrier: string, key: string): ResourceDeltaStep => ({ op: "resource_delta", target: carrier, key: resourceCapKey(key), delta: 1 });

describe("settleEvents — cap uses settle in raise order, one per (carrier, key) (BC-024, BC-025)", () => {
  test("a repeat of a (carrier, key) collapses into the first, on every shape", () => {
    const ledger = createResolutionLedger("settles");
    emitEvent(ledger, cap("A", "k"));
    emitEvent(ledger, cap("B", "k"));
    emitEvent(ledger, cap("A", "k"));
    emitEvent(ledger, cap("A", "j"));
    expect(settleEvents(ledger).capSteps).toEqual([step("A", "k"), step("B", "k"), step("A", "j")]);
  });

  test("a use raised first settles first: the declared fire's come before the hit's", () => {
    const ledger = createResolutionLedger("settles");
    emitEvent(ledger, cap("A", "d"));
    emitEvent(ledger, cap("A", "h"));
    expect(settleEvents(ledger).capSteps).toEqual([step("A", "d"), step("A", "h")]);
  });

  test("an empty ledger settles to nothing", () => {
    expect(settleEvents(createResolutionLedger("settles")).capSteps).toEqual([]);
  });
});

describe("settleEvents — charge spends and their replacements", () => {
  const CASE = "ms_case";
  const AFFORDANCES = [{ key: CASE, source: { kind: "effect" as const, entityId: CASE }, limited: { max: 6, pool: CASE } }];
  /** A mech holding the Case's Limited 6 pool (`uses` already spent), carrying the Case system unless `carries` is false. */
  function combatant(id: string, opts: { uses?: number; carries?: boolean } = {}): Combatant {
    return {
      id,
      kind: "mech",
      name: id,
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], allegiance: "pc", affordances: AFFORDANCES, ...(opts.carries === false ? {} : { equippedSystems: [{ id: CASE, instanceId: "s:0", name: "Case" }] }) },
      current: { hp: 20, heat: 0, ...(opts.uses !== undefined ? { affordanceState: { [CASE]: { uses: opts.uses } } } : {}) },
      statuses: [],
    };
  }
  const waiver = (match: CostReplacementEffect["match"]): LoadedOverlay => ({ [CASE]: { id: CASE, effects: [{ kind: "replacement", name: "Waiver", on: "expend_charges", ...(match !== undefined ? { match } : {}), instead: { op: "prevent" } }] } });
  function board(...cs: Combatant[]): EncounterState {
    let s = emptyEncounter("e", "e");
    for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    return s;
  }
  const spend = (carrier: string, amount: number): GameEvent => ({ kind: "expend_charges", carrier, pool: CASE, amount });
  function settle(args: { state: EncounterState; overlay?: LoadedOverlay; events: GameEvent[]; rolls?: { hit: boolean; crit: boolean }[] }) {
    const ledger = createResolutionLedger("settles");
    for (const e of args.events) emitEvent(ledger, e);
    if (args.rolls) ledger.attackRolls = args.rolls.map((r) => ({ target: "B", ...r }));
    return settleEvents(ledger, { state: args.state, overlay: args.overlay });
  }

  test("two spends on one pool chain prev → uses, and never touch the cap steps", () => {
    const state = board(combatant("A", { uses: 1 }));
    const out = settle({ state, events: [spend("A", 1), spend("A", 2)] });
    expect(out.capSteps).toEqual([]);
    expect(out.steps).toEqual([
      { op: "affordance_use_set", target: "A", key: CASE, uses: 2, prev: 1 },
      { op: "affordance_use_set", target: "A", key: CASE, uses: 4, prev: 2 },
    ]);
  });

  test("a matching replacement prevents the spend and records who waived it", () => {
    const state = board(combatant("A"));
    expect(settle({ state, overlay: waiver({ own: true, pool: CASE, firstAttackRoll: { crit: true } }), events: [spend("A", 2)], rolls: [{ hit: true, crit: true }] }).steps).toEqual([
      { op: "cost_waived", target: "A", key: CASE, amount: 2, by: { carrier: "A", id: CASE, name: "Waiver" } },
    ]);
  });

  test("each match field must hold: no roll, a non-crit first roll, another carrier's spend, another pool", () => {
    const state = board(combatant("A"), combatant("B"));
    const overlay = waiver({ own: true, pool: CASE, firstAttackRoll: { crit: true } });
    const paid = (steps: { op: string }[]) => steps.every((s) => s.op === "affordance_use_set") && steps.length > 0;
    expect(paid(settle({ state, overlay, events: [spend("A", 1)] }).steps)).toBe(true);
    expect(paid(settle({ state, overlay, events: [spend("A", 1)], rolls: [{ hit: true, crit: false }, { hit: true, crit: true }] }).steps)).toBe(true);
    // B carries the waiver too, so A's spend is waived by A's own copy, never by B's.
    expect(settle({ state, overlay, events: [spend("A", 1)], rolls: [{ hit: true, crit: true }] }).steps[0]).toMatchObject({ by: { carrier: "A" } });
    const onlyB = board(combatant("A", { carries: false }), combatant("B"));
    expect(paid(settle({ state: onlyB, overlay, events: [spend("A", 1)], rolls: [{ hit: true, crit: true }] }).steps)).toBe(true);
    expect(paid(settle({ state, overlay: waiver({ pool: "other" }), events: [spend("A", 1)] }).steps)).toBe(true);
  });

  test("an expend_charges atom outside a settling resolution throws rather than vanishing", () => {
    const state = board(combatant("A"));
    const ctx: EffectContext = { state, actors: { self: "A" }, dice: scriptedDiceSource([]) };
    expect(() => interpretEffect([{ op: "expend_charges", items: [CASE], count: 1 }], ctx)).toThrow(UnsettledEventError);
  });

  test("the atom checks affordability net of spends already pending, and raises nothing it can't pay", () => {
    const state = board(combatant("A", { uses: 4 }));
    const ledger = createResolutionLedger("settles");
    const ctx: EffectContext = { state, actors: { self: "A" }, dice: scriptedDiceSource([]), ledger };
    interpretEffect([{ op: "expend_charges", items: [CASE], count: 1 }], ctx);
    const r = interpretEffect([{ op: "expend_charges", items: [CASE], count: 2 }], ctx);
    expect(r.warnings).toEqual(["A: has 1 charge(s) left — can't spend 2"]);
    expect(ledger.events).toEqual([{ kind: "expend_charges", carrier: "A", pool: CASE, amount: 1 }]);
  });
});

describe("no raised event is silently lost (decisions/0211 §4)", () => {
  test("raising into a ledger nothing settles throws", () => {
    expect(() => emitEvent(createResolutionLedger("refuses"), cap("A", "k"))).toThrow(UnsettledEventError);
  });

  test("raising after settlement throws, and a ledger settles once", () => {
    const ledger = createResolutionLedger("settles");
    settleEvents(ledger);
    expect(() => emitEvent(ledger, cap("A", "k"))).toThrow(UnsettledEventError);
    expect(() => settleEvents(ledger)).toThrow();
  });

  test("a probe's ledger accepts events and throws them away with the rest of its output", () => {
    const ledger = createResolutionLedger("discards");
    emitEvent(ledger, cap("A", "k"));
    expect(ledger.events).toHaveLength(1);
  });
});

/**
 * **Every clause entry point's ledger.** A clause runs either inside `resolve()` (which settles),
 * inside `capUseSteps` for a fire site outside it (which settles), inside the declared phase's dry
 * run (`dryRunAttackDeclared`, which the declared-choice preview and the forecast read; it discards), or through `interpretEffect`'s
 * fallback ledger (an activation, lifecycle, move, mine or area-on-hit clause — which refuses).
 * The source pin below fails the moment a new site creates a ledger, so it has to be added here
 * with its settlement, and a `"settles"` site that never calls `settleEvents` fails too.
 */
describe("every ledger-creating entry point declares, and honours, its settlement", () => {
  const ENCOUNTER = join(import.meta.dir, "..");
  const SITES: Record<string, "settles" | "discards" | "refuses"> = {
    "resolve/attack.ts": "settles",
    "resolve/preview.ts": "discards",
    "effects/interpret.ts": "refuses",
    "events/gameEvents.ts": "settles",
  };

  test("the creation sites are exactly the declared ones", () => {
    const found: Record<string, string> = {};
    for (const rel of new Bun.Glob("**/*.ts").scanSync(ENCOUNTER)) {
      if (rel.endsWith(".test.ts") || rel === "effects/resolutionLedger.ts") continue;
      const src = readFileSync(join(ENCOUNTER, rel), "utf8");
      for (const m of src.matchAll(/createResolutionLedger\("(\w+)"\)/g)) found[rel] = m[1]!;
    }
    expect(found).toEqual(SITES);
  });

  test("a settling site calls settleEvents", () => {
    for (const [rel, mode] of Object.entries(SITES)) {
      if (mode !== "settles") continue;
      expect(readFileSync(join(ENCOUNTER, rel), "utf8")).toContain("settleEvents(ledger");
    }
  });

  test("interpretEffect with no ledger gives the clause one that refuses events", () => {
    const ctx: EffectContext = { state: emptyEncounter("e", "e"), actors: {}, dice: scriptedDiceSource([]) };
    interpretEffect([], ctx);
    expect(ctx.ledger?.settlement).toBe("refuses");
    expect(() => emitEvent(ctx.ledger!, cap("A", "k"))).toThrow(UnsettledEventError);
  });
});
