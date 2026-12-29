/**
 * INTEGRATION — Covering Fire's self-clear, the FULL real chain (`covering-fire-reaction-
 * completion` Phase 2, `decisions/0108` §2). The Phase 2 Validation seam this tracker calls
 * out explicitly: "a REQUIRED test driving the full real chain, NO `pilotEffectIds`/fixture
 * injection of the TRIGGER content" — a caster real-casts `t_heavy_gunner:1` (Covering Fire),
 * planting BOTH companion markers (`Covering Fire Mark` on the target, `Covering Fire Watcher`
 * on the caster), then the marked mover genuinely attacks and damages the caster, and the
 * `on_damage_taken` automatic self-clear (`reactionRegistry.ts`'s `compileAutomaticOutcome`,
 * threaded per-handler `carrierSource` — Phase 2 step 1) fires for real.
 *
 * Deliberately a SEPARATE file from `heavy-gunner.1.test.ts` (not folded into it): `heavy-gunner.1.test.ts`
 * still asserts the entity carries exactly ONE open demand (`carrier_source_effect_reach`) —
 * this file proves the self-clear MECHANISM works end to end WITHOUT resolving that demand
 * (clause (b), "ends if the target damages you," stays un-authored on the entity itself until
 * Phase 2 step 4's own session). `pilotEffectIds` here is used only to gather the ACTION being
 * cast (`t_heavy_gunner:1` itself) — the standard, unavoidable vector every action entry test uses
 * to reach a real cast; it is never used to inject the trigger/self-clear content, which is
 * reached purely through the real planted statuses + a real follow-up attack.
 *
 * **The required two-caster control** (the source-scoping proof, the whole point of Phase 2
 * step 1's per-handler `carrierSource` threading): a SECOND, wholly independent Heavy Gunner
 * casts on a SECOND target in the SAME arena. The marked mover from the FIRST pairing damaging
 * the SECOND caster must NOT cross-clear — proving the self-clear reads THIS firing's own
 * carrying instance's source, not a value shared across the whole `on_damage_taken` gather (a
 * bug that would misfire the moment two casters' handlers are ever in scope together).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type DamageStep, type EncounterState, type StatusRemoveStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, resolveActivate, scriptedDiceSource, SEED_OVERLAY, type EffectsConfig, type Resolved } from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_heavy_gunner:1";
const MARK_ID = "Covering Fire Mark";
const WATCHER_ID = "Covering Fire Watcher";

const WEAPON: WeaponProfile = {
  id: "mw_test_heavy_cannon",
  name: "Test Heavy Cannon",
  type: "Rifle",
  mount: "Heavy",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function pilot(id: string, opts: { pilotEffectIds?: string[]; x: number; y: number }): Combatant {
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
      weapons: [WEAPON],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(opts.x, opts.y),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolvedOrThrow(r: { kind: string }): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r as Resolved;
}

/** The real shipped overlay this whole file drives against — `t_heavy_gunner:1` + its two
 * companion markers. Module-level (not per-`describe`) so `cast`/`attack` below can close over
 * it directly (keeping their own param counts at the `max-params-3` lint ceiling). */
const OVERLAY: Record<string, OverlayEntry> = {
  ...SEED_OVERLAY,
  [ENTITY_ID]: loadEntry(ENTITY_ID),
  [MARK_ID]: loadEntry(MARK_ID),
  [WATCHER_ID]: loadEntry(WATCHER_ID),
};

/** Real-cast Covering Fire: `casterId` -> `targetId`. */
function cast(state: EncounterState, casterId: string, targetId: string): EncounterState {
  const intent: RequestActivate = { type: "request_activate", actor: casterId, action: ENTITY_ID, target: targetId };
  const effects: EffectsConfig = { overlay: OVERLAY };
  const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects }));
  return unwrap(applyEncounter(state, r.command)).state;
}

/** A real (non-reaction) attack from `attackerId` -> `defenderId`. d20=15 + attackBonus 2 = 17 >= evasion 8 — a clean hit.
 * Activates `attackerId`'s turn first — `gatherReaction`'s `on_damage_taken` interception window
 * only consults during sequenced combat (`ctx.state.activation.turn.phase === "acting"`). Returns
 * both the resolved outcome AND the (activated) base state the caller should apply it onto. */
function attack(state: EncounterState, attackerId: string, defenderId: string) {
  const activated = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: attackerId })).state;
  const intent: RequestAttack = { type: "request_attack", attacker: attackerId, target: { kind: "unit", id: defenderId }, weapon: WEAPON.id, accuracy: 0 };
  const resolved = resolvedOrThrow(resolve({ state: activated, intent, input: diceInputSource(scriptedDiceSource([15, 4, 3, 3])), effects: { overlay: OVERLAY } }));
  return { resolved, activated };
}

