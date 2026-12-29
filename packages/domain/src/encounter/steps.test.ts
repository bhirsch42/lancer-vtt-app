/**
 * **`StatusInstance` round-trip through a REAL undo.**
 *
 * A `StatusInstance` is rebuilt field-by-field from a *closed facet list* at three seams —
 * `makeStatusInstance` (`./model/statuses.ts`, the one constructor behind `apply_status`,
 * `status_add` and `grant_ruling`), `steps.ts`'s `invertStep` (both directions), and
 * `statusRestoreFacets` (`./handlers/context.ts`, the `remove_status` inverse-builder). Any
 * field missing from one of them vanishes on undo with **no type error and no crash**: the
 * chip comes back looking identical and is mechanically empty forever.
 *
 * These drive `EncounterHistory.undo()`/`redo()`, not `invertStep` directly, because the
 * bug is a dropped field somewhere along the real path and a synthetic `invertStep` call
 * only exercises one of the three seams. The compile-time companions — the ones that catch
 * the *next* field rather than this one — are `_EveryStatusFacetCarriedFromInstance` /
 * `_EveryStatusFacetCarriedFromStep` in `./steps.ts`, `_EveryStatusInstanceFacetRestored` in
 * `./handlers/context.ts` and `_EveryStatusInstanceFacetBuilt` in `./model/statuses.ts`, all
 * keyed on `keyof StatusInstance` (the SOURCE key set: an output-key pin passes when a new
 * source field is simply never carried).
 */
import { describe, expect, test } from "bun:test";
import { applyResolvedStep } from "./applyResolved";
import { EncounterHistory } from "./history";
import { emptyEncounter } from "./migrate";
import { applyEncounter } from "./reducer";
import type { Combatant, EncounterState, RulingSpec, StatusInstance } from "./types";
import type { ResolvedStep } from "./steps";

const GM = "gm-1";

const RULING: RulingSpec = { reason: "great idea with the smoke", accuracy: 1, consumeOnAttack: true };

/** Every optional facet of a `StatusInstance` set at once, so a drop at any site is visible. */
const FULLY_FACETED: StatusInstance = {
  name: "Called Shot",
  expiry: { kind: "turn", edge: "end", who: "target" },
  source: "u2",
  partner: "u2",
  weapon: "w-key-1",
  cause: "tech",
  suspended: true,
  appliedTurn: 3,
  ruling: RULING,
};

function unit(id: string, statuses: StatusInstance[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses,
    pos: null,
  };
}

function seeded(statuses: StatusInstance[]): EncounterState {
  const base = emptyEncounter("enc-1", "Ruling round-trip");
  return {
    ...base,
    combatants: { u1: unit("u1", statuses), u2: unit("u2") },
    order: ["u1", "u2"],
  };
}

/** `u1`'s live instance of `name`, or `undefined`. */
function instanceOn(h: EncounterHistory, name: string): StatusInstance | undefined {
  return h.state.combatants["u1"]?.statuses.find((s) => s.name === name);
}

