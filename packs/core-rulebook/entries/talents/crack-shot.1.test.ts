/**
 * Entry test — `t_crack_shot:1` (Crack Shot rank 1, "Stable, Steady" / the "Steady Aim" Protocol —
 * `reference/lancer-data/lib/talents.json` `t_crack_shot.ranks[0]`).
 *
 * RAW: "As a protocol, you may steady your aim. If you do, you become Immobilized until the
 * start of your next turn but gain +1 Accuracy on all attacks you make with Rifles." lancer-data's
 * own mechanization splits this identically: `add_status: [{ id: "immobilized", duration:
 * "next_turn_start_self" }]` (the cost half, self-sourced turn-start expiry — exactly this
 * engine's `source_next_turn_start`) alongside a separate `add_special`/`synergies` weapon-type
 * bonus (the reward half). The entry mechanizes the cost half — `{kind:'action',
 * activation:'protocol', effect:[{op:'add_status', status:'Immobilized', until:
 * 'source_next_turn_start', target:'self'}, {op:'add_status', status:'Steady Aim', until:
 * 'source_next_turn_start', target:'self'}]}` — plus the Rifle-accuracy reward half: a second
 * `modifier` clause with `match: { family: "attack", weaponType: "Rifle" }` and
 * `condition: has_status(self, "Steady Aim")` (`trigger-event-families` native `on`/`match`
 * shape — the event fact `weaponType` lives in `match`, the state fact `has_status` stays in
 * `condition`) granting `attackerAccuracy: 1`.
 *
 * **RAW-correctness fix (foreman-mandated, `decisions/0083`, 2026-07-12):** the RAW text is "IF
 * YOU DO [become Immobilized], gain +1 Accuracy" — the reward is CONTINGENT on the protocol
 * having actually been activated, not an unconditional Rifle bonus. The prior shipped shape gated
 * the modifier ONLY on `{op:"weapon_type", value:"Rifle"}`, which granted +1 Accuracy on every
 * Rifle attack a Crack-Shot pilot ever made, with no protocol activation or Immobilize cost ever
 * paid — an over-grant this session closes. The fix adds a dedicated marker status, "Steady Aim"
 * (`entries/statuses/steady-aim.ts`, a pure marker — `effects:
 * []`, no mechanical contribution of its own), applied by the protocol alongside Immobilized with
 * the SAME expiry, and gates the modifier's condition on carrying it. Deliberately NOT gated on
 * Immobilized itself (an external Immobilize source must never grant this bonus) — only the
 * talent's own marker does. Rifle is inherently a ranged weapon class (never melee), so no
 * separate `ranged: true` match conjunct is needed. This entry test proves: the RAW self-Immobilize cost;
 * that NO bonus lands pre-activation (the over-grant regression proof); that the bonus lands
 * post-activation while "Steady Aim" is carried; that a non-Rifle attack gets nothing even with
 * "Steady Aim" carried; and that the marker expires at the start of the pilot's next turn
 * (`source_next_turn_start`, mirroring Immobilized's own expiry proof), taking the bonus with it.
 *
 * **The gather/resolve mechanism (verified before writing this entry test, per the harness's CRITICAL
 * GATE — pilot-effect ACTIONS, not just modifiers, are live):** `spawn.ts`'s `freezePilotEffectIds`
 * snapshots a pilot's cumulative talent-rank ids (`${talentId}:${rank}`, e.g. `"t_crack_shot:1"`)
 * onto `CombatantBase.pilotEffectIds` at spawn. Unlike a gear-granted action — whose frozen
 * granted affordance key is the COMPOSITE `<itemId>:<actionIndex>` scheme (`freezeActionIds`),
 * which `pilot-gear/frag-grenades.test.ts` proves has NO bare-id fallback — a talent-rank id is
 * already the bare overlay key: `freezePilotEffectIds` emits `"t_crack_shot:1"` and the shipped
 * entry's own `id` is `"t_crack_shot:1"`, byte-identical. So there is no composite→bare fallback
 * to exercise here; the "mirror how the engine resolves a pilot-effect action" proof is instead
 * that `gatherActions`/`resolveActivate` (`loader.ts`, `resolve.ts` line ~2159:
 * `gatherActions({ ownerId: actor.id, entityId: intent.action, overlay })`) succeed when addressed
 * by the EXACT string read off a real combatant's `base.pilotEffectIds[0]` — not a hardcoded
 * literal — proving the address a real spawned pilot carries is the address the engine looks up.
 *
 * **The former reachability gap — CLOSED (`ll0-dsl-primitives-2` Phase 0):** `actionRegistry.ts`'s
 * `enumerateActions` (the per-combatant list the COMBAT.app action bar reads) used to union only
 * `base.coreActionIds` and the granted affordance keys, never `base.pilotEffectIds` — so this talent-rank
 * Protocol resolved correctly when addressed directly (`resolveActivate`/`gatherActions`) but never
 * surfaced as a bar affordance (the same "resolvable-but-not-enumerated" shape `pg_frag_grenades`'s
 * entry test pins for its composite-id gap, just at the enumeration layer instead of the addressing
 * layer). `enumerateActions` now carries a THIRD, parallel source over `base.pilotEffectIds` —
 * bare overlay keys (`${talentId}:${rank}`), deliberately NOT run through `parseGrantedId`/the
 * destroyed-system filter (those parse a `<itemId>:<actionIndex>` composite into a compendium
 * item's `actions[]`, the wrong shape for a bare `:rank` id) — labelled off the `talent` compendium
 * category (`"Crack Shot — Stable, Steady"`), never the raw id. **The positive `enumerateActions`
 * proof lives in `packages/rules/src/encounter/actionRegistry.test.ts`** ("enumerateActions —
 * pilot effects"), NOT here: this pack deliberately stays off `@lancer-vtt/compendium` (mirroring
 * `pg_frag_grenades`'s entry test — see its header doc — this pack's declared deps are exactly what
 * the external `pack-core-rulebook` repo would carry, and the label derivation reads the `talent`
 * compendium category, which needs a real `Compendium`). That test uses this entry's exact
 * mechanized shape (byte-identical local literal) plus the REAL compendium's `t_crack_shot` talent
 * data to prove the affordance is reachable, the label is compendium-derived (never the raw id),
 * and the destroyed-system/composite filters do NOT misfire on this bare talent key even under an
 * adversarial id collision. Likewise out of scope and not asserted either way: `checkGrantedActionLegality`
 * (`economy.ts`) gates Protocol START-OF-TURN TIMING (`isTurnVirgin`) and any frozen frequency cap,
 * but — like every other granted `request_activate` — never checks that the activating combatant
 * actually OWNS the named action id (no `pilotEffectIds`/`actionIds` membership check at the
 * resolve/room layer); this is a standing, engine-wide permissive posture (the "GM adjudicates"
 * model), not something introduced by this entry, so the entry test's absent-entity control below
 * exercises the gate that IS real (overlay presence), not a gate that doesn't exist.
 *
 *   1. **Load the SHIPPED entry.** Reads this entry from the built sidecar (`loadEntry`, which
 *      schema-gates it through `parseOverlayEntry`) — the entry test runs the artifact the pack ships,
 *      not a TS copy.
 *   2. **Reachability + effect.** A fixture pilot-mech `A` carrying `base.pilotEffectIds:
 *      ["t_crack_shot:1"]` activates `request_activate` naming the id read directly off that
 *      array. `resolveActivate` resolves it (no `target` — RAW is self-only) and the recorded
 *      `status_add` step lands Immobilized on `A` itself, sourced by `A`, with expiry
 *      `source_next_turn_start` — matching lancer-data's own `duration: "next_turn_start_self"`.
 *   3. **Expiry (the duration bus, mirroring `resolve.p3.test.ts`'s Type-3 Projected Shield
 *      worked example — the same `source_next_turn_start` variant, here with source===carrier
 *      since Crack Shot is self-targeted rather than cross-combatant).** Applying the resolved
 *      command yields a state where `A` carries the status; `statusCleanupSteps` is driven directly
 *      (the pure duration-bus reader, not a full turn-engine drive) against three lifecycle
 *      events: a `turn_start` for a DIFFERENT combatant (0 removed — wrong source), a `turn_end`
 *      for `A` (0 removed — wrong lifecycle moment, this expiry only keys off `turn_start`), and
 *      a `turn_start` for `A` itself (1 removed — Immobilized comes off exactly at the start of
 *      A's own next turn, RAW-faithful).
 *   4. **Control: entity absent from the overlay.** The identical arena/intent, with an overlay
 *      that omits `t_crack_shot:1` (`SEED_OVERLAY` alone), throws `ResolveError` — the effect is
 *      not free-floating engine behavior, mirroring `pg_frag_grenades`'s control. (A
 *      "no-`pilotEffectIds`-on-the-actor" control is deliberately NOT authored: as documented
 *      above, `resolveActivate`/`gatherActions` never read `base.pilotEffectIds` — they resolve
 *      purely off the overlay keyed by `intent.action` — so a control varying only
 *      `pilotEffectIds` would silently still resolve and assert nothing true about ownership; the
 *      overlay-presence control below is the gate that is actually real.)
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type StatusAddStep,
  type StatusRemoveStep,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import {
  diceInputSource,
  statusCleanupSteps,
  gatherActions,
  intentCost,
  parseOverlayEntry,
  resolve,
  resolveActivate,
  ResolveError,
  scriptedDiceSource,
  SEED_OVERLAY,
  type EffectsConfig,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_crack_shot:1";

function pilot(id: string, opts: { pilotEffectIds?: string[] }): Combatant {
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
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A pilot fixture that also carries loadout weapons (the Rifle-accuracy half needs a weapon to fire). */
function attacker(id: string, opts: { weapons: WeaponProfile[]; pilotEffectIds?: string[]; statuses?: Combatant["statuses"] }): Combatant {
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
      weapons: opts.weapons,
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: opts.statuses ?? [],
  };
}