describe("integration: t_heavy_gunner:1's Covering Fire — the source-scoped self-clear, full real chain (covering-fire-reaction-completion Phase 2)", () => {
  /** Two INDEPENDENT Heavy Gunner casters, each marking their own target, in ONE shared arena:
   * A -> B (A carries the Watcher, B carries the Mark, both sourced "A"), and A2 -> C (A2
   * carries the Watcher, C carries the Mark, both sourced "A2"). */
  function twoCasterArena(): EncounterState {
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID], x: 0, y: 0 });
    const B = pilot("B", { pilotEffectIds: [ENTITY_ID], x: 5, y: 0 });
    const A2 = pilot("A2", { pilotEffectIds: [ENTITY_ID], x: 10, y: 0 });
    const C = pilot("C", { pilotEffectIds: [ENTITY_ID], x: 15, y: 0 });
    let state = arena(A, B, A2, C);
    state = cast(state, "A", "B");
    state = cast(state, "A2", "C");
    expect(state.combatants.B!.statuses.map((s) => s.name).sort()).toEqual([MARK_ID, "Impaired"]);
    expect(state.combatants.A!.statuses.map((s) => s.name)).toEqual([WATCHER_ID]);
    expect(state.combatants.C!.statuses.map((s) => s.name).sort()).toEqual([MARK_ID, "Impaired"]);
    expect(state.combatants.A2!.statuses.map((s) => s.name)).toEqual([WATCHER_ID]);
    return state;
  }

  test("REQUIRED: the marked mover damaging the caster fires the real self-clear — B's Mark and A's Watcher both clear; the SECOND, unrelated caster/target pairing (A2/C) is untouched", () => {
    const state = twoCasterArena();

    // B (marked by A) attacks A — a genuine hit landing damage on A.
    const { resolved: r, activated } = attack(state, "B", "A");
    const dmg = r.steps.find((s): s is DamageStep => s.op === "damage");
    if (!dmg) throw new Error("expected the attack to actually deal damage");

    const removed = r.steps
      .filter((s): s is StatusRemoveStep => s.op === "status_remove")
      .map((s) => ({ target: s.target, status: s.status }));
    expect(removed.sort((x, y) => x.status.localeCompare(y.status))).toEqual(
      [
        { target: "B", status: MARK_ID },
        { target: "A", status: WATCHER_ID },
      ].sort((x, y) => x.status.localeCompare(y.status)),
    );

    const after = unwrap(applyEncounter(activated, r.command)).state;
    expect(after.combatants.B!.statuses.map((s) => s.name)).toEqual(["Impaired"]); // Mark cleared, Impaired stays (separate status).
    expect(after.combatants.A!.statuses).toEqual([]); // Watcher cleared.
    // The independent A2/C pairing never enters this resolution — untouched.
    expect(after.combatants.A2!.statuses.map((s) => s.name)).toEqual([WATCHER_ID]);
    expect(after.combatants.C!.statuses.map((s) => s.name).sort()).toEqual([MARK_ID, "Impaired"]);
  });

  test("REQUIRED CONTROL (the source-scoping proof): B — marked by A, NOT A2 — damaging A2 does NOT cross-clear A2's own Watcher, nor B's own (A-sourced) mark", () => {
    const state = twoCasterArena();

    // B (marked by A) attacks A2 (a DIFFERENT caster's own Watcher). If Phase 2 step 1 had
    // threaded a single shared `carrierSource` for the whole `on_damage_taken` gather (instead
    // of each handler's OWN), this is exactly the case that could misfire.
    const { resolved: r, activated } = attack(state, "B", "A2");
    const dmg = r.steps.find((s): s is DamageStep => s.op === "damage");
    if (!dmg) throw new Error("expected the attack to actually deal damage");

    const removed = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removed).toEqual([]); // nothing clears — B's mark is sourced "A", not "A2".

    const after = unwrap(applyEncounter(activated, r.command)).state;
    // Everything as it was: B still marked (by A), A still watching, A2 still watching (its own
    // clause correctly evaluated false and did nothing), C still marked (by A2).
    expect(after.combatants.B!.statuses.map((s) => s.name).sort()).toEqual([MARK_ID, "Impaired"]);
    expect(after.combatants.A!.statuses.map((s) => s.name)).toEqual([WATCHER_ID]);
    expect(after.combatants.A2!.statuses.map((s) => s.name)).toEqual([WATCHER_ID]);
    expect(after.combatants.C!.statuses.map((s) => s.name).sort()).toEqual([MARK_ID, "Impaired"]);
  });
});