describe("StatusInstance survives a real undo with every facet intact", () => {
  test("remove_status → undo restores the whole instance, ruling included", () => {
    const h = new EncounterHistory({ state: seeded([FULLY_FACETED]) });

    const removed = h.applyCommand(
      { type: "remove_status", actorId: GM, combatantId: "u1", status: "Called Shot" },
      GM,
    );
    expect(removed.ok).toBe(true);
    expect(instanceOn(h, "Called Shot")).toBeUndefined();

    expect(h.undo(GM).ok).toBe(true);
    // The whole instance, field for field — not just "a chip named Called Shot is back".
    expect(instanceOn(h, "Called Shot")).toEqual(FULLY_FACETED);
  });

  test("remove_status → undo → redo → undo still restores the whole instance", () => {
    const h = new EncounterHistory({ state: seeded([FULLY_FACETED]) });
    h.applyCommand({ type: "remove_status", actorId: GM, combatantId: "u1", status: "Called Shot" }, GM);
    h.undo(GM);
    h.redo(GM);
    expect(instanceOn(h, "Called Shot")).toBeUndefined();
    h.undo(GM);
    expect(instanceOn(h, "Called Shot")).toEqual(FULLY_FACETED);
  });

  test("apply_resolved status_remove → undo restores the whole instance (the rules-atom path)", () => {
    const h = new EncounterHistory({ state: seeded([FULLY_FACETED]) });
    // The step-layer twin of the command above: this is the path a compiled ruling's own
    // self-removal takes, so its undo is what puts a burned ruling back.
    const steps: ResolvedStep[] = [
      {
        op: "status_remove",
        target: "u1",
        status: "Called Shot",
        expiry: FULLY_FACETED.expiry,
        appliedTurn: FULLY_FACETED.appliedTurn,
        source: FULLY_FACETED.source,
        partner: FULLY_FACETED.partner,
        weapon: FULLY_FACETED.weapon,
        cause: FULLY_FACETED.cause,
        ruling: FULLY_FACETED.ruling,
      },
    ];
    expect(h.applyCommand({ type: "apply_resolved", actorId: GM, steps }, GM).ok).toBe(true);
    expect(instanceOn(h, "Called Shot")).toBeUndefined();

    h.undo(GM);
    const back = instanceOn(h, "Called Shot");
    // `suspended` is NOT carried on the step layer (no `status_add` field for it — the
    // suspend flag has its own `status_suspend_set` step), so the step-path round-trip is
    // asserted over the facets the step layer actually carries.
    expect(back).toEqual({ ...FULLY_FACETED, suspended: undefined });
  });
});

/**
 * **The two status constructors agree.** `apply_status` (command tier) and `status_add` (step
 * tier) both build their instance through `makeStatusInstance`; this drives the same facet
 * bundle down each real path and compares the results, so a call site that stops forwarding a
 * facet the other still forwards goes red. `suspended` is left out: `StatusAddStep` has no
 * such field by design (`steps.ts`'s `UncarriedStatusFacet`).
 */
describe("apply_status and status_add build the same StatusInstance", () => {
  type Bundle = Omit<StatusInstance, "suspended" | "expiry"> & { expiry?: StatusInstance["expiry"] };

  function viaCommand(b: Bundle): StatusInstance | undefined {
    const { name, ...facets } = b;
    const r = applyEncounter(seeded([]), {
      type: "apply_status",
      actorId: GM,
      combatantId: "u1",
      status: name,
      ...facets,
    });
    if (!r.ok) throw new Error(r.error.message);
    return r.value.state.combatants["u1"]?.statuses.find((s) => s.name === name);
  }

  function viaStep(b: Bundle): StatusInstance | undefined {
    const { name, ...facets } = b;
    const next = applyResolvedStep(seeded([]), { op: "status_add", target: "u1", status: name, ...facets });
    return next.combatants["u1"]?.statuses.find((s) => s.name === name);
  }

  const { suspended: _suspended, ...EVERY_STEP_FACET } = FULLY_FACETED;

  test("every facet the step carries survives both paths identically", () => {
    const cmd = viaCommand(EVERY_STEP_FACET);
    expect(cmd).toStrictEqual(EVERY_STEP_FACET);
    expect(viaStep(EVERY_STEP_FACET)).toStrictEqual(cmd);
  });

  test("an absent appliedTurn stays absent on both paths (never defaulted, decisions/0132)", () => {
    const { appliedTurn: _appliedTurn, ...bundle } = EVERY_STEP_FACET;
    const cmd = viaCommand(bundle);
    expect(cmd).toStrictEqual(bundle);
    expect(cmd).not.toHaveProperty("appliedTurn");
    expect(viaStep(bundle)).toStrictEqual(cmd);
  });

  test("an absent expiry defaults to until_removed on both paths", () => {
    const bundle: Bundle = { name: "Marked" };
    const cmd = viaCommand(bundle);
    expect(cmd).toStrictEqual({ name: "Marked", expiry: { kind: "until_removed" } });
    expect(viaStep(bundle)).toStrictEqual(cmd);
  });
});
