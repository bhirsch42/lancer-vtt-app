/**
 * The `create_area` atom's reachability proof. Drives an AUTHORED JSON clause (the
 * `ms_pattern_a_smoke_charges` shape, reproduced here as a TEST FIXTURE) through the REAL
 * pipeline: `parseOverlayEntry` (the schema gate) → `interpretEffect` → a real
 * `apply_resolved` command through the reducer
 * — never a hand-constructed internal atom object, so the schema/atoms/interpret/steps wiring
 * is genuinely exercised end to end, not just the interpreter's own handler in isolation.
 *
 * **This is the engine-half reachability pin, not a live-carrier proof.** It does not assert
 * that any production call site (`resolveActivate`, a pack entry) invokes `create_area`.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import type { AreaAddStep, AreaEffect, Combatant, EncounterState } from "@lancer-vtt/domain";
import { applyEncounter, emptyEncounter, squareCell } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { interpretEffect, type EffectContext } from "./interpret";
import { parseOverlayEntry } from "./schema";
import type { CreateAreaAtom } from "./atoms";

const ACTOR = "gm";

function mech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2 },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function placed(c: Combatant, pos: Combatant["pos"]): Combatant {
  return { ...c, pos };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

/**
 * The authored shape `ms_pattern_a_smoke_charges` uses — a TEST FIXTURE, not a pack entry.
 * The `id` is deliberately fixture-namespaced so nobody mistakes this for the real shipped
 * candidate.
 */
const SMOKE_CHARGES_FIXTURE = {
  id: "__test_fixture_ms_pattern_a_smoke_charges",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        { op: "create_area", origin: "site", shape: "disk", size: 2, grants: "soft_cover", until: { kind: "turn", edge: "end", who: "source" } },
      ],
    },
  ],
};

/** Parse the fixture through the REAL schema gate and pull out its one `create_area` atom. */
function fixtureAtoms(): CreateAreaAtom[] {
  const gate = parseOverlayEntry(SMOKE_CHARGES_FIXTURE);
  if (!gate.success) throw new Error(`fixture failed the schema gate: ${gate.error.message}`);
  const clause = gate.data.effects[0]!;
  if (clause.kind !== "action") throw new Error("expected an action clause");
  return clause.effect as CreateAreaAtom[];
}

function areaAddSteps(r: ReturnType<typeof interpretEffect>): AreaAddStep[] {
  return r.steps.filter((s): s is AreaAddStep => s.op === "area_add");
}

