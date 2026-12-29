/**
 * **REACHABILITY** — the Everest's free Boost, proven against the REAL chassis and the REAL
 * shipped overlay entry.
 *
 * **Why this file exists separately from the entry's entry test and the room's Power Up block.**
 * Both of those prove real things, and neither proves this one:
 *
 * - The entry's test (`packs/core-rulebook/entries/frames/everest-hyperspec-fuel-injector.test.ts`) builds its combatant by hand with
 *   `frameEffectIds: [ENTITY_ID]` — it proves the CLAUSE parses and interprets, but it injects
 *   the effect id rather than earning it, so it would stay green if the Everest chassis stopped
 *   minting that id entirely.
 * - `backend/src/encounterRoom.test.ts`'s Power Up block drives a real room, but with a
 *   hand-written overlay fixture AND a hand-written mech. That fixture had already drifted from
 *   the shipped entry once (it kept the old sentinel shape through a re-authoring, leaving the
 *   whole describe green while shipping something else).
 *
 * "A green entry test standing in for reachability" is a named false-clear in this codebase's
 * history, and the false clears were always MISSING GATHER VECTORS — an id nothing minted, or
 * content nothing loaded. So this test injects nothing: the combatant is spawned from
 * `loadCoreCompendium()`'s actual Everest, and the overlay entry is read off the shipped
 * `sidecar/overlay/*.json` that the runtime itself loads and schema-gated on the way in. If
 * either half stops being real, this goes red.
 *
 * **Phase 2.2 (developer ruling 2026-08-27) moved where the grant comes from.** The Everest no
 * longer carries a pressable "Boost (Hyperspec Fuel Injector)" row: `everest_hyperspec_fuel_injector_boost`
 * is now a `turn_start` trigger gated on `has_status "Power Up"`, and
 * `everest_hyperspec_fuel_injector` (Power Up itself) grew a second Protocol clause that plants the
 * same grant on the activation turn the trigger cannot reach, behind a `not(has_status "Power Up")`
 * idempotency guard. Both sites are driven below off the real chassis and the real shipped files.
 *
 * **Red witness (measured, 2026-08-27).** Deleting `condition: not(has_status "Power Up")` from the
 * shipped `everest_hyperspec_fuel_injector.json` reddens the IDEMPOTENCY test here (the earmark
 * reads 2), one assertion deep, and nothing else in this file.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { findAffordance,
  applyEncounter,
  CORE_POWER_POOL,
  emptyEncounter,
  freeActionUses,
  grantedActionAllowanceBonus,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { RequestActivate } from "@lancer-vtt/shared";
import { spawnMech } from "./spawn";
import { enumerateActions, type ActionDescriptor } from "./actionRegistry";
import { diceInputSource, scriptedDiceSource, loadOverlay, parseOverlayEntry, resolveActivate, resolveLifecycleTrigger, SEED_OVERLAY, type LoadedOverlay } from "../index";

const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
const BOOST_ID = "everest_hyperspec_fuel_injector_boost";
const POWER_UP_ID = "everest_hyperspec_fuel_injector";
const POWER_UP_STATUS = "Power Up";

/** A pilot flying a bone-stock Everest — no injected ids, no synthetic traits. */
function everestPilot(): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Everest One",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "actor-1",
  };
}

/** One SHIPPED overlay entry, off the same file the runtime loads, through the same schema gate. */
function shippedEntry(id: string) {
  const path = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar", "overlay", `${id}.json`);
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")));
  if (!gated.success) throw new Error(`shipped ${id} failed the schema gate: ${gated.error}`);
  return gated.data;
}

/** BOTH shipped Everest entries — Phase 2.2 splits the grant across the two. */
function shippedOverlay() {
  return loadOverlay([shippedEntry(BOOST_ID), shippedEntry(POWER_UP_ID)]);
}

/** Fire the carrier's own `turn_start` — the point the rider's cadence clause is authored on. */
function fireTurnStart(state: EncounterState, overlay: LoadedOverlay, carrierId: string) {
  return resolveLifecycleTrigger({
    state,
    point: "turn_start",
    carriers: [carrierId],
    input: diceInputSource(scriptedDiceSource([])),
    overlay,
  });
}

/** Press Power Up (or any activate id) and fold the result into the state. */
function activateInto(state: EncounterState, overlay: LoadedOverlay, action: string): EncounterState {
  const intent: RequestActivate = { type: "request_activate", actor: "m", action };
  const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  if (r.command.steps.length === 0) return state;
  return unwrap(applyEncounter(state, r.command)).state;
}