describe("integration: t_heavy_gunner:1's Covering Fire — the MULTI-SOURCE hazard (`ll0-dsl-primitives-7` idiom-normalization session)", () => {
  /**
   * Written adversarially FIRST, against the then-shipped `if not has_status(...)`-guarded entry,
   * to check whether a SECOND, independent Heavy Gunner casting Covering Fire on a target a
   * FIRST Heavy Gunner already marked would silently fail to take over — confirmed RED: under
   * the guarded shape, the guard read false (the target already carries A's mark), the removal
   * was skipped, and `add_status` then ALSO no-op'd against its own frozen "already present"
   * read — nothing happened at all. A2's cast was a near-total no-op: A2's own Watcher planted
   * (since A2 had none before), but it can never fire — its `on_damage_taken` condition checks
   * for a Mark sourced by A2, and the target's mark stayed sourced by A forever.
   *
   * Root cause differs from `t_exemplar:1`'s bug (`decisions/0125`): dropping the guard ALONE
   * does not fix this — `remove_status_from_source`'s default `scope: "source"` can only ever
   * find the ACTING combatant's own prior instance, never a rival's, guard or no guard (verified
   * directly against an unconditional-but-still-`scope:"source"` shape: byte-identical hazard).
   * The fix pairs a bare, target-scoped `remove_status {target:"target"}` (ANY source, clears
   * whatever currently sits on the CHOSEN target) alongside the pre-existing source-scoped
   * `remove_status_from_source` (clears the caster's OWN prior mark elsewhere) — see the module doc
   * (`heavy-gunner.ts`) for the reasoning, including why the two atoms' ORDER is
   * load-bearing for undo fidelity on the (separately covered, `heavy-gunner.1.test.ts`) same-target
   * self-recast case.
   */
  test("REQUIRED ADVERSARIAL: a SECOND Heavy Gunner (A2) casting Covering Fire on a target (X) a FIRST Heavy Gunner (A) already marked TAKES OVER the mark — not a silent no-op leaving A's stale mark standing", () => {
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID], x: 0, y: 0 });
    const X = pilot("X", { pilotEffectIds: [ENTITY_ID], x: 5, y: 0 });
    const A2 = pilot("A2", { pilotEffectIds: [ENTITY_ID], x: 10, y: 0 });
    let state = arena(A, X, A2);

    state = cast(state, "A", "X");
    expect(state.combatants.X!.statuses.map((s) => s.name).sort()).toEqual([MARK_ID, "Impaired"]);
    expect(state.combatants.X!.statuses.find((s) => s.name === MARK_ID)?.source).toBe("A");

    // A2 (a wholly independent Heavy Gunner) now marks the SAME target X.
    state = cast(state, "A2", "X");

    // The mark TAKES OVER — sourced by A2, not the stale A. Exactly one live instance (no
    // duplicate/accumulation): the target-scoped removal cleared A's stale instance first.
    const marksOnX = state.combatants.X!.statuses.filter((s) => s.name === MARK_ID);
    expect(marksOnX).toHaveLength(1);
    expect(marksOnX[0]!.source).toBe("A2");
    expect(state.combatants.X!.statuses.map((s) => s.name).sort()).toEqual([MARK_ID, "Impaired"]);

    // A2 genuinely gets their own live Watcher, correctly wired to fire on THEIR OWN mark.
    expect(state.combatants.A2!.statuses).toEqual([{ name: WATCHER_ID, expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A2" }]);

    // The end-to-end proof this was a real takeover, not just a source-field flip: X now
    // damaging A2 (not A) fires A2's self-clear for real.
    const { resolved: r, activated } = attack(state, "X", "A2");
    const dmg = r.steps.find((s): s is DamageStep => s.op === "damage");
    if (!dmg) throw new Error("expected the attack to actually deal damage");
    const removed = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove").map((s) => ({ target: s.target, status: s.status }));
    expect(removed.sort((x, y) => x.status.localeCompare(y.status))).toEqual(
      [
        { target: "X", status: MARK_ID },
        { target: "A2", status: WATCHER_ID },
      ].sort((x, y) => x.status.localeCompare(y.status)),
    );
    const after = unwrap(applyEncounter(activated, r.command)).state;
    expect(after.combatants.X!.statuses.map((s) => s.name)).toEqual(["Impaired"]); // Mark cleared.
    expect(after.combatants.A2!.statuses).toEqual([]); // Watcher cleared.
    // A (the FIRST, now-superseded caster) was never touched by this exchange — their own
    // Watcher (planted by their own first cast, now dangling and permanently unreachable since
    // A2 took over the mark) is untouched by this attack, exactly as it should be: A's Watcher's
    // own condition checks for a Mark sourced by A, which no longer exists anywhere.
    expect(after.combatants.A!.statuses).toEqual([{ name: WATCHER_ID, expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" }]);
  });
});