describe("create_area — reachability through the REAL schema gate + interpreter + reducer (Phase 2.2a engine half)", () => {
  test("an authored JSON clause, parsed through the real schema, interpreted, and applied through a real apply_resolved command lands a live AreaEffect in state.areaEffects", () => {
    const state = arena(placed(mech("thrower"), squareCell(0, 0)));
    const site = squareCell(2, 0);
    const ctx: EffectContext = { state, actors: { self: "thrower" }, dice: scriptedDiceSource([]), site };
    const atoms = fixtureAtoms();
    const r = interpretEffect(atoms, ctx);
    expect(r.warnings).toEqual([]);
    const added = areaAddSteps(r);
    expect(added).toHaveLength(1);

    // Apply through the REAL reducer command, not a hand-assigned `state.areaEffects` slice —
    // proving the step layer composes with the interpreter's output, not just the type.
    const after = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: ACTOR, steps: r.steps })).state;
    const areas = Object.values(after.areaEffects ?? {});
    expect(areas).toHaveLength(1);
    const area = areas[0] as AreaEffect;
    expect(area.origin).toEqual(site);
    expect(area.shape).toBe("disk");
    expect(area.size).toBe(2);
    expect(area.grants).toBe("soft_cover");
    expect(area.source).toBe("thrower"); // defaults to the activator (`ctx.actors.self`).
    expect(area.expiry).toEqual({ kind: "turn", edge: "end", who: "source" });
  });

  test("`source` is genuinely overridable by a later caller (the deployable-mine-affordances D7 ask) — never hardcoded to the activator", () => {
    const state = arena(placed(mech("mine"), squareCell(0, 0)), placed(mech("detonator"), squareCell(1, 1)));
    const site = squareCell(2, 0);
    // `self` is the mine's own carrier; `target` is bound to the detonating character — the
    // shape a mine's detonation-fired clause uses.
    const ctx: EffectContext = { state, actors: { self: "mine", target: "detonator" }, dice: scriptedDiceSource([]), site };
    const atom: CreateAreaAtom = {
      op: "create_area",
      origin: "site",
      shape: "disk",
      size: 3,
      grants: "soft_cover",
      until: { kind: "turn", edge: "end", who: "source" },
      source: "target",
    };
    const r = interpretEffect([atom], ctx);
    const added = areaAddSteps(r);
    expect(added).toHaveLength(1);
    expect(added[0]!.area.source).toBe("detonator"); // NOT "mine" (self) — the detonating character, per D7.
  });

  test("an unresolvable origin (no recorded site) is an honest no-op with a deferral warning — never a phantom cloud", () => {
    const state = arena(placed(mech("thrower"), squareCell(0, 0)));
    const ctx: EffectContext = { state, actors: { self: "thrower" }, dice: scriptedDiceSource([]) }; // no `site` recorded
    const atoms = fixtureAtoms();
    const r = interpretEffect(atoms, ctx);
    expect(areaAddSteps(r)).toEqual([]);
    expect(r.warnings.some((w) => w.includes("create_area") && w.includes("origin"))).toBe(true);
  });

  test("an unresolved actor origin (\"target\", no target bound) is likewise an honest no-op", () => {
    const state = arena(placed(mech("thrower"), squareCell(0, 0)));
    const ctx: EffectContext = { state, actors: { self: "thrower" }, dice: scriptedDiceSource([]) }; // no `target` bound
    const atom: CreateAreaAtom = { op: "create_area", origin: "target", shape: "disk", size: 2, grants: "soft_cover", until: { kind: "turn", edge: "end", who: "source" } };
    const r = interpretEffect([atom], ctx);
    expect(areaAddSteps(r)).toEqual([]);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  test("a second create_area from the SAME carrier at the SAME origin cell, while the first cloud is still live, is idempotent (mirrors deploy_object's own discipline) — a DIFFERENT origin cell mints a fresh area", () => {
    const state = arena(placed(mech("thrower"), squareCell(0, 0)));
    const site = squareCell(2, 0);
    const atom: CreateAreaAtom = { op: "create_area", origin: "site", shape: "disk", size: 2, grants: "soft_cover", until: { kind: "turn", edge: "end", who: "source" } };

    let s = state;
    const ctx1: EffectContext = { state: s, actors: { self: "thrower" }, dice: scriptedDiceSource([]), site };
    const first = interpretEffect([atom], ctx1);
    s = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: ACTOR, steps: first.steps })).state;
    expect(Object.keys(s.areaEffects ?? {})).toHaveLength(1);

    // Same carrier, same site — idempotent no-op (the SAME id is minted, area_add's own
    // idempotent-by-presence discipline leaves it untouched).
    const ctx2: EffectContext = { state: s, actors: { self: "thrower" }, dice: scriptedDiceSource([]), site };
    const second = interpretEffect([atom], ctx2);
    expect(second.steps).toEqual([]);

    // A DIFFERENT origin cell mints a genuinely new, distinct area (proving this isn't a
    // blanket "one cloud per carrier" restriction).
    const otherSite = squareCell(5, 5);
    const ctx3: EffectContext = { state: s, actors: { self: "thrower" }, dice: scriptedDiceSource([]), site: otherSite };
    const third = interpretEffect([atom], ctx3);
    expect(areaAddSteps(third)).toHaveLength(1);
    s = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: ACTOR, steps: third.steps })).state;
    expect(Object.keys(s.areaEffects ?? {})).toHaveLength(2);
  });
});