/** Spawn the real Everest and place it in a started encounter, mid-turn. */
function everestInPlay(): { state: EncounterState; mech: Combatant } {
  const r = spawnMech({ combatantId: "m", pilotData: everestPilot(), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawnMech failed: ${r.error}`);
  const mech = r.value;
  let state = emptyEncounter("enc", "Arena");
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: mech })).state;
  state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "m" })).state;
  return { state, mech };
}

const acting = (s: EncounterState) => (s.activation.turn.phase === "acting" ? s.activation.turn.budget : null);

describe("REACHABILITY: the real Everest's free Boost, via the real shipped overlay", () => {
  const overlay = () => ({ ...SEED_OVERLAY, ...shippedOverlay() });

  test("the chassis MINTS both carrier ids — nothing here injects them", () => {
    const { mech } = everestInPlay();
    // The gather vector itself. If `coreSystemEffectEntries` stopped synthesizing these ids off
    // the core system, every clause-level proof in the repo would stay green and the feature
    // would be unreachable in play. This is that check.
    expect(mech.base.frameEffectIds).toContain(BOOST_ID);
    expect(mech.base.frameEffectIds).toContain(POWER_UP_ID);
    // Their cadences are frozen at spawn, not hand-set here: the Boost's off RAW's own `trigger`,
    // Power Up's as the mech's 1 Core Power (persists until Full Repair, Core p.263).
    expect(findAffordance(mech.base.affordances, BOOST_ID)?.cap).toEqual({ grain: "turn", max: 1 });
    expect(findAffordance(mech.base.affordances, POWER_UP_ID)?.limited).toEqual({ max: 1, pool: CORE_POWER_POOL });
  });

  test("SITE 1, before Power Up: the carrier's turn start fires nothing", () => {
    const { state } = everestInPlay();
    expect(fireTurnStart(state, overlay(), "m")).toBeNull();
  });

  test("SITE 1, once Power Up is up: the carrier's turn start plants BOTH halves, each earmarked to boost", () => {
    let { state } = everestInPlay();
    state = unwrap(
      applyEncounter(state, { type: "apply_status", actorId: "gm", combatantId: "m", status: POWER_UP_STATUS, expiry: { kind: "scene" } }),
    ).state;
    const r = fireTurnStart(state, overlay(), "m");
    if (r === null) throw new Error("expected the turn_start trigger to fire");
    state = unwrap(applyEncounter(state, r.command)).state;

    const res = state.combatants["m"]!.current.resources;
    expect(freeActionUses(res, "boost")).toBe(1);              // zero-COST half
    expect(grantedActionAllowanceBonus(res, "boost")).toBe(1); // bonus-USE half
    // The refusal that makes the earmark real: the raw action budget was NOT inflated, so
    // nothing generic is lying around to be spent on a Skirmish.
    expect(acting(state)!.actions).toBe(2);
  });

  test("SITE 2: pressing Power Up applies the scene status AND plants the same grant, covering the turn the trigger already missed", () => {
    let { state } = everestInPlay();
    state = activateInto(state, overlay(), POWER_UP_ID);
    expect(state.combatants["m"]!.statuses.some((s) => s.name === POWER_UP_STATUS)).toBe(true);
    const res = state.combatants["m"]!.current.resources;
    expect(freeActionUses(res, "boost")).toBe(1);
    expect(grantedActionAllowanceBonus(res, "boost")).toBe(1);
    expect(acting(state)!.actions).toBe(2);
  });

  test("IDEMPOTENCY: turn start plants the grant, then pressing Power Up on that same turn plants NOTHING MORE — exactly one free Boost is held", () => {
    // The two-site shape's whole risk, at the real-chassis tier. The turn-start trigger fires
    // first (Power Up seeded out of band, so the protocol's 1/scene charge is unspent and the
    // activation is genuinely reachable), then the protocol is pressed on the same turn. Without
    // the shipped clause's `not(has_status "Power Up")` guard this reads 2.
    let { state } = everestInPlay();
    state = unwrap(
      applyEncounter(state, { type: "apply_status", actorId: "gm", combatantId: "m", status: POWER_UP_STATUS, expiry: { kind: "scene" } }),
    ).state;
    const r = fireTurnStart(state, overlay(), "m");
    if (r === null) throw new Error("expected the turn_start trigger to fire");
    state = unwrap(applyEncounter(state, r.command)).state;
    expect(freeActionUses(state.combatants["m"]!.current.resources, "boost")).toBe(1);

    state = activateInto(state, overlay(), POWER_UP_ID);

    const res = state.combatants["m"]!.current.resources;
    expect(freeActionUses(res, "boost")).toBe(1);
    expect(grantedActionAllowanceBonus(res, "boost")).toBe(1);
  });

  test("THE ACCEPTANCE: the turn-start grant pays for a Boost, and only a Boost", () => {
    let { state, mech } = everestInPlay();
    state = unwrap(
      applyEncounter(state, { type: "apply_status", actorId: "gm", combatantId: "m", status: POWER_UP_STATUS, expiry: { kind: "scene" } }),
    ).state;
    const r = fireTurnStart(state, overlay(), "m");
    if (r === null) throw new Error("expected the turn_start trigger to fire");
    state = unwrap(applyEncounter(state, r.command)).state;

    const pointsBefore = acting(state)!.actions;
    const moveBefore = acting(state)!.move;

    // The free Boost: real movement granted, no point charged.
    state = unwrap(applyEncounter(state, { type: "boost", actorId: "gm", combatantId: "m" })).state;
    expect(acting(state)!.move).toBe(moveBefore + mech.base.speed);
    expect(acting(state)!.actions).toBe(pointsBefore);
    expect(freeActionUses(state.combatants["m"]!.current.resources, "boost")).toBe(0);

    // The refusal, from the SAME single grant. RAW's free action lets a SECOND Boost happen at
    // all (the bonus use) — but it costs a point, because the earmark paid for exactly one use.
    state = unwrap(applyEncounter(state, { type: "boost", actorId: "gm", combatantId: "m" })).state;
    expect(acting(state)!.actions).toBe(pointsBefore - 1);

    // And a THIRD is refused outright — the bonus use was one, not unlimited.
    const third = applyEncounter(state, { type: "boost", actorId: "gm", combatantId: "m" });
    expect(third.ok).toBe(false);
  });
});

/**
 * **Phase 2.2 — exactly ONE BOOST affordance.** The developer's reported symptom was two Boost
 * rows on one Everest: the core BOOST row, and a granted row literally named "Boost (Hyperspec
 * Fuel Injector)" (`coreSystemEffectEntries` keeps RAW's parenthetical for display). Retiring the
 * granted row is the whole deliverable, so it is asserted here off the real chassis and the real
 * shipped sidecar rather than a fixture.
 *
 * The pairing that keeps it non-circular: "one row" alone would pass on a chassis that never
 * minted the id at all, so the count is asserted **beside** the still-live capability — the same
 * Everest, on the same enumerated bar, whose single Boost row reads FREE while an earmark is held.
 * A retirement that also broke the grant reddens the second half.
 */
describe("Phase 2.2: the Everest shows ONE Boost affordance, before and after Power Up", () => {
  const overlay = () => ({ ...SEED_OVERLAY, ...shippedOverlay() });

  const rowsFor = (state: EncounterState): ActionDescriptor[] =>
    enumerateActions({
      combatant: state.combatants["m"]!,
      compendium,
      overlay: overlay(),
      state,
      budget: acting(state) ?? undefined,
    });

  /** Every enumerated row whose DISPLAY NAME a player would read as a Boost affordance. */
  const boostRows = (state: EncounterState) => rowsFor(state).filter((r) => /boost/i.test(r.name));

  test("BEFORE Power Up: one Boost row, the core one, at its ordinary cost", () => {
    const { state } = everestInPlay();
    const rows = boostRows(state);
    expect(rows.map((r) => ({ id: r.id, source: r.source }))).toEqual([{ id: "boost", source: "core" }]);
    expect(rows[0]!.costEarmarked).toBe(false);
    // Stated as its own assertion because it is the retirement itself, not a consequence of it:
    // the granted id enumerates no row at all now that its entry carries only a triggered clause.
    expect(rowsFor(state).some((r) => r.id === BOOST_ID)).toBe(false);
  });

  test("AFTER the turn-start grant lands: STILL one Boost row — and it now reads FREE", () => {
    let { state } = everestInPlay();
    state = unwrap(
      applyEncounter(state, { type: "apply_status", actorId: "gm", combatantId: "m", status: POWER_UP_STATUS, expiry: { kind: "scene" } }),
    ).state;
    const r = fireTurnStart(state, overlay(), "m");
    if (r === null) throw new Error("expected the turn_start trigger to fire");
    state = unwrap(applyEncounter(state, r.command)).state;

    const rows = boostRows(state);
    expect(rows.map((r) => ({ id: r.id, source: r.source }))).toEqual([{ id: "boost", source: "core" }]);
    // The capability half of the pair: the one surviving row carries the grant. If Phase 2.2 had
    // retired the row by breaking the grant, this is what would redden.
    expect(rows[0]!.costEarmarked).toBe(true);
    expect(rows[0]!.cost).toBe("Free");
  });

  test("the Power Up protocol still enumerates as its own row — the retirement removed the DUPLICATE, not the affordance that grants", () => {
    const { state } = everestInPlay();
    const row = rowsFor(state).find((r) => r.id === POWER_UP_ID);
    if (!row) throw new Error("the Everest enumerated no Power Up row — the gather vector is gone");
    expect(row.resolvable).toBe(true);
    // Its second clause is conditioned, but `conditionsAllUnmet` is `every` and the status clause
    // is unconditional, so the row never greys out on the idempotency guard.
    expect(row.conditionUnmet).toBe(false);
  });

  test("no enumerated row is falsely greyed out by a question the bar cannot answer", () => {
    // `pg_patch`/`pg_corrective` condition on `who: "target"` and on adjacency to the target.
    // Neither is answerable while enumerating a bar — there is no target — so `selfDecidablePredicate` must leave them ungated rather than resolving `target`
    // to `undefined`, reading `false`, and greying the row out permanently. Asserted FROM THE
    // OUTSIDE against the real Everest: a row is only ever blocked by a question that could
    // actually be answered here.
    const { state } = everestInPlay();
    for (const row of rowsFor(state)) {
      expect({ id: row.id, conditionUnmet: row.conditionUnmet }).toEqual({ id: row.id, conditionUnmet: false });
    }
  });
});