/** A Rifle-classed weapon (the `weaponType` match gate's positive case). */
const RIFLE_WEAPON: WeaponProfile = {
  id: "mw_plain_rifle",
  name: "Plain Rifle",
  type: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** The same shape, a different weapon class — the `weaponType` match gate's control (no bonus). */
const CQB_WEAPON: WeaponProfile = {
  id: "mw_plain_cqb",
  name: "Plain CQB Weapon",
  type: "CQB",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }],
};

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolveActivate>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function resolvedAttack(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHitOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

/**
 * Fire A's weapon at B, with A carrying the Crack Shot rank-1 pilot effect. `statuses` lets a
 * test pre-set A's carried statuses (e.g. "Steady Aim", proving the modifier's post-activation
 * gate) — omitted, A carries none (the pre-activation regression-proof default).
 */
function fireAt(weapon: WeaponProfile, overlay: Record<string, OverlayEntry>, statuses?: Combatant["statuses"]): Resolved {
  const state = arena(attacker("A", { weapons: [weapon], pilotEffectIds: [ENTITY_ID], statuses }), attacker("B", { weapons: [] }));
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weapon.id, accuracy: 0 };
  const r = resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource([10, 3, 4])),
    actorId: "authority",
    effects: { overlay },
  });
  return resolvedAttack(r);
}