describe("create_area — the making entry and `replace` (Wandering Nightmare)", () => {
  const zone: CreateAreaAtom = { op: "create_area", origin: "site", shape: "disk", size: 2, grants: "no_reactions", until: { kind: "scene" }, replace: true };
  const ctxAt = (state: EncounterState, site: ReturnType<typeof squareCell>): EffectContext => ({
    state,
    actors: { self: "A" },
    dice: scriptedDiceSource([]),
    site,
    activatingEntry: "ms_zone",
  });
  const apply = (state: EncounterState, steps: ReturnType<typeof interpretEffect>["steps"]) =>
    unwrap(applyEncounter(state, { type: "apply_resolved", actorId: ACTOR, steps })).state;

  test("the record carries the activation's entry", () => {
    const r = interpretEffect([zone], ctxAt(arena(placed(mech("A"), squareCell(0, 0))), squareCell(5, 0)));
    expect((r.steps[0] as AreaAddStep).area).toMatchObject({ entry: "ms_zone", grants: "no_reactions", source: "A" });
  });

  test("a second cast removes the source's earlier area from the entry, then adds the new one", () => {
    const s0 = arena(placed(mech("A"), squareCell(0, 0)));
    const s1 = apply(s0, interpretEffect([zone], ctxAt(s0, squareCell(5, 0))).steps);
    const r = interpretEffect([zone], ctxAt(s1, squareCell(9, 0)));
    expect(r.steps.map((s) => s.op)).toEqual(["area_remove", "area_add"]);
    expect(Object.values(apply(s1, r.steps).areaEffects ?? {}).map((a: AreaEffect) => a.origin)).toEqual([squareCell(9, 0)]);
  });

  test("without `replace` a second cast stands beside the first", () => {
    const s0 = arena(placed(mech("A"), squareCell(0, 0)));
    const plain: CreateAreaAtom = { ...zone, replace: undefined } as CreateAreaAtom;
    delete (plain as { replace?: true }).replace;
    const s1 = apply(s0, interpretEffect([plain], ctxAt(s0, squareCell(5, 0))).steps);
    const s2 = apply(s1, interpretEffect([plain], ctxAt(s1, squareCell(9, 0))).steps);
    expect(Object.keys(s2.areaEffects ?? {})).toHaveLength(2);
  });
});

describe("create_area — a two-space mark (`origin: \"site_pair\"`, Accelerate)", () => {
  const marks: CreateAreaAtom = { op: "create_area", origin: "site_pair", pairWithin: 5, shape: "disk", size: 0, grants: "none", until: { kind: "scene" }, replace: true };
  const ctxAt = (state: EncounterState, sites: ReturnType<typeof squareCell>[]): EffectContext => ({
    state,
    actors: { self: "A" },
    dice: scriptedDiceSource([]),
    sites,
    activatingEntry: "ms_marks",
  });
  const apply = (state: EncounterState, steps: ReturnType<typeof interpretEffect>["steps"]) =>
    unwrap(applyEncounter(state, { type: "apply_resolved", actorId: ACTOR, steps })).state;
  const s0 = () => arena(placed(mech("A"), squareCell(0, 0)));

  test("one area on each picked space, each paired with the other", () => {
    const r = interpretEffect([marks], ctxAt(s0(), [squareCell(3, 3), squareCell(7, 3)]));
    expect(areaAddSteps(r).map((s) => [s.area.origin, s.area.pair])).toEqual([
      [squareCell(3, 3), squareCell(7, 3)],
      [squareCell(7, 3), squareCell(3, 3)],
    ]);
  });

  test("picks farther apart than `pairWithin`, or not two of them, make nothing", () => {
    expect(interpretEffect([marks], ctxAt(s0(), [squareCell(3, 3), squareCell(9, 3)])).steps).toEqual([]);
    expect(interpretEffect([marks], ctxAt(s0(), [squareCell(3, 3)])).steps).toEqual([]);
  });

  test("retaking it over one of the same spaces removes the old pair once and adds both new areas", () => {
    const s1 = apply(s0(), interpretEffect([marks], ctxAt(s0(), [squareCell(3, 3), squareCell(7, 3)])).steps);
    const r = interpretEffect([marks], ctxAt(s1, [squareCell(5, 5), squareCell(7, 3)]));
    expect(r.steps.map((s) => s.op)).toEqual(["area_remove", "area_remove", "area_add", "area_add"]);
    expect(Object.values(apply(s1, r.steps).areaEffects ?? {}).map((a: AreaEffect) => a.origin)).toEqual([squareCell(5, 5), squareCell(7, 3)]);
  });

  test("the schema takes `pairWithin` exactly with `site_pair`", () => {
    const entry = (atom: object) => ({ id: "__test_marks", effects: [{ kind: "action", activation: "quick", effect: [atom] }] });
    expect(parseOverlayEntry(entry(marks)).success).toBe(true);
    const { pairWithin: _, ...noRange } = marks;
    expect(parseOverlayEntry(entry(noRange)).success).toBe(false);
    expect(parseOverlayEntry(entry({ ...SMOKE_CHARGES_FIXTURE.effects[0]!.effect[0]!, pairWithin: 5 })).success).toBe(false);
  });
});
