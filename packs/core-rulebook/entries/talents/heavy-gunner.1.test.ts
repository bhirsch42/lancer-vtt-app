/**
 * Entry test — `t_heavy_gunner:1` (Heavy Gunner rank 1, "Covering Fire"; no open demands).
 *
 * RAW: "Quick action — choose a character within line of sight and Range of one of your Heavy
 * ranged weapons, and within 10 spaces: they are Impaired until the start of your next turn.
 * For the duration, if your target moves more than 1 space, they clear Impaired, but you may
 * attack them as a reaction with a Heavy ranged weapon for half damage, Heat, or Burn, and then
 * this effect ends. ... Covering Fire can only affect one character at a time ... and it
 * immediately ends if your target damages you." The entry splits this into FOUR parts:
 *
 *   - **MECHANIZED, unchanged since `reaction-interrupt-window`:** the automatic Impaired grant
 *     — `add_status {status:'Impaired', until:'source_next_turn_start', target:'target'}`.
 *     `source_next_turn_start` is keyed to the ACTIVATOR's (Heavy Gunner's) own next turn —
 *     "your" reads as the Heavy Gunner, source (self) ≠ target (the chosen enemy). The
 *     eligible-target restriction (LOS/Range/Heavy-weapon/10 spaces) is GM/UI-adjudicated
 *     legality, NOT resolve-time enforced — mirrors `act_lock_on`'s own standing precedent.
 *   - **MECHANIZED (`reaction-interrupt-window` Phase 4) — the auto-clear-on-move half:** the
 *     SAME `add_status` also plants a companion marker, `"Covering Fire Mark"` (own entry
 *     and entry test in `packs/core-rulebook/entries/statuses/covering-fire-mark.ts`),
 *     which carries a non-optional `on_move` clause gated on `declared_move_distance`. Reached
 *     off the real MOVER's own `c.statuses` — no `pilotEffectIds`/fixture injection.
 *   - **NEWLY MECHANIZED this session (`third-party-reaction-offer` Phase 3):**
 *     (a) **the take-or-decline reaction-attack OFFER** — the SAME companion marker now ALSO
 *     carries an `optional: true` `on_move` clause (`checkpointRegistry.ts`'s
 *     `compileAuthoredMoveReactionOffers`, Phase 2 SHIPPED) that halts the move checkpoint and
 *     routes a take/decline offer to the mark's own `source` (the ACTIVATOR — a genuine third
 *     party relative to the mover's move). Proven end-to-end in the companion status entry's own
 *     entry test (real gather-path reachability, no injection). "Take" reuses the existing
 *     `request_attack{reaction:true}` sibling UNMODIFIED — the shot fires at FULL damage until
 *     Phase 4's half-damage modifier op lands (an honest, deliberately recorded partial — see
 *     the `half_damage_reaction_modifier` demand below).
 *     (c) **single-slot replace across DIFFERENT targets** — the quick action's effect list now
 *     OPENS with `{op:'remove_status_from_source', status:'Covering Fire Mark'}` (Phase 1's
 *     cross-target op): recasting on a NEW target first clears any prior mark this SAME
 *     ACTIVATOR left on an OLDER target. Proven end-to-end below (cast on B, recast on C, B's
 *     mark is gone, C's is fresh).
 *   - **NEWLY MECHANIZED (`covering-fire-reaction-completion` Phase 1 SESSION):** the
 *     take-or-decline reaction shot itself now deals **half damage/Heat/Burn**, each
 *     independently round-up (Golden Rule II). This is NOT a content DSL atom on this entry —
 *     it's mechanized by `backend/src/encounterRoomCore.ts`'s server-stamp
 *     (`EncounterRoom.stampReactionDamageScale`), which derives eligibility from LIVE STATE (a
 *     `request_attack{reaction:true}` whose target carries a status named exactly
 *     `"Covering Fire Mark"`, sourced from the attacker) and stamps `RequestAttack.damageScale:
 *     "half"` server-side; `resolve.ts`'s `applyDamageScale` then halves the settled damage/Heat/
 *     Burn deltas. **The load-bearing link this entry test proves: the planted marker's NAME must
 *     read exactly `"Covering Fire Mark"`** — the server-stamp keys on that literal string, so a
 *     content rename here would silently un-halve the shot with no schema/type error to catch
 *     it. This pack has no dependency on `@lancer-vtt/backend` (no `EncounterRoom` reachable
 *     here — the same boundary `t_hunter:1`'s entry test documents), so the test below sets
 *     `damageScale: "half"` directly on the intent, EXACTLY as if the room had already stamped
 *     it — it proves the CONTENT/reachability half (a real cast plants a mark with the exact
 *     name the stamp reads, and the halved-damage resolve.ts application composes end to end
 *     with that real cast), NOT the stamp DERIVATION itself (mark presence → server stamp),
 *     which is proven at the room seam (`backend/src/encounterRoom.reactionDamageScale.test.ts`)
 *     and at the resolve.ts application seam (`packages/rules/src/encounter/resolve.a2.test.ts`'s
 *     "the shared ×0.5 damage-scaling op" suite). Mirrors `resolve.a2.test.ts`'s own framing.
 *   - **CLOSED (`covering-fire-reaction-completion` Phase 2) — the entity is now a genuine FULL
 *     CLEAR:** (b) "ends if the target damages you" — the shipped
 *     quick action now ALSO plants a second companion status, "Covering Fire Watcher"
 *     (self-sourced, self-targeted on the ACTIVATOR), carrying a non-optional `on_damage_taken`
 *     clause gated on `has_status{who:"attacker", status:"Covering Fire Mark", source:"carrier"}` that
 *     clears BOTH the Mark and the Watcher the moment the marked mover deals the caster any
 *     attributed damage. Reached via `reactionRegistry.ts`'s `compileAutomaticOutcome`, which now
 *     threads the firing handler's OWN `carrierSource` into its `PredicateContext` (Phase 2 step
 *     1, per-handler — not shared across the gather, proven by the required two-caster control).
 *     The single-caster happy path is proven directly below; the deeper two-caster
 *     source-scoping control lives in the colocated `coveringFireSelfClear.test.ts` (kept
 *     separate — see that file's own doc — not duplicated here).
 *
 * **The gather mechanism** mirrors `t_crack_shot:1`'s entry test exactly (same doc there,
 * abbreviated here): `freezePilotEffectIds` snapshots `"t_heavy_gunner:1"` onto
 * `CombatantBase.pilotEffectIds`; `resolveActivate`/`gatherActions` resolve it off that exact
 * address. Unlike Crack Shot (self-only), this action's `intent.target` binds `ctx.actors.target`
 * — `resolveActivate`'s own doc: "`target` to `intent.target` (a self-action omits it)".
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  invertSteps,
  squareCell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type StatusAddStep,
  type StatusRemoveStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  gatherActions,
  intentCost,
  resolve,
  resolveActivate,
  resolveMoveTrigger,
  ResolveError,
  scriptedDiceSource,
  SEED_OVERLAY,
  type EffectsConfig,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_heavy_gunner:1";
const MARK_ID = "Covering Fire Mark";
const WATCHER_ID = "Covering Fire Watcher";

function pilot(id: string, opts: { pilotEffectIds?: string[]; x?: number; y?: number; weapons?: WeaponProfile[] }): Combatant {
  const { x, y } = opts;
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
      weapons: opts.weapons ?? [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    ...(x !== undefined && y !== undefined ? { pos: squareCell(x, y) } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolveActivate>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

describe("t_heavy_gunner:1 — Covering Fire, a genuine FULL CLEAR (`covering-fire-reaction-completion` Phase 2)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const mark = loadEntry(MARK_ID);
  const watcher = loadEntry(WATCHER_ID);

  test("the shipped entry schema-validates as the cross-target-replace + three-status-granting quick action (Mark + Watcher, `ll0-dsl-primitives-7` idiom-normalization session)", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            // Bare, target-scoped, ANY source — clears whatever mark currently sits on the
            // CHOSEN target (a rival caster's own instance included), enabling this cast to take
            // over. Must come BEFORE the source-scoped removal below: see that atom's own comment
            // for why the order is load-bearing for undo fidelity on a same-target self-recast.
            { op: "remove_status", status: "Covering Fire Mark", target: "target" },
            // Source-scoped (default), roster-wide reach — clears the ACTING caster's OWN prior
            // mark wherever it sits (the cross-target self-clear). Full-faceted step (captures
            // expiry/source/partner), so it must come SECOND: `invertSteps` reverses order, so on
            // a same-target self-recast (where BOTH this atom and the bare one above match the
            // SAME live instance) this one's inverse runs FIRST on undo and wins `status_add`'s
            // idempotent-by-name race, restoring the exact original facets instead of a
            // default-faceted ghost from the bare atom's inverse.
            { op: "remove_status_from_source", status: "Covering Fire Mark" },
            { op: "remove_status_from_source", status: "Covering Fire Watcher" },
            { op: "add_status", status: "Impaired", until: { kind: "turn", edge: "start", who: "source" }, target: "target" },
            { op: "add_status", status: "Covering Fire Mark", until: { kind: "turn", edge: "start", who: "source" }, target: "target" },
            { op: "add_status", status: "Covering Fire Watcher", until: { kind: "turn", edge: "start", who: "source" }, target: "self" },
          ],
        },
      ],
    });
    // `covering-fire-reaction-completion` Phase 1 resolved `half_damage_reaction_modifier`;
    // Phase 2 resolved the last remaining demand, `carrier_source_effect_reach` (clause (b),
    // "ends if the target damages you") — the entity is now a genuine FULL CLEAR.
  });

  test("reachable off a real combatant's own pilotEffectIds address, and lands the chosen target Impaired + marked, sourced by the ACTIVATOR (not the target)", () => {
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID] });
    const B = pilot("B", {});
    const state = arena(A, B);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [MARK_ID]: mark, [WATCHER_ID]: watcher };

    const actionId = A.base.pilotEffectIds![0]!;
    expect(actionId).toBe(shipped.id);
    expect(gatherActions({ ownerId: A.id, entityId: actionId, overlay })).toHaveLength(1);

    const intent: RequestActivate = { type: "request_activate", actor: "A", action: actionId, target: "B" };
    const effects: EffectsConfig = { overlay };
    const r = resolved(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects }));

    const added = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(added).toHaveLength(3); // Impaired + Mark on B, Watcher on A (`covering-fire-reaction-completion` Phase 2 step 3).
    const impaired = added.find((s) => s.status === "Impaired");
    const mark_ = added.find((s) => s.status === "Covering Fire Mark");
    const watcher_ = added.find((s) => s.status === "Covering Fire Watcher");
    if (!impaired || !mark_ || !watcher_) throw new Error("expected Impaired, Covering Fire Mark, AND Covering Fire Watcher status_add steps");
    for (const s of [impaired, mark_]) {
      expect(s.target).toBe("B"); // the CHOSEN target becomes Impaired + marked, not the activator.
      expect(s.expiry).toEqual({ kind: "turn", edge: "start", who: "source" });
      expect(s.source).toBe("A"); // "your next turn" = the ACTIVATOR's turn (source), cross-combatant.
    }
    // The Watcher plants on the ACTIVATOR itself (self-sourced, self-targeted) — the self-clear
    // half rides ON the caster, not the marked target.
    expect(watcher_.target).toBe("A");
    expect(watcher_.expiry).toEqual({ kind: "turn", edge: "start", who: "source" });
    expect(watcher_.source).toBe("A");

    // The economy prices it as a Quick action.
    expect(intentCost(intent, overlay, state)).toMatchObject({ points: 1, reaction: false, label: "quick" });
  });

  test("end-to-end (Phase 4): cast Covering Fire for real, then a genuine >1-space declared move clears BOTH Impaired and the mark — no injection anywhere in this chain", () => {
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID], x: 0, y: 0 });
    const B = pilot("B", { x: 5, y: 0 });
    const state = arena(A, B);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [MARK_ID]: mark, [WATCHER_ID]: watcher };

    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const cast = resolved(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));
    const marked = unwrap(applyEncounter(state, cast.command)).state;
    expect(marked.combatants.B!.statuses.map((s) => s.name).sort()).toEqual(["Covering Fire Mark", "Impaired"]);

    // B declares a 3-space move (5,0) -> (8,0) — genuinely >1 space.
    const movedTrigger = resolveMoveTrigger({
      state: marked,
      carrierId: "B",
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
      declaredMove: { from: squareCell(5, 0), to: squareCell(8, 0) },
    });
    if (movedTrigger === null) throw new Error("expected the mark's on_move clause to fire");
    const removed = movedTrigger.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removed.map((s) => s.status).sort()).toEqual(["Covering Fire Mark", "Impaired"]);

    const cleared = unwrap(applyEncounter(marked, movedTrigger.command)).state;
    expect(cleared.combatants.B!.statuses).toEqual([]);
  });

  test("end-to-end (Phase 4): a genuine 1-space (NOT >1) declared move leaves both statuses untouched", () => {
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID], x: 0, y: 0 });
    const B = pilot("B", { x: 5, y: 0 });
    const state = arena(A, B);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [MARK_ID]: mark, [WATCHER_ID]: watcher };

    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const cast = resolved(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));
    const marked = unwrap(applyEncounter(state, cast.command)).state;

    const movedTrigger = resolveMoveTrigger({
      state: marked,
      carrierId: "B",
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
      declaredMove: { from: squareCell(5, 0), to: squareCell(6, 0) }, // distance 1, not > 1
    });
    expect(movedTrigger).toBeNull();
  });

  test("end-to-end (Phase 3, single-slot replace): recasting Covering Fire on a DIFFERENT target clears the SAME activator's prior mark off the OLD target", () => {
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID], x: 0, y: 0 });
    const B = pilot("B", { x: 5, y: 0 });
    const C = pilot("C", { x: 5, y: 5 });
    const state = arena(A, B, C);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [MARK_ID]: mark, [WATCHER_ID]: watcher };

    // First cast: A marks B.
    const firstIntent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const firstCast = resolved(resolveActivate({ state, intent: firstIntent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));
    const afterFirst = unwrap(applyEncounter(state, firstCast.command)).state;
    expect(afterFirst.combatants.B!.statuses.map((s) => s.name).sort()).toEqual(["Covering Fire Mark", "Impaired"]);

    // Second cast: the SAME activator (A) recasts on C — a DIFFERENT target. B's mark (sourced
    // from A) must clear; B's Impaired is untouched (a separate, non-source-scoped status); C
    // gets a fresh Impaired + Covering Fire Mark, sourced by A.
    const secondIntent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "C" };
    const secondCast = resolved(resolveActivate({ state: afterFirst, intent: secondIntent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));

    // The bare, target-scoped removal (`ll0-dsl-primitives-7`) is a no-op here — C never carried
    // a mark from anyone — so the only removal is the source-scoped atom finding A's own stale
    // mark on B. A's own Watcher ALSO now unconditionally refreshes (remove+add) on every recast,
    // cross-target included, now that the guard is gone — see the SAME-target test below for why
    // that refresh is safe (idempotent end-state, undo-fidelity verified).
    const removed = secondCast.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removed).toEqual([
      { op: "status_remove", target: "B", status: "Covering Fire Mark", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" },
      { op: "status_remove", target: "A", status: "Covering Fire Watcher", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" },
    ]);
    const added = secondCast.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(added.map((s) => s.status).sort()).toEqual(["Covering Fire Mark", "Covering Fire Watcher", "Impaired"]);

    const afterSecond = unwrap(applyEncounter(afterFirst, secondCast.command)).state;
    // B keeps Impaired (untouched, separate status) but loses the mark; C carries both, fresh.
    expect(afterSecond.combatants.B!.statuses.map((s) => s.name)).toEqual(["Impaired"]);
    expect(afterSecond.combatants.C!.statuses.map((s) => s.name).sort()).toEqual(["Covering Fire Mark", "Impaired"]);
    // A's Watcher refreshed (remove+add) rather than persisting untouched, but the END STATE is
    // identical to before — same name/expiry/source, just a fresh instance underneath.
    expect(afterSecond.combatants.A!.statuses).toEqual([
      { name: "Covering Fire Watcher", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" },
    ]);
  });

  test("end-to-end (`covering-fire-reaction-completion` Phase 1): a REAL cast plants a mark named exactly \"Covering Fire Mark\" — the literal name the room's server-stamp keys on — and the reaction shot's outgoing damage halves rounded up when `damageScale: \"half\"` is set (as the room would stamp it); the SAME shot with no damageScale deals FULL damage (control)", () => {
    const HEAVY_WEAPON: WeaponProfile = {
      id: "mw_heavy_cannon",
      name: "Heavy Cannon",
      type: "Rifle",
      mount: "Heavy",
      damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
      ap: false,
      overkill: false,
      reliable: 0,
    };
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID], x: 0, y: 0, weapons: [HEAVY_WEAPON] });
    const B = pilot("B", { x: 5, y: 0 });
    const state = arena(A, B);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [MARK_ID]: mark, [WATCHER_ID]: watcher };

    // Real cast: A activates Covering Fire on B — B carries the planted mark, sourced by A.
    // No pilotEffectIds/fixture injection anywhere in this chain.
    const castIntent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const cast = resolved(resolveActivate({ state, intent: castIntent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));
    const marked = unwrap(applyEncounter(state, cast.command)).state;
    const plantedMark = marked.combatants.B!.statuses.find((s) => s.name === "Covering Fire Mark");
    if (!plantedMark) throw new Error("expected B to carry the planted Covering Fire Mark");

    // The load-bearing literal-name assertion: `backend/src/encounterRoomCore.ts`'s
    // `EncounterRoom.stampReactionDamageScale` reads THIS EXACT string (the
    // `COVERING_FIRE_MARK_STATUS` const) off live state to decide whether a reaction shot gets
    // `damageScale: "half"` stamped — a content rename of this status (here or in the companion
    // "Covering Fire Mark" entry) would silently break the halve with no schema/type
    // error to catch it. Only a test asserting the LITERAL name catches that class of regression.
    expect(plantedMark.name).toBe("Covering Fire Mark");
    expect(plantedMark.source).toBe("A");

    // The reaction shot: A -> B, a `request_attack{reaction:true}`. `damageScale` is set here
    // EXACTLY as if the room had already stamped it (mirrors `resolve.a2.test.ts`'s own framing
    // for this op) — the stamp DERIVATION itself (mark presence -> server stamp) is proven at
    // the room seam (`backend/src/encounterRoom.reactionDamageScale.test.ts`), NOT here; this
    // pack has no dependency on `@lancer-vtt/backend` (see `t_hunter:1`'s entry test doc for the
    // same boundary). This entry test proves the CONTENT/reachability half: a real cast plants a
    // mark under the exact name the stamp reads, and the halved-damage application composes
    // end to end with that real cast.
    const reactionAttack = (damageScale?: "half"): RequestAttack => ({
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: HEAVY_WEAPON.id,
      accuracy: 0,
      reaction: true,
      ...(damageScale ? { damageScale } : {}),
    });

    // d20 = 10, attackBonus 2 -> total 12 >= B's evasion 8 (a clean hit, not a crit — nat 20
    // required for that). Damage dice [3, 4] -> preMitigation 7 (B carries no armor).
    const halved = resolved(
      resolve({ state: marked, intent: reactionAttack("half"), input: diceInputSource(scriptedDiceSource([10, 3, 4])), effects: { overlay } }),
    );
    const halvedDamage = halved.steps.find((s): s is DamageStep => s.op === "damage");
    if (!halvedDamage) throw new Error("expected a damage step on the halved reaction shot");
    expect(halvedDamage.preMitigation).toBe(7);
    expect(halvedDamage.final).toBe(4); // ceil(7/2) = 4 — Golden Rule II round-up.

    // Control: the SAME shot with NO damageScale deals FULL damage — proves the halve is
    // visibly doing the work, not an incidental artifact of the fixture.
    const full = resolved(
      resolve({ state: marked, intent: reactionAttack(), input: diceInputSource(scriptedDiceSource([10, 3, 4])), effects: { overlay } }),
    );
    const fullDamage = full.steps.find((s): s is DamageStep => s.op === "damage");
    if (!fullDamage) throw new Error("expected a damage step on the control (unscaled) reaction shot");
    expect(fullDamage.preMitigation).toBe(7);
    expect(fullDamage.final).toBe(7); // unhalved.
  });

  test("recasting on the SAME target is a genuine REFRESH (remove+add), not a no-op — for BOTH the Mark AND the Watcher (`ll0-dsl-primitives-7` idiom-normalization session: `add_status` is step-aware, so the guards are gone; the end STATE is identical to the old guarded no-op, just reached via explicit remove+add steps instead of a skip)", () => {
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID], x: 0, y: 0 });
    const B = pilot("B", { x: 5, y: 0 });
    const state = arena(A, B);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [MARK_ID]: mark, [WATCHER_ID]: watcher };

    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const first = resolved(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));
    const afterFirst = unwrap(applyEncounter(state, first.command)).state;
    expect(afterFirst.combatants.A!.statuses.map((s) => s.name)).toEqual(["Covering Fire Watcher"]);

    const second = resolved(resolveActivate({ state: afterFirst, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));
    // A same-target recast against an ALREADY-marked target now produces an explicit refresh:
    // BOTH Mark-removal atoms match the SAME live instance on B (the bare target-scoped one AND
    // the source-scoped one — this caster's own mark IS the one sitting on the chosen target), so
    // two `status_remove` steps land for the same instance (harmless: `status_remove`'s apply is
    // idempotent-by-name, and the DUPLICATE is intentional/load-bearing for the multi-source case
    // this session's own adversarial test proved was previously silently swallowed — see the
    // module doc for the full reasoning). The Watcher gets its own single
    // remove+add pair. Impaired is untouched — nothing removes it, so its `add_status` still
    // no-ops against the frozen "already present" read (unrelated to the Mark/Watcher fix).
    //
    // Atom ORDER used to be load-bearing for undo fidelity here, because the target-scoped
    // `remove_status` emitted a BARE step and only the source-scoped one carried facets — so the
    // full-faceted removal had to be the one whose inverse won. `ad-hoc-gm-rulings` D6 routed
    // both through the same `statusFacetsFromInstance` projection, so both steps are now
    // full-faceted and the undo no longer depends on which order they land in.
    expect(second.steps).toEqual([
      { op: "status_remove", target: "B", status: "Covering Fire Mark", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" },
      { op: "status_remove", target: "B", status: "Covering Fire Mark", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" },
      { op: "status_remove", target: "A", status: "Covering Fire Watcher", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" },
      { op: "status_add", target: "B", status: "Covering Fire Mark", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" },
      { op: "status_add", target: "A", status: "Covering Fire Watcher", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" },
    ]);
    const afterSecond = unwrap(applyEncounter(afterFirst, second.command)).state;
    expect(afterSecond.combatants.B!.statuses.map((s) => s.name).sort()).toEqual(["Covering Fire Mark", "Impaired"]);
    // exactly one instance of each — no duplicate accumulation, and the END STATE is unchanged.
    expect(afterSecond.combatants.B!.statuses).toHaveLength(2);
    // The Watcher survives on A with the SAME facets, refreshed underneath.
    expect(afterSecond.combatants.A!.statuses).toEqual([
      { name: "Covering Fire Watcher", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" },
    ]);

    // Undo fidelity, load-bearing given the duplicate Mark-removal steps above: inverting and
    // re-applying `second`'s own steps must restore B's mark with its EXACT original facets
    // (expiry + source), not a default-faceted ghost from the bare removal's own inverse.
    const undone = unwrap(
      applyEncounter(afterSecond, { type: "apply_resolved", actorId: "gm", steps: invertSteps(second.steps) }),
    ).state;
    expect(undone.combatants.B!.statuses.map((s) => s.name).sort()).toEqual(["Covering Fire Mark", "Impaired"]);
    expect(undone.combatants.B!.statuses.find((s) => s.name === "Covering Fire Mark")).toEqual({
      name: "Covering Fire Mark",
      expiry: { kind: "turn", edge: "start", who: "source" },
      appliedTurn: 0,
      source: "A",
    });
    expect(undone.combatants.A!.statuses).toEqual([
      { name: "Covering Fire Watcher", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" },
    ]);
  });

  test("end-to-end (`covering-fire-reaction-completion` Phase 2, FULL CLEAR): a REAL cast plants the Mark on the marked mover and the Watcher on the caster; the marked mover's own real attack landing damage on the caster fires the self-clear for real, clearing BOTH statuses (single-caster happy path — the deeper two-caster source-scoping control lives in the colocated `coveringFireSelfClear.test.ts`, not duplicated here)", () => {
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
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID], x: 0, y: 0 });
    const B = pilot("B", { x: 5, y: 0, weapons: [WEAPON] });
    const state = arena(A, B);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [MARK_ID]: mark, [WATCHER_ID]: watcher };

    // Real cast: A activates Covering Fire on B — B carries the Mark, A carries the Watcher.
    // No pilotEffectIds/fixture injection of the trigger content anywhere in this chain.
    const castIntent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const cast = resolved(resolveActivate({ state, intent: castIntent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));
    const marked = unwrap(applyEncounter(state, cast.command)).state;
    expect(marked.combatants.B!.statuses.map((s) => s.name).sort()).toEqual(["Covering Fire Mark", "Impaired"]);
    expect(marked.combatants.A!.statuses.map((s) => s.name)).toEqual(["Covering Fire Watcher"]);

    // B — the marked mover — genuinely attacks A. Activate B's turn first: the
    // `on_damage_taken` interception window only consults during sequenced combat
    // (`ctx.state.activation.turn.phase === "acting"`), mirroring `coveringFireSelfClear.test.ts`'s
    // own `attack()` helper shape.
    const activated = unwrap(applyEncounter(marked, { type: "activate_unit", actorId: "gm", combatantId: "B" })).state;
    const attackIntent: RequestAttack = { type: "request_attack", attacker: "B", target: { kind: "unit", id: "A" }, weapon: WEAPON.id, accuracy: 0 };
    // d20 = 15, attackBonus 2 -> total 17 >= A's evasion 8 — a clean hit.
    const atk = resolved(resolve({ state: activated, intent: attackIntent, input: diceInputSource(scriptedDiceSource([15, 4, 3, 3])), effects: { overlay } }));
    const dmg = atk.steps.find((s): s is DamageStep => s.op === "damage");
    if (!dmg) throw new Error("expected B's attack to actually deal damage to A");

    const removed = atk.steps
      .filter((s): s is StatusRemoveStep => s.op === "status_remove")
      .map((s) => ({ target: s.target, status: s.status }));
    expect(removed.sort((x, y) => x.status.localeCompare(y.status))).toEqual(
      [
        { target: "B", status: "Covering Fire Mark" },
        { target: "A", status: "Covering Fire Watcher" },
      ].sort((x, y) => x.status.localeCompare(y.status)),
    );

    const after = unwrap(applyEncounter(activated, atk.command)).state;
    expect(after.combatants.B!.statuses.map((s) => s.name)).toEqual(["Impaired"]); // Mark cleared, Impaired stays (separate status).
    expect(after.combatants.A!.statuses).toEqual([]); // Watcher cleared — the self-clear closes clause (b) for real.
  });

  test("control: the SAME arena/intent with NO t_heavy_gunner:1 overlay entry throws (not free-floating engine behavior)", () => {
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID] });
    const B = pilot("B", {});
    const state = arena(A, B);
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(ResolveError);
    expect(gatherActions({ ownerId: A.id, entityId: ENTITY_ID, overlay: SEED_OVERLAY })).toEqual([]);
  });
});