describe("t_crack_shot:1 — Crack Shot rank 1 'Steady Aim', the RAW self-Immobilize cost half of a Protocol", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the self-Immobilize + Steady-Aim-marker protocol action PLUS the compound-gated +1 Accuracy modifier", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "protocol",
          effect: [
            { op: "add_status", status: "Immobilized", until: { kind: "turn", edge: "start", who: "source" }, target: "self" },
            { op: "add_status", status: "Steady Aim", until: { kind: "turn", edge: "start", who: "source" }, target: "self" },
          ],
        },
        {
          kind: "modifier",
          match: { family: "attack", weaponType: "Rifle" },
          condition: { op: "has_status", who: "self", status: "Steady Aim" },
          mod: { attackerAccuracy: 1 },
        },
      ],
    });
    // Phase B's pack re-author (and this session's RAW-correctness fix) cleared the Rifle-accuracy
    // demand — nothing left blocked.
  });

  test("reachable off a real combatant's own pilotEffectIds address, and lands self-sourced Immobilized with the RAW-matching expiry", () => {
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID] });
    const state = arena(A);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

    // The address actually frozen on the combatant — not a hardcoded literal — is what a real
    // spawned pilot's action bar / CLI verb would name. Prove it resolves both ways: gatherActions
    // directly (the exact lookup resolveActivate performs), and the full resolveActivate path.
    const actionId = A.base.pilotEffectIds![0]!;
    expect(actionId).toBe(shipped.id);
    expect(gatherActions({ ownerId: A.id, entityId: actionId, overlay })).toHaveLength(1);

    const intent: RequestActivate = { type: "request_activate", actor: "A", action: actionId };
    const effects: EffectsConfig = { overlay };
    const r = resolved(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects }));

    const addedSteps = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    const immobilized = addedSteps.find((s) => s.status === "Immobilized");
    const steadyAim = addedSteps.find((s) => s.status === "Steady Aim");
    if (!immobilized) throw new Error("expected an Immobilized status_add step");
    if (!steadyAim) throw new Error("expected a Steady Aim status_add step (the RAW-correctness fix's marker)");
    for (const added of [immobilized, steadyAim]) {
      expect(added.target).toBe("A");
      expect(added.expiry).toEqual({ kind: "turn", edge: "start", who: "source" });
      expect(added.source).toBe("A"); // self-sourced: the activating actor IS the carrier here.
    }

    // The economy prices it as a Protocol: no action points, not a reaction.
    expect(intentCost(intent, overlay, state)).toMatchObject({ points: 0, reaction: false, label: "protocol" });
  });

  test("expires at the START of A's own next turn (source_next_turn_start, self-sourced) — BOTH Immobilized and the Steady Aim marker, the duration bus driven directly", () => {
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID] });
    const B = pilot("B", {});
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const before = arena(A, B);

    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID };
    const r = resolved(resolveActivate({ state: before, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));
    const after = unwrap(applyEncounter(before, r.command)).state;
    expect(after.combatants.A!.statuses.some((s) => s.name === "Immobilized")).toBe(true);
    expect(after.combatants.A!.statuses.some((s) => s.name === "Steady Aim")).toBe(true);

    // Wrong source (B's turn starting doesn't touch A's self-sourced statuses).
    expect(statusCleanupSteps(after, { kind: "turn_start", combatant: "B", turnOrdinal: 1 })).toHaveLength(0);
    // Wrong lifecycle moment (this expiry only keys off turn_start, never turn_end).
    expect(statusCleanupSteps(after, { kind: "turn_end", combatant: "A", turnOrdinal: 1 })).toHaveLength(0);
    // The real moment: the start of A's own GENUINELY NEXT turn (`turnOrdinal: 1` — the
    // instance was stamped `appliedTurn: 0`, since `before` never activated anyone; a real
    // next turn_start carries a fresh, different ordinal, `expiry-matcher-collapse`
    // `decisions/0132`) — BOTH statuses come off together (same expiry).
    const removed = statusCleanupSteps(after, { kind: "turn_start", combatant: "A", turnOrdinal: 1 });
    expect(removed).toHaveLength(2);
    const removedStatuses = (removed as StatusRemoveStep[]).map((s) => s.status).sort();
    expect(removedStatuses).toEqual(["Immobilized", "Steady Aim"]);
    for (const step of removed as StatusRemoveStep[]) expect(step.target).toBe("A");
  });

  test("control: the SAME arena/intent with NO t_crack_shot:1 overlay entry throws (not free-floating engine behavior)", () => {
    const A = pilot("A", { pilotEffectIds: [ENTITY_ID] });
    const state = arena(A);
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(ResolveError);
    expect(gatherActions({ ownerId: A.id, entityId: ENTITY_ID, overlay: SEED_OVERLAY })).toEqual([]);
  });

  // ── the Rifle-gated +1 Accuracy reward half, contingent on Steady Aim (RAW-correctness fix) ──

  test("REGRESSION PROOF: a Rifle attack with NO Steady Aim carried (protocol never activated) gets NO bonus — closes the RAW over-grant", () => {
    // A carries the talent (pilotEffectIds) and fires a Rifle, but never activated the protocol —
    // no "Steady Aim" status. Before this session's fix, this exact shape wrongly granted +1
    // Accuracy off the weaponType match alone; the fix requires the marker too.
    const r = fireAt(RIFLE_WEAPON, { ...SEED_OVERLAY, [ENTITY_ID]: shipped });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("RIFLE attack WITH Steady Aim carried (post-protocol-activation): the +1 Accuracy lands in the resolved to_hit", () => {
    const steadyAim: Combatant["statuses"] = [{ name: "Steady Aim", expiry: { kind: "turn", edge: "start", who: "source" }, source: "A" }];
    const r = fireAt(RIFLE_WEAPON, { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, steadyAim);
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(toHit.accuracy).toBeGreaterThan(0); // an accuracy die was actually rolled and added
  });

  test("control: a non-Rifle (CQB) attack gets NO bonus even WITH Steady Aim carried — the weaponType match still holds", () => {
    const steadyAim: Combatant["statuses"] = [{ name: "Steady Aim", expiry: { kind: "turn", edge: "start", who: "source" }, source: "A" }];
    const r = fireAt(CQB_WEAPON, { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, steadyAim);
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("the Steady Aim marker expires at the start of A's next turn, and the bonus is gone with it (source_next_turn_start, mirroring Immobilized's own expiry)", () => {
    const steadyAim: Combatant["statuses"] = [{ name: "Steady Aim", expiry: { kind: "turn", edge: "start", who: "source" }, source: "A" }];
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

    // Before expiry: the bonus lands.
    const before = fireAt(RIFLE_WEAPON, overlay, steadyAim);
    expect(toHitOf(before).statusAccuracy?.attacker).toBe(1);

    // Drive the duration bus directly (mirrors the reachability test above) — A's own turn_start
    // removes the marker.
    const state = arena(attacker("A", { weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID], statuses: steadyAim }), attacker("B", { weapons: [] }));
    const removed = statusCleanupSteps(state, { kind: "turn_start", combatant: "A", turnOrdinal: 0 });
    expect(removed).toHaveLength(1);
    expect((removed[0] as StatusRemoveStep).status).toBe("Steady Aim");

    // After expiry: no marker carried, no bonus (the same regression-proof shape as above).
    const after = fireAt(RIFLE_WEAPON, overlay); // no statuses arg = none carried
    expect(toHitOf(after).statusAccuracy?.attacker).toBe(0);
  });

  test("control: without the entity in the overlay, a Rifle attack gets nothing (honest degrade)", () => {
    const r = fireAt(RIFLE_WEAPON, { ...SEED_OVERLAY });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
  });
});
