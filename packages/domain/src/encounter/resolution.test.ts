/**
 * Resolution-tier reducer + retained-log tests. These exercise the **rules-free** half —
 * `apply_resolved` folding a
 * recorded step list through the reducer, `applyResolved`/`applyResolvedStep`
 * directly, the step-layer inverse round-trip, and the `EncounterHistory` retained
 * forward log (append-only, replayable, alongside the bounded undo stack). The
 * *rules* half (rolling, hit/miss/crit) is tested in `@lancer-vtt/rules`'
 * `resolve.test.ts`; here every step list is hand-built so no dice are involved.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { applyResolved, applyResolvedStep } from "./applyResolved";
import { invertStep, invertSteps } from "./steps";
import { EncounterHistory } from "./history";
import { emptyEncounter } from "./migrate";
import { hasStatus, hexCell, isItemDestroyed, type AreaEffect, type Combatant, type EncounterState } from "./types";
import type { ResolvedStep } from "./steps";
import type { ApplyResolvedCommand, EncounterCommand } from "./commands";
import { isAble } from "./activation";

const ACTOR = "gm";

function mech(id: string, hp = 10): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      allegiance: "pc",
    },
    current: { hp, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  }
  return s;
}

/** An `AreaEffect` fixture — a Blast-2-shaped smoke cloud. */
function area(id: string, overrides: Partial<AreaEffect> = {}): AreaEffect {
  return { id, origin: hexCell(0, 0), shape: "disk", size: 2, grants: "soft_cover", source: "A", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 0, ...overrides };
}

/** A hand-built attack step list: hit + 4 flat damage onto `target`. */
function attackSteps(target: string, delta = -4): ResolvedStep[] {
  return [
    {
      op: "to_hit",
      attacker: "A",
      target,
      d20: 10,
      accuracy: 0,
      bonus: 2,
      total: 12,
      vs: "evasion",
      defense: 8,
      result: "hit",
    },
    {
      op: "damage",
      dtype: "kinetic",
      dice: [4],
      bonus: 0,
      preMitigation: 4,
      ap: false,
      armor: 0,
      resisted: false,
      final: 4,
      crit: false,
    },
    { op: "hp_delta", target, delta },
  ];
}

function cmd(steps: ResolvedStep[]): ApplyResolvedCommand {
  return { type: "apply_resolved", actorId: ACTOR, steps, kind: "attack" };
}

// ── applyResolvedStep / applyResolved (rules-free fold) ────────────────────────────

describe("applyResolved (rules-free playback)", () => {
  test("hp_delta folds onto HP, clamped to [0, maxHp]", () => {
    const s = arena(mech("B"));
    const after = applyResolvedStep(s, { op: "hp_delta", target: "B", delta: -3 });
    expect(after.combatants.B!.current.hp).toBe(7);
  });

  test("record-only steps (to_hit, damage) mutate nothing", () => {
    const s = arena(mech("B"));
    const t = applyResolvedStep(s, {
      op: "to_hit",
      attacker: "A",
      target: "B",
      d20: 10,
      accuracy: 0,
      bonus: 2,
      total: 12,
      vs: "evasion",
      defense: 8,
      result: "hit",
    });
    expect(t).toBe(s); // unchanged reference
    const d = applyResolvedStep(s, {
      op: "damage",
      dtype: "kinetic",
      dice: [4],
      bonus: 0,
      preMitigation: 4,
      ap: false,
      armor: 0,
      resisted: false,
      final: 4,
      crit: false,
    });
    expect(d).toBe(s);
  });

  test("hp_delta on an unknown target is a silent no-op (replay is total)", () => {
    const s = arena(mech("B"));
    const after = applyResolvedStep(s, { op: "hp_delta", target: "ghost", delta: -3 });
    expect(after).toBe(s);
  });

  test("heat_delta folds onto heat, clamped to [0, maxHeat]", () => {
    const s = arena(mech("B"));
    const after = applyResolvedStep(s, { op: "heat_delta", target: "B", delta: 2 });
    expect(after.combatants.B!.current.heat).toBe(2);
    // Clamp at cap (maxHeat 6).
    const capped = applyResolvedStep(s, { op: "heat_delta", target: "B", delta: 99 });
    expect(capped.combatants.B!.current.heat).toBe(6);
  });

  test("heat_delta on a combatant with no heat track is a no-op", () => {
    const { maxHeat: _dropped, ...baseWithoutHeat } = mech("N").base;
    const npc: Combatant = { ...mech("N"), kind: "npc", base: { ...baseWithoutHeat, allegiance: "npc" } };
    const s = arena(npc);
    const after = applyResolvedStep(s, { op: "heat_delta", target: "N", delta: 3 });
    expect(after).toBe(s);
  });

  test("burn_set sets the absolute marked-burn value", () => {
    const s = arena(mech("B"));
    const after = applyResolvedStep(s, { op: "burn_set", target: "B", burn: 4, prev: 0 });
    expect(after.combatants.B!.current.burn).toBe(4);
    const cleared = applyResolvedStep(after, { op: "burn_set", target: "B", burn: 0, prev: 4 });
    expect(cleared.combatants.B!.current.burn).toBe(0);
  });

  test("concealed_set sets the absolute concealed value (drones-and-mines D6/D7)", () => {
    const s = arena(mech("B"));
    const after = applyResolvedStep(s, { op: "concealed_set", target: "B", concealed: true, prev: false });
    expect(after.combatants.B!.concealed).toBe(true);
    const cleared = applyResolvedStep(after, { op: "concealed_set", target: "B", concealed: false, prev: true });
    expect(cleared.combatants.B!.concealed).toBe(false);
  });

  test("concealed_set is idempotent (no-op when already at the target value)", () => {
    const s = arena(mech("B"));
    const after = applyResolvedStep(s, { op: "concealed_set", target: "B", concealed: false, prev: false });
    expect(after).toBe(s);
  });

  test("disclosure_set sets the absolute disclosure value (combatant-information-disclosure Phase 3, tracker D7 — a successful Scan's reveal)", () => {
    const s = arena(mech("B"));
    expect(s.combatants.B!.disclosure).toBeUndefined(); // never scanned
    const after = applyResolvedStep(s, { op: "disclosure_set", target: "B", disclosure: "full", prev: undefined });
    expect(after.combatants.B!.disclosure).toBe("full");
    // Undo restores the genuine "never set" (undefined), not just cycles between two named levels.
    const cleared = applyResolvedStep(after, { op: "disclosure_set", target: "B", disclosure: undefined, prev: "full" });
    expect(cleared.combatants.B!.disclosure).toBeUndefined();
  });

  test("features_revealed sets the absolute revealed set, and its inverse restores the absent field byte-identically (decisions/0207)", () => {
    const s = arena(mech("B"));
    const step = { op: "features_revealed", target: "B", ids: ["npcf_heavy_assault_rifle_assault"], prev: undefined } as const;
    const after = applyResolvedStep(s, { ...step, ids: [...step.ids] });
    expect(after.combatants.B!.revealedFeatureIds).toEqual(["npcf_heavy_assault_rifle_assault"]);
    const undone = applyResolvedStep(after, invertStep({ ...step, ids: [...step.ids] })!);
    expect(undone.combatants.B).toEqual(s.combatants.B!);
    expect("revealedFeatureIds" in undone.combatants.B!).toBe(false);
  });

  test("features_revealed is idempotent, and an empty set is stored absent", () => {
    const s = arena(mech("B"));
    expect(applyResolvedStep(s, { op: "features_revealed", target: "B", ids: [], prev: undefined })).toBe(s);
    const once = applyResolvedStep(s, { op: "features_revealed", target: "B", ids: ["a"], prev: undefined });
    expect(applyResolvedStep(once, { op: "features_revealed", target: "B", ids: ["a"], prev: undefined })).toBe(once);
    expect(applyResolvedStep(s, { op: "features_revealed", target: "gone", ids: ["a"], prev: undefined })).toBe(s);
  });

  test("disclosure_set is idempotent (no-op when already at the target level)", () => {
    const s = arena(mech("B"));
    const after = applyResolvedStep(s, { op: "disclosure_set", target: "B", disclosure: undefined, prev: undefined });
    expect(after).toBe(s);
  });

  test("mine_armed_set flips a mine's mineProfile.armed (drones-and-mines D5)", () => {
    const m: Combatant = {
      ...mech("M"),
      kind: "deployable",
      base: { ...mech("M").base, allegiance: "npc" },
      mineProfile: { armed: false, burstRadius: 1, damage: 5, damageType: "kinetic" },
    };
    const s = arena(m);
    const after = applyResolvedStep(s, { op: "mine_armed_set", target: "M", armed: true, prev: false });
    expect(after.combatants.M!.mineProfile!.armed).toBe(true);
  });

  test("mine_armed_set on a non-mine (no mineProfile) target is a silent no-op", () => {
    const s = arena(mech("B"));
    expect(applyResolvedStep(s, { op: "mine_armed_set", target: "B", armed: true, prev: false })).toBe(s);
  });

  // `deploy_object_from_content`'s grounded step — the one that CREATES a brand-new combatant
  // rather than mutating an existing one.
  test("spawn_object splices a freshly-minted combatant into state.combatants", () => {
    const s = arena(mech("A"));
    const cover: Combatant = { ...mech("A:jericho:0"), kind: "object" };
    const after = applyResolvedStep(s, { op: "spawn_object", combatant: cover });
    expect(after.combatants["A:jericho:0"]).toEqual(cover);
    // The original combatant is untouched.
    expect(after.combatants.A).toEqual(s.combatants.A);
  });

  test("spawn_object is idempotent — an already-present id is left untouched, never clobbered", () => {
    const cover: Combatant = { ...mech("A:jericho:0"), kind: "object" };
    const s = arena(mech("A"), cover);
    const different: Combatant = { ...cover, name: "a different name" };
    const after = applyResolvedStep(s, { op: "spawn_object", combatant: different });
    expect(after).toBe(s); // no-op, byte-identical
    expect(after.combatants["A:jericho:0"]!.name).toBe(cover.name);
  });

  test("despawn_object removes the named combatant (spawn_object's inverse)", () => {
    const cover: Combatant = { ...mech("A:jericho:0"), kind: "object" };
    const s = arena(mech("A"), cover);
    const after = applyResolvedStep(s, { op: "despawn_object", combatant: cover });
    expect(after.combatants["A:jericho:0"]).toBeUndefined();
    expect(after.combatants.A).toEqual(s.combatants.A);
  });

  test("despawn_object on an already-absent id is a silent no-op", () => {
    const s = arena(mech("A"));
    const cover: Combatant = { ...mech("A:jericho:0"), kind: "object" };
    expect(applyResolvedStep(s, { op: "despawn_object", combatant: cover })).toBe(s);
  });

  // `area_add`/`area_remove` are the exact structural mirror of
  // `spawn_object`/`despawn_object` above, one tier down (a
  // standing area record on `state.areaEffects` rather than a combatant).
  test("area_add splices a freshly-created area effect into state.areaEffects", () => {
    const s = arena(mech("A"));
    const cloud = area("cloud-1");
    const after = applyResolvedStep(s, { op: "area_add", area: cloud });
    expect(after.areaEffects).toEqual({ "cloud-1": cloud });
    // The rest of state is untouched.
    expect(after.combatants.A).toEqual(s.combatants.A);
  });

  test("area_add onto a state predating areaEffects (undefined) still splices in cleanly", () => {
    const s: EncounterState = { ...arena(mech("A")), areaEffects: undefined };
    const cloud = area("cloud-1");
    const after = applyResolvedStep(s, { op: "area_add", area: cloud });
    expect(after.areaEffects).toEqual({ "cloud-1": cloud });
  });

  test("area_add is idempotent — an already-present id is left untouched, never clobbered", () => {
    const cloud = area("cloud-1");
    let s = arena(mech("A"));
    s = applyResolvedStep(s, { op: "area_add", area: cloud });
    const different = { ...cloud, size: 99 };
    const after = applyResolvedStep(s, { op: "area_add", area: different });
    expect(after).toBe(s); // no-op, byte-identical
    expect(after.areaEffects!["cloud-1"]!.size).toBe(cloud.size);
  });

  test("area_remove removes the named area (area_add's inverse)", () => {
    const cloud = area("cloud-1");
    let s = arena(mech("A"));
    s = applyResolvedStep(s, { op: "area_add", area: cloud });
    const after = applyResolvedStep(s, { op: "area_remove", area: cloud });
    expect(after.areaEffects!["cloud-1"]).toBeUndefined();
    expect(after.combatants.A).toEqual(s.combatants.A);
  });

  test("area_remove on an already-absent id is a silent no-op", () => {
    const s = arena(mech("A"));
    expect(applyResolvedStep(s, { op: "area_remove", area: area("cloud-1") })).toBe(s);
  });

  test("area_remove on a state predating areaEffects (undefined) is a silent no-op, not a crash", () => {
    const s: EncounterState = { ...arena(mech("A")), areaEffects: undefined };
    expect(applyResolvedStep(s, { op: "area_remove", area: area("cloud-1") })).toBe(s);
  });

  test("status_add appends a status (idempotent if already present)", () => {
    const s = arena(mech("B"));
    const after = applyResolvedStep(s, { op: "status_add", target: "B", status: "Lock On" });
    expect(after.combatants.B!.statuses).toEqual([{ name: "Lock On", expiry: { kind: "until_removed" } }]);
    // Idempotent: adding it again changes nothing (replay never re-validates).
    const again = applyResolvedStep(after, { op: "status_add", target: "B", status: "Lock On" });
    expect(again).toBe(after);
  });

  test("status_add stamps the instance's partner (grapple-action Phase 1)", () => {
    const s = arena(mech("A"), mech("B"));
    const after = applyResolvedStep(s, {
      op: "status_add",
      target: "B",
      status: "Grappled",
      partner: "A",
    });
    expect(after.combatants.B!.statuses).toEqual([
      { name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" },
    ]);
  });

  test("status_remove drops a status (idempotent if absent)", () => {
    const b = mech("B");
    b.statuses = [{ name: "Lock On", expiry: { kind: "until_removed" } }];
    const s = arena(b);
    const after = applyResolvedStep(s, { op: "status_remove", target: "B", status: "Lock On" });
    expect(after.combatants.B!.statuses).toEqual([]);
    // Idempotent: removing an absent status is a no-op.
    const again = applyResolvedStep(after, { op: "status_remove", target: "B", status: "Lock On" });
    expect(again).toBe(after);
  });

  test("status steps on a gone target are silent no-ops (replay is total)", () => {
    const s = arena(mech("B"));
    expect(applyResolvedStep(s, { op: "status_add", target: "ghost", status: "X" })).toBe(s);
    expect(applyResolvedStep(s, { op: "status_remove", target: "ghost", status: "X" })).toBe(s);
  });

  // `pause_status_expiry` (ms_stay_of_execution's time-freeze clause): `status_suspend_set`
  // flips a named live instance's `suspended` flag.
  test("status_suspend_set flips a named instance's suspended flag", () => {
    const b = mech("B");
    b.statuses = [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" } }];
    const s = arena(b);
    const after = applyResolvedStep(s, { op: "status_suspend_set", target: "B", status: "Impaired", suspended: true, prev: false });
    expect(after.combatants.B!.statuses[0]!.suspended).toBe(true);
  });

  test("status_suspend_set resuming (suspended: false) drops the flag back to true absence", () => {
    const b = mech("B");
    b.statuses = [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, suspended: true }];
    const s = arena(b);
    const after = applyResolvedStep(s, { op: "status_suspend_set", target: "B", status: "Impaired", suspended: false, prev: true });
    expect(after.combatants.B!.statuses[0]!.suspended).toBeUndefined();
  });

  test("status_suspend_set is idempotent (already at the requested state, or no live instance of that name)", () => {
    const b = mech("B");
    b.statuses = [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, suspended: true }];
    const s = arena(b);
    expect(applyResolvedStep(s, { op: "status_suspend_set", target: "B", status: "Impaired", suspended: true, prev: false })).toBe(s);
    expect(applyResolvedStep(s, { op: "status_suspend_set", target: "B", status: "Ghost", suspended: true, prev: false })).toBe(s);
  });

  test("status_suspend_set on a gone target is a silent no-op (replay is total)", () => {
    const s = arena(mech("B"));
    expect(applyResolvedStep(s, { op: "status_suspend_set", target: "ghost", status: "X", suspended: true, prev: false })).toBe(s);
  });

  test("hp_delta clamps at 0 (overkill below 0 is capped)", () => {
    const s = arena(mech("B", 2));
    const after = applyResolved(s, [{ op: "hp_delta", target: "B", delta: -5 }]);
    expect(after.combatants.B!.current.hp).toBe(0);
  });

  test("a full attack step list drops exactly the recorded damage", () => {
    const s = arena(mech("A"), mech("B"));
    const after = applyResolved(s, attackSteps("B"));
    expect(after.combatants.B!.current.hp).toBe(6);
  });
});

// ── invertStep / invertSteps (inverse-at-the-step-layer) ──────────────────────────

describe("step inverses", () => {
  test("hp_delta self-inverts (negated)", () => {
    expect(invertStep({ op: "hp_delta", target: "B", delta: -4 })).toEqual({
      op: "hp_delta",
      target: "B",
      delta: 4,
    });
  });

  test("record-only steps invert to nothing", () => {
    expect(
      invertStep({
        op: "damage",
        dtype: "kinetic",
        dice: [4],
        bonus: 0,
        preMitigation: 4,
        ap: false,
        armor: 0,
        resisted: false,
        final: 4,
        crit: false,
      }),
    ).toBeNull();
  });

  test("heat_delta self-inverts (negated)", () => {
    expect(invertStep({ op: "heat_delta", target: "A", delta: 2 })).toEqual({
      op: "heat_delta",
      target: "A",
      delta: -2,
    });
  });

  test("burn_set inverts by restoring the captured prev (and swapping prev)", () => {
    expect(invertStep({ op: "burn_set", target: "B", burn: 5, prev: 3 })).toEqual({
      op: "burn_set",
      target: "B",
      burn: 3,
      prev: 5,
    });
  });

  test("concealed_set inverts by restoring the captured prev (and swapping prev)", () => {
    expect(invertStep({ op: "concealed_set", target: "B", concealed: true, prev: false })).toEqual({
      op: "concealed_set",
      target: "B",
      concealed: false,
      prev: true,
    });
  });

  test("disclosure_set inverts by restoring the captured prev (and swapping prev) — including the undefined 'never set' case", () => {
    expect(invertStep({ op: "disclosure_set", target: "B", disclosure: "full", prev: undefined })).toEqual({
      op: "disclosure_set",
      target: "B",
      disclosure: undefined,
      prev: "full",
    });
    // A redo (invert-of-invert) rebuilds the exact original step.
    expect(invertStep({ op: "disclosure_set", target: "B", disclosure: undefined, prev: "full" })).toEqual({
      op: "disclosure_set",
      target: "B",
      disclosure: "full",
      prev: undefined,
    });
  });

  test("features_revealed inverts by swapping ids and prev", () => {
    expect(invertStep({ op: "features_revealed", target: "B", ids: ["a", "b"], prev: ["a"] })).toEqual({
      op: "features_revealed",
      target: "B",
      ids: ["a"],
      prev: ["a", "b"],
    });
  });

  test("mine_armed_set inverts by restoring the captured prev (and swapping prev)", () => {
    expect(invertStep({ op: "mine_armed_set", target: "M", armed: true, prev: false })).toEqual({
      op: "mine_armed_set",
      target: "M",
      armed: false,
      prev: true,
    });
  });

  test("spawn_object and despawn_object are each other's inverse, carrying the full combatant", () => {
    const cover: Combatant = { ...mech("A:jericho:0"), kind: "object" };
    expect(invertStep({ op: "spawn_object", combatant: cover })).toEqual({ op: "despawn_object", combatant: cover });
    expect(invertStep({ op: "despawn_object", combatant: cover })).toEqual({ op: "spawn_object", combatant: cover });
  });

  test("spawn_object round-trips through the reducer: apply then undo restores the exact prior state", () => {
    const s = arena(mech("A"));
    const cover: Combatant = { ...mech("A:jericho:0"), kind: "object" };
    const fwd = unwrap(applyEncounter(s, cmd([{ op: "spawn_object", combatant: cover }])));
    expect(fwd.state.combatants["A:jericho:0"]).toEqual(cover);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });

  test("area_add and area_remove are each other's inverse, carrying the full area record", () => {
    const cloud = area("cloud-1");
    expect(invertStep({ op: "area_add", area: cloud })).toEqual({ op: "area_remove", area: cloud });
    expect(invertStep({ op: "area_remove", area: cloud })).toEqual({ op: "area_add", area: cloud });
  });

  test("area_add round-trips through the reducer: apply then undo restores the exact prior state", () => {
    const s = arena(mech("A"));
    const cloud = area("cloud-1");
    const fwd = unwrap(applyEncounter(s, cmd([{ op: "area_add", area: cloud }])));
    expect(fwd.state.areaEffects).toEqual({ "cloud-1": cloud });
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });

  test("area_remove (dispersal) round-trips through the reducer: undo restores the cloud", () => {
    let s = arena(mech("A"));
    const cloud = area("cloud-1");
    s = unwrap(applyEncounter(s, cmd([{ op: "area_add", area: cloud }]))).state;
    const fwd = unwrap(applyEncounter(s, cmd([{ op: "area_remove", area: cloud }])));
    expect(fwd.state.areaEffects).toEqual({});
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });

  test("status_add and status_remove are each other's inverse", () => {
    expect(invertStep({ op: "status_add", target: "B", status: "Lock On" })).toEqual({
      op: "status_remove",
      target: "B",
      status: "Lock On",
    });
    expect(invertStep({ op: "status_remove", target: "B", status: "Lock On" })).toEqual({
      op: "status_add",
      target: "B",
      status: "Lock On",
    });
  });

  test("status_suspend_set inverts by restoring the captured prev (and swapping prev) — LL0 DSL Primitives V, P5", () => {
    expect(invertStep({ op: "status_suspend_set", target: "B", status: "Impaired", suspended: true, prev: false })).toEqual({
      op: "status_suspend_set",
      target: "B",
      status: "Impaired",
      suspended: false,
      prev: true,
    });
  });

  test("status_add/status_remove carry partner onto their inverse (grapple-action Phase 1)", () => {
    expect(
      invertStep({ op: "status_add", target: "B", status: "Grappled", partner: "A" }),
    ).toEqual({
      op: "status_remove",
      target: "B",
      status: "Grappled",
      partner: "A",
    });
    expect(
      invertStep({ op: "status_remove", target: "B", status: "Grappled", partner: "A" }),
    ).toEqual({
      op: "status_add",
      target: "B",
      status: "Grappled",
      partner: "A",
    });
  });

  test("invertSteps reverses order and drops record-only steps", () => {
    const inv = invertSteps(attackSteps("B"));
    // Only the hp_delta survives, negated.
    expect(inv).toEqual([{ op: "hp_delta", target: "B", delta: 4 }]);
  });
});

// ── apply_resolved through the reducer (inverse round-trip) ────────────────────────

describe("apply_resolved reducer case", () => {
  test("applies the step list and builds an inverse that round-trips", () => {
    const s = arena(mech("A"), mech("B"));
    const fwd = unwrap(applyEncounter(s, cmd(attackSteps("B"))));
    expect(fwd.state.combatants.B!.current.hp).toBe(6);

    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });

  test("inverse is an apply_resolved carrying the inverted steps", () => {
    const s = arena(mech("A"), mech("B"));
    const fwd = unwrap(applyEncounter(s, cmd(attackSteps("B"))));
    expect(fwd.inverse).toMatchObject({
      type: "apply_resolved",
      steps: [{ op: "hp_delta", target: "B", delta: 4 }],
    });
  });

  test("a multi-target resolution folds and inverts atomically", () => {
    const s = arena(mech("A"), mech("B"), mech("C"));
    const steps: ResolvedStep[] = [
      { op: "hp_delta", target: "B", delta: -4 },
      { op: "hp_delta", target: "C", delta: -2 },
    ];
    const fwd = unwrap(applyEncounter(s, cmd(steps)));
    expect(fwd.state.combatants.B!.current.hp).toBe(6);
    expect(fwd.state.combatants.C!.current.hp).toBe(8);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });

  test("a delta the fold clamps undoes only what it changed (BC-016: a rider sized off stale HP)", () => {
    // B at 3 HP: the hit's -2 leaves 1, and a stale -3 can only take that last 1.
    const s = arena(mech("A"), mech("B", 3));
    const fwd = unwrap(applyEncounter(s, cmd([{ op: "hp_delta", target: "B", delta: -2 }, { op: "hp_delta", target: "B", delta: -3 }, { op: "heat_delta", target: "A", delta: 9 }])));
    expect(fwd.state.combatants.B!.current.hp).toBe(0);
    expect(fwd.inverse).toMatchObject({ steps: [{ op: "heat_delta", target: "A", delta: -6 }, { op: "hp_delta", target: "B", delta: 1 }, { op: "hp_delta", target: "B", delta: 2 }] });
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
    // Redo re-lands the same end state.
    expect(unwrap(applyEncounter(back.state, back.inverse)).state).toEqual(fwd.state);
  });

  test("a delta that changes nothing drops out of the inverse", () => {
    const s = arena(mech("A"), mech("B", 0));
    const fwd = unwrap(applyEncounter(s, cmd([{ op: "hp_delta", target: "B", delta: -4 }])));
    expect(fwd.inverse).toMatchObject({ steps: [] });
  });
});

// ── grounded steps: resources / save / move ───────────────────────────────────────

describe("resource steps (effects-engine E1, D5)", () => {
  test("resource_set sets an absolute value, creating the resource if absent", () => {
    const s = arena(mech("B"));
    const after = applyResolvedStep(s, { op: "resource_set", target: "B", key: "limited", val: 3, prev: 0 });
    expect(after.combatants.B!.current.resources).toEqual({ limited: 3 });
  });

  test("resource_set floors a negative target at 0", () => {
    const b = mech("B");
    b.current = { ...b.current, resources: { x: 4 } };
    const s = arena(b);
    const after = applyResolvedStep(s, { op: "resource_set", target: "B", key: "x", val: -5, prev: 4 });
    expect(after.combatants.B!.current.resources!.x).toBe(0);
  });

  test("resource_set is a no-op when the value is unchanged (returns same ref)", () => {
    const s0 = arena(mech("B"));
    const s = applyResolvedStep(s0, { op: "resource_set", target: "B", key: "k", val: 2, prev: 0 });
    expect(applyResolvedStep(s, { op: "resource_set", target: "B", key: "k", val: 2, prev: 2 })).toBe(s);
  });

  test("resource_delta reads an absent resource as 0 then adds delta", () => {
    const s = arena(mech("B"));
    const after = applyResolvedStep(s, { op: "resource_delta", target: "B", key: "charge", delta: 1 });
    expect(after.combatants.B!.current.resources!.charge).toBe(1);
  });

  test("resource_delta floors at 0 (a consume past empty clamps)", () => {
    const b = mech("B");
    b.current = { ...b.current, resources: { charge: 1 } };
    const s = arena(b);
    const after = applyResolvedStep(s, { op: "resource_delta", target: "B", key: "charge", delta: -3 });
    expect(after.combatants.B!.current.resources!.charge).toBe(0);
  });

  test("resource steps on a gone target are silent no-ops (replay is total)", () => {
    const s = arena(mech("B"));
    expect(applyResolvedStep(s, { op: "resource_set", target: "ghost", key: "x", val: 1, prev: 0 })).toBe(s);
    expect(applyResolvedStep(s, { op: "resource_delta", target: "ghost", key: "x", delta: -1 })).toBe(s);
  });

  test("resource_set inverts by restoring prev (swapping val/prev)", () => {
    expect(invertStep({ op: "resource_set", target: "B", key: "k", val: 5, prev: 2 })).toEqual({
      op: "resource_set",
      target: "B",
      key: "k",
      val: 2,
      prev: 5,
    });
  });

  test("resource_delta self-inverts (negated)", () => {
    expect(invertStep({ op: "resource_delta", target: "B", key: "k", delta: -1 })).toEqual({
      op: "resource_delta",
      target: "B",
      key: "k",
      delta: 1,
    });
  });

  test("resource_set round-trips through the reducer's apply_resolved (consume then undo)", () => {
    const b = mech("B");
    b.current = { ...b.current, resources: { limited: 2 } };
    const s = arena(b);
    // A "fire a Limited weapon" resolution: set limited 2 -> 1.
    const steps: ResolvedStep[] = [{ op: "resource_set", target: "B", key: "limited", val: 1, prev: 2 }];
    const fwd = unwrap(applyEncounter(s, cmd(steps)));
    expect(fwd.state.combatants.B!.current.resources!.limited).toBe(1);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s); // byte-identical
  });

  // ── `prevAbsent` / `resource_clear` — restoring TRUE absence ──
  describe("resource_set prevAbsent + resource_clear (weapon-tag-mechanics Phase 1)", () => {
    test("resource_set writes an explicit 0 onto a currently-ABSENT key (not a no-op)", () => {
      const s = arena(mech("B")); // no `resources` at all
      const after = applyResolvedStep(s, { op: "resource_set", target: "B", key: "loaded:w1", val: 0, prev: 0, prevAbsent: true });
      expect(after.combatants.B!.current.resources).toEqual({ "loaded:w1": 0 });
    });

    test("invertStep of a prevAbsent resource_set produces a resource_clear carrying its val as restoreVal", () => {
      expect(invertStep({ op: "resource_set", target: "B", key: "loaded:w1", val: 0, prev: 0, prevAbsent: true })).toEqual({
        op: "resource_clear",
        target: "B",
        key: "loaded:w1",
        restoreVal: 0,
      });
    });

    test("resource_clear deletes the key entirely — reading it afterward is genuinely absent, not 0", () => {
      const b = mech("B");
      b.current = { ...b.current, resources: { "loaded:w1": 0 } };
      const s = arena(b);
      const after = applyResolvedStep(s, { op: "resource_clear", target: "B", key: "loaded:w1", restoreVal: 0 });
      expect(after.combatants.B!.current.resources).toBeUndefined(); // the LAST key clears `resources` itself
      expect(Object.hasOwn(after.combatants.B!.current, "resources")).toBe(false);
    });

    test("resource_clear leaves SIBLING resource keys untouched (only its own key clears)", () => {
      const b = mech("B");
      b.current = { ...b.current, resources: { "loaded:w1": 0, limited: 3 } };
      const s = arena(b);
      const after = applyResolvedStep(s, { op: "resource_clear", target: "B", key: "loaded:w1", restoreVal: 0 });
      expect(after.combatants.B!.current.resources).toEqual({ limited: 3 });
    });

    test("resource_clear on an already-absent key is idempotent (same ref)", () => {
      const s = arena(mech("B"));
      expect(applyResolvedStep(s, { op: "resource_clear", target: "B", key: "loaded:w1", restoreVal: 0 })).toBe(s);
    });

    test("invertStep of resource_clear restores the original resource_set (redo path)", () => {
      expect(invertStep({ op: "resource_clear", target: "B", key: "loaded:w1", restoreVal: 0 })).toEqual({
        op: "resource_set",
        target: "B",
        key: "loaded:w1",
        val: 0,
        prev: 0,
        prevAbsent: true,
      });
    });

    test("full round-trip through apply_resolved: fire from absence → undo → byte-identical (no residue)", () => {
      const s = arena(mech("B")); // pristine — no `resources` at all
      const steps: ResolvedStep[] = [{ op: "resource_set", target: "B", key: "loaded:w1", val: 0, prev: 0, prevAbsent: true }];
      const fwd = unwrap(applyEncounter(s, cmd(steps)));
      expect(fwd.state.combatants.B!.current.resources).toEqual({ "loaded:w1": 0 });
      const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
      expect(back.state).toEqual(s); // byte-identical — true absence, not an explicit `loaded:w1: 1` residue
    });
  });

  test("resource_delta round-trips through the reducer (delta consume then undo)", () => {
    const b = mech("B");
    b.current = { ...b.current, resources: { charge: 1 } };
    const s = arena(b);
    const steps: ResolvedStep[] = [{ op: "resource_delta", target: "B", key: "charge", delta: -1 }];
    const fwd = unwrap(applyEncounter(s, cmd(steps)));
    expect(fwd.state.combatants.B!.current.resources!.charge).toBe(0);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });
});

describe("save step (effects-engine E1, D9 — record-only)", () => {
  const saveStep: ResolvedStep = {
    op: "save",
    actor: "B",
    against: "hull",
    d20: 8,
    accuracy: 0,
    bonus: 3,
    total: 11,
    dc: 11,
    result: "fail",
  };

  test("a save step mutates nothing (record-only, like to_hit)", () => {
    const s = arena(mech("B"));
    expect(applyResolvedStep(s, saveStep)).toBe(s);
  });

  test("a save step inverts to nothing", () => {
    expect(invertStep(saveStep)).toBeNull();
  });

  test("a forced-save resolution: save (record) + status_add (grounded) round-trips", () => {
    // Concussion-Missiles shape: on-hit forces a Hull save; a fail adds Impaired.
    const s = arena(mech("A"), mech("B"));
    const steps: ResolvedStep[] = [
      saveStep,
      { op: "status_add", target: "B", status: "Impaired" },
    ];
    const fwd = unwrap(applyEncounter(s, cmd(steps)));
    expect(fwd.state.combatants.B!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "until_removed" } }]);
    // The inverse drops the record-only save and reverses the status_add.
    expect(fwd.inverse).toMatchObject({
      type: "apply_resolved",
      steps: [{ op: "status_remove", target: "B", status: "Impaired" }],
    });
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });
});

describe("move step (effects-engine E1, D9 — the move-stub)", () => {
  test("move writes the destination onto pos", () => {
    const b = mech("B");
    b.pos = hexCell(0, 0, 0);
    const s = arena(b);
    const after = applyResolvedStep(s, {
      op: "move",
      target: "B",
      from: hexCell(0, 0, 0),
      to: hexCell(1, 0, -1),
    });
    expect(after.combatants.B!.pos).toEqual(hexCell(1, 0, -1));
  });

  test("move inverts by swapping from/to", () => {
    expect(
      invertStep({
        op: "move",
        target: "B",
        from: hexCell(0, 0, 0),
        to: hexCell(2, -1, -1),
      }),
    ).toEqual({
      op: "move",
      target: "B",
      from: hexCell(2, -1, -1),
      to: hexCell(0, 0, 0),
    });
  });

  test("move on a gone target is a silent no-op (replay is total)", () => {
    const s = arena(mech("B"));
    expect(
      applyResolvedStep(s, { op: "move", target: "ghost", from: null, to: hexCell(1, 0, -1) }),
    ).toBe(s);
  });

  test("a move resolution round-trips through the reducer (move then undo)", () => {
    const b = mech("B");
    b.pos = hexCell(0, 0, 0);
    const s = arena(b);
    const steps: ResolvedStep[] = [
      { op: "move", target: "B", from: hexCell(0, 0, 0), to: hexCell(1, 0, -1) },
    ];
    const fwd = unwrap(applyEncounter(s, cmd(steps)));
    expect(fwd.state.combatants.B!.pos).toEqual(hexCell(1, 0, -1));
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s); // byte-identical — pos restored
  });
});

describe("forced_move step (effects-engine spatial-answerer increment, D4/D9 — Knockback)", () => {
  test("forced_move writes the recorded destination onto pos (the map query baked in at resolve)", () => {
    const b = mech("B");
    b.pos = hexCell(0, 0, 0);
    const s = arena(b);
    const after = applyResolvedStep(s, {
      op: "forced_move",
      target: "B",
      from: hexCell(0, 0, 0),
      to: hexCell(2, 0, -2),
      distance: 2,
    });
    expect(after.combatants.B!.pos).toEqual(hexCell(2, 0, -2));
  });

  test("forced_move inverts by swapping from/to, preserving the distance", () => {
    expect(
      invertStep({
        op: "forced_move",
        target: "B",
        from: hexCell(0, 0, 0),
        to: hexCell(2, 0, -2),
        distance: 2,
      }),
    ).toEqual({
      op: "forced_move",
      target: "B",
      from: hexCell(2, 0, -2),
      to: hexCell(0, 0, 0),
      distance: 2,
    });
  });

  test("a null destination (no map answer) folds as a no-op position", () => {
    const b = mech("B");
    b.pos = hexCell(0, 0, 0);
    const s = arena(b);
    const after = applyResolvedStep(s, { op: "forced_move", target: "B", from: hexCell(0, 0, 0), to: null, distance: 2 });
    expect(after.combatants.B!.pos).toEqual(hexCell(0, 0, 0)); // unchanged
  });

  test("forced_move on a gone target is a silent no-op (replay is total)", () => {
    const s = arena(mech("B"));
    expect(
      applyResolvedStep(s, { op: "forced_move", target: "ghost", from: null, to: hexCell(1, 0, -1), distance: 1 }),
    ).toBe(s);
  });

  test("a forced_move resolution round-trips through the reducer byte-identically (push then undo)", () => {
    const b = mech("B");
    b.pos = hexCell(0, 0, 0);
    const s = arena(b);
    const steps: ResolvedStep[] = [
      { op: "forced_move", target: "B", from: hexCell(0, 0, 0), to: hexCell(3, 0, -3), distance: 3 },
    ];
    const fwd = unwrap(applyEncounter(s, cmd(steps)));
    expect(fwd.state.combatants.B!.pos).toEqual(hexCell(3, 0, -3));
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s); // byte-identical — pos restored
  });

  test("forced_move still displaces an Immobilized target — involuntary movement bypasses `status-movement-gates`'s voluntaryMoveBar entirely (RAW p.78: involuntary movements are unaffected)", () => {
    const b = mech("B");
    b.pos = hexCell(0, 0, 0);
    b.statuses = [{ name: "Immobilized", expiry: { kind: "until_removed" } }];
    const s = arena(b);
    const steps: ResolvedStep[] = [
      { op: "forced_move", target: "B", from: hexCell(0, 0, 0), to: hexCell(2, 0, -2), distance: 2 },
    ];
    const fwd = unwrap(applyEncounter(s, cmd(steps)));
    // The Immobilized target is displaced exactly as any other target would be — this
    // step never reads `voluntaryMoveBar`/`move_token` at all, it folds `pos` directly.
    expect(fwd.state.combatants.B!.pos).toEqual(hexCell(2, 0, -2));
    expect(fwd.state.combatants.B!.statuses).toEqual(b.statuses); // status itself untouched by the knockback
  });
});

// ── EncounterHistory retained forward log ─────────────────────────────────────────

describe("EncounterHistory retained forward log", () => {
  test("both tiers append, each tagged; manual entries carry no steps, resolutions do", () => {
    const h = new EncounterHistory({ state: arena(mech("A"), mech("B")) });
    h.applyCommand({ type: "set_hp", actorId: ACTOR, combatantId: "B", hp: 9 }, ACTOR);
    // The manual edit IS logged — flagged manual, with no resolved steps.
    let log = h.resolvedLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ tier: "manual", actorId: ACTOR, kind: "set_hp" });
    expect(log[0]!.steps).toHaveLength(0);

    h.applyCommand(cmd(attackSteps("B")), ACTOR);
    log = h.resolvedLog();
    expect(log).toHaveLength(2);
    expect(log[1]).toMatchObject({ tier: "resolution", actorId: ACTOR, kind: "attack" });
    expect(log[1]!.steps).toHaveLength(3);
  });

  // Undo never reaches the log hook (`undo`/`redo` call the reducer directly, not `onApplied`), so
  // a test through `undo()` cannot fail. What the skip governs is a FORWARD apply of a command that
  // exists only as an inverse — applied through `applyCommand` here, exactly as the wire would.
  test("a forward apply of each inverse-only command is NOT logged", () => {
    const fresh = () => new EncounterHistory({ state: arena(mech("A"), mech("B")) });
    const s = fresh().state;
    const a = s.combatants.A!;
    const inverses: EncounterCommand[] = [
      { type: "restore_pos", actorId: ACTOR, combatantId: "A", pos: a.pos ?? null },
      { type: "restore_statuses", actorId: ACTOR, combatantId: "A", statuses: [] },
      { type: "restore_door_state", actorId: ACTOR, statuses: { A: [] } },
      { type: "restore_stand", actorId: ACTOR, combatantId: "A", statuses: [], activation: s.activation },
      { type: "restore_combatant", actorId: ACTOR, combatant: mech("C"), orderIndex: 0 },
      { type: "restore_combatant_base", actorId: ACTOR, combatantId: "A", base: a.base, current: a.current },
      { type: "restore_budget", actorId: ACTOR, activation: s.activation },
      { type: "unstamp_activated", actorId: ACTOR, combatantId: "A" },
    ];
    for (const command of inverses) {
      const h = fresh();
      // Accepted, so `onApplied` really fired — a rejection would make the empty log vacuous.
      expect(h.applyCommand(command, ACTOR).ok, command.type).toBe(true);
      expect(h.resolvedLog(), command.type).toEqual([]);
    }
  });

  test("a genuine manual command and the dual-use set_activation still log", () => {
    const h = new EncounterHistory({ state: arena(mech("A"), mech("B")) });
    h.applyCommand({ type: "set_hp", actorId: ACTOR, combatantId: "A", hp: 5 }, ACTOR);
    h.applyCommand({ type: "set_activation", actorId: ACTOR, activation: h.state.activation }, ACTOR);
    expect(h.resolvedLog().map((e) => [e.tier, e.kind])).toEqual([
      ["manual", "set_hp"],
      ["manual", "set_activation"],
    ]);
  });

  test("the log is append-only across undo — undo does NOT pop the log entry", () => {
    const h = new EncounterHistory({ state: arena(mech("A"), mech("B")) });
    h.applyCommand(cmd(attackSteps("B")), ACTOR);
    expect(h.state.combatants.B!.current.hp).toBe(6);

    // Undo restores the snapshot...
    h.undo(ACTOR);
    expect(h.state.combatants.B!.current.hp).toBe(10);
    // ...but the retained log is NOT truncated to the undo horizon: it's the complete
    // audit/replay record, kept alongside the bounded undo stack.
    expect(h.resolvedLog()).toHaveLength(1);
  });

  test("replay folds the whole retained log rules-free onto a fresh state", () => {
    const h = new EncounterHistory({ state: arena(mech("A"), mech("B")) });
    const initial = h.state; // both at full HP
    h.applyCommand(cmd(attackSteps("B")), ACTOR); // B 10 → 6
    h.applyCommand(cmd(attackSteps("B")), ACTOR); // B 6 → 2

    const replayed = h.replay(initial);
    expect(replayed.combatants.B!.current.hp).toBe(2);
    expect(replayed).toEqual(h.state);
  });

  test("E1 grounded steps round-trip apply -> undo -> redo -> replay byte-identically", () => {
    // The load-bearing invariant: resolve -> log -> applyResolved -> undo -> replay returns
    // byte-identical state, here for the resource + timed-status + move steps driven through
    // the history.
    const b = mech("B");
    b.pos = hexCell(0, 0, 0);
    b.current = { ...b.current, resources: { limited: 2 } };
    const h = new EncounterHistory({ state: arena(mech("A"), b) });
    const initial = h.state;

    // A resolution that exercises all three new grounded primitives at once.
    const steps: ResolvedStep[] = [
      { op: "resource_set", target: "B", key: "limited", val: 1, prev: 2 },
      { op: "status_add", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" },
      { op: "move", target: "B", from: hexCell(0, 0, 0), to: hexCell(1, 0, -1) },
    ];
    h.applyCommand(cmd(steps), ACTOR);
    const afterApply = h.state;
    expect(afterApply.combatants.B!.current.resources!.limited).toBe(1);
    expect(afterApply.combatants.B!.statuses).toEqual([
      { name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" },
    ]);
    expect(afterApply.combatants.B!.pos).toEqual(hexCell(1, 0, -1));

    // Undo restores the exact prior state (resource 2, no status, original pos).
    h.undo(ACTOR);
    expect(h.state).toEqual(initial);

    // Redo re-applies forward → byte-identical to the first apply.
    h.redo(ACTOR);
    expect(h.state).toEqual(afterApply);

    // Replay folds the retained log onto the fresh initial state → same again.
    const replayed = h.replay(initial);
    expect(replayed).toEqual(afterApply);
  });

  test("a mutual-partner status_add pair round-trips apply -> undo -> redo -> replay byte-identically (grapple-action Phase 1)", () => {
    // The Grapple bind shape: each side's marker points at the other via `partner`,
    // stamped by the `add_status` step rather than reusing `source`. Exercise the full
    // history round-trip the way a real bind resolution would.
    const h = new EncounterHistory({ state: arena(mech("A"), mech("B")) });
    const initial = h.state;

    const steps: ResolvedStep[] = [
      { op: "status_add", target: "A", status: "Grappled", partner: "B" },
      { op: "status_add", target: "B", status: "Grappled", partner: "A" },
    ];
    h.applyCommand(cmd(steps), ACTOR);
    const afterApply = h.state;
    expect(afterApply.combatants.A!.statuses).toEqual([
      { name: "Grappled", expiry: { kind: "until_removed" }, partner: "B" },
    ]);
    expect(afterApply.combatants.B!.statuses).toEqual([
      { name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" },
    ]);

    // Undo restores the exact prior state (neither side carries the marker).
    h.undo(ACTOR);
    expect(h.state).toEqual(initial);

    // Redo re-applies forward → byte-identical to the first apply.
    h.redo(ACTOR);
    expect(h.state).toEqual(afterApply);

    // Replay folds the retained log onto the fresh initial state → same again.
    const replayed = h.replay(initial);
    expect(replayed).toEqual(afterApply);
  });

  test("a batch of resolutions appends one log entry per apply_resolved child", () => {
    const h = new EncounterHistory({ state: arena(mech("A"), mech("B"), mech("C")) });
    h.applyCommand(
      {
        type: "batch",
        commands: [cmd(attackSteps("B")), cmd(attackSteps("C"))],
      } as never,
      ACTOR,
    );
    expect(h.resolvedLog()).toHaveLength(2);
    expect(h.state.combatants.B!.current.hp).toBe(6);
    expect(h.state.combatants.C!.current.hp).toBe(6);
  });

  test("resolvedLog returns a copy — mutating it does not corrupt the log", () => {
    const h = new EncounterHistory({ state: arena(mech("A"), mech("B")) });
    h.applyCommand(cmd(attackSteps("B")), ACTOR);
    const log = h.resolvedLog();
    log.length = 0;
    log.push({ tier: "manual", actorId: "x", steps: [] });
    expect(h.resolvedLog()).toHaveLength(1); // internal log untouched
  });
});

// ── Outcome batching: applyDetached + pushInverse composite-push ─────────────────────

describe("outcome batching — applyDetached + pushInverse composite-push", () => {
  test("a composite push over a batch-of-batches undoes/redoes as ONE unit; onApplied still fires per leaf", () => {
    const h = new EncounterHistory({ state: arena(mech("A"), mech("B")) });
    const initial = h.state;

    // Entry 1 mirrors the referee's primary plan entry (already a `batch`, e.g.
    // `batch[apply_resolved, spend_action]` in the real room) — here `batch[attack B, set_hp A]`.
    const entry1: EncounterCommand = {
      type: "batch",
      commands: [cmd(attackSteps("B")), { type: "set_hp", actorId: ACTOR, combatantId: "A", hp: 5 }],
    } as EncounterCommand;
    const r1 = unwrap(h.applyDetached(entry1, ACTOR));

    // Entry 2 mirrors a plain follow-up plan entry (e.g. a wreck-conversion command).
    const entry2: EncounterCommand = { type: "set_hp", actorId: ACTOR, combatantId: "B", hp: 3 };
    const r2 = unwrap(h.applyDetached(entry2, ACTOR));

    const afterApply = h.state;
    expect(afterApply.combatants.A!.current.hp).toBe(5);
    expect(afterApply.combatants.B!.current.hp).toBe(3);

    // Neither detached apply pushed its own inverse — nothing on the stack yet.
    expect(h.undoState(ACTOR).canUndo).toBe(false);

    // ONE composite push: an OUTER batch wrapping the two collected inverses, reversed (undo
    // entry2 first, matching real apply order — `commitCompositeUndo`'s own convention in
    // `encounterRoom.ts`). `entry1`'s own inverse is ITSELF a batch, so this outer composite
    // NESTS — the batch-of-batches shape the real referee plan-walk produces whenever its
    // primary entry (already a batch) is the only entry in the walk.
    h.pushInverse({ type: "batch", commands: [r2.inverse, r1.inverse] } as EncounterCommand, ACTOR);
    expect(h.undoState(ACTOR)).toMatchObject({ canUndo: true, canRedo: false, undoLabel: "batch" });

    // ONE undo reverses the WHOLE walk atomically, back to the pre-walk state.
    h.undo(ACTOR);
    expect(h.state).toEqual(initial);

    // ONE redo re-applies the whole walk forward again, byte-identical to the first apply.
    h.redo(ACTOR);
    expect(h.state).toEqual(afterApply);

    // `onApplied` fired once per LEAF during the two detached applies (3 leaves: the attack
    // resolution + two set_hp edits) — the retained forward log is unaffected by collapsing
    // the walk to one undo entry (the audit trail stays leaf-granular).
    expect(h.resolvedLog()).toHaveLength(3);
  });

  test("applyCommand's default path is untouched — additive/opt-in (a caller that never reaches for applyDetached/pushInverse keeps one-push-per-call undo)", () => {
    const h = new EncounterHistory({ state: arena(mech("A"), mech("B")) });
    h.applyCommand(cmd(attackSteps("B")), ACTOR); // B 10 -> 6
    h.applyCommand({ type: "set_hp", actorId: ACTOR, combatantId: "A", hp: 5 }, ACTOR); // A 10 -> 5

    // Two separate undo entries — one undo reverses only the LAST applyCommand call.
    h.undo(ACTOR);
    expect(h.state.combatants.A!.current.hp).toBe(10); // set_hp reversed
    expect(h.state.combatants.B!.current.hp).toBe(6); // attack still stands, untouched
  });
});

// ── consequence-track grounded steps (structure/stress/destroy + table_check witness) ──

describe("A3 structure/stress/destroy steps", () => {
  /** A mech with the consequence tracks (4/4). */
  function a3mech(id: string): Combatant {
    return {
      id,
      kind: "mech",
      name: id,
      base: {
        maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
        maxStructure: 4, maxStress: 4,
        allegiance: "pc",
      },
      current: { hp: 10, heat: 0, structure: 4, stress: 4 },
      statuses: [],
    };
  }

  test("structure_delta folds, clamps to [0, maxStructure], and self-inverts", () => {
    const s = arena(a3mech("A"));
    const after = applyResolvedStep(s, { op: "structure_delta", target: "A", delta: -1 });
    expect(after.combatants.A!.current.structure).toBe(3);
    const back = applyResolvedStep(after, invertStep({ op: "structure_delta", target: "A", delta: -1 })!);
    expect(back.combatants.A!.current.structure).toBe(4);
    // clamp at 0.
    const floored = applyResolvedStep(s, { op: "structure_delta", target: "A", delta: -99 });
    expect(floored.combatants.A!.current.structure).toBe(0);
  });

  test("stress_delta folds, clamps to [0, maxStress], and self-inverts", () => {
    const s = arena(a3mech("A"));
    const after = applyResolvedStep(s, { op: "stress_delta", target: "A", delta: -2 });
    expect(after.combatants.A!.current.stress).toBe(2);
    const back = applyResolvedStep(after, invertStep({ op: "stress_delta", target: "A", delta: -2 })!);
    expect(back.combatants.A!.current.stress).toBe(4);
  });

  test("structure_delta / stress_delta are no-ops on a combatant with no track", () => {
    const noTrack: Combatant = {
      ...mech("N"),
      base: { ...mech("N").base, maxStructure: undefined, maxStress: undefined },
    };
    const s = arena(noTrack);
    expect(applyResolvedStep(s, { op: "structure_delta", target: "N", delta: -1 })).toBe(s);
    expect(applyResolvedStep(s, { op: "stress_delta", target: "N", delta: -1 })).toBe(s);
  });

  test("destroy adds/removes the Destroyed marker, idempotent + self-inverting", () => {
    const s = arena(a3mech("A"));
    const dead = applyResolvedStep(s, { op: "destroy", target: "A", destroyed: true });
    expect(dead.combatants.A!.statuses.some((x) => x.name === "Destroyed")).toBe(true);
    // idempotent (already destroyed).
    expect(applyResolvedStep(dead, { op: "destroy", target: "A", destroyed: true })).toBe(dead);
    // inverse clears it.
    const back = applyResolvedStep(dead, invertStep({ op: "destroy", target: "A", destroyed: true })!);
    expect(back.combatants.A!.statuses.some((x) => x.name === "Destroyed")).toBe(false);
  });

  test("table_check is record-only (folds to nothing, inverts to null)", () => {
    const s = arena(a3mech("A"));
    const step: ResolvedStep = {
      op: "table_check", kind: "structure_damage", target: "A", dice: [1], lowest: 1, ones: 1, row: "Direct Hit",
    };
    expect(applyResolvedStep(s, step)).toBe(s);
    expect(invertStep(step)).toBeNull();
  });

  // ── the vaporized second status ─────────────────────────────────────────────────
  describe("destroy's vaporized flag stamps a SECOND status, every Destroyed gate untouched", () => {
    test("a vaporized destroy stamps BOTH Destroyed and Vaporized", () => {
      const s = arena(a3mech("A"));
      const dead = applyResolvedStep(s, { op: "destroy", target: "A", destroyed: true, vaporized: true });
      const names = dead.combatants.A!.statuses.map((x) => x.name);
      expect(names).toContain("Destroyed");
      expect(names).toContain("Vaporized");
    });

    test("an ordinary (non-vaporized) destroy carries no Vaporized marker", () => {
      const s = arena(a3mech("A"));
      const dead = applyResolvedStep(s, { op: "destroy", target: "A", destroyed: true });
      expect(dead.combatants.A!.statuses.some((x) => x.name === "Vaporized")).toBe(false);
    });

    test("a vaporized destroy is idempotent (re-applying is a no-op)", () => {
      const s = arena(a3mech("A"));
      const dead = applyResolvedStep(s, { op: "destroy", target: "A", destroyed: true, vaporized: true });
      expect(applyResolvedStep(dead, { op: "destroy", target: "A", destroyed: true, vaporized: true })).toBe(dead);
    });

    test("the inverse (destroyed: false) clears BOTH markers unconditionally", () => {
      const s = arena(a3mech("A"));
      const dead = applyResolvedStep(s, { op: "destroy", target: "A", destroyed: true, vaporized: true });
      const back = applyResolvedStep(dead, invertStep({ op: "destroy", target: "A", destroyed: true, vaporized: true })!);
      expect(back.combatants.A!.statuses.some((x) => x.name === "Destroyed")).toBe(false);
      expect(back.combatants.A!.statuses.some((x) => x.name === "Vaporized")).toBe(false);
    });

    test("invertStep carries `vaporized` through the inverse, so redo (invert-of-invert) rebuilds the exact step", () => {
      const forward: ResolvedStep = { op: "destroy", target: "A", destroyed: true, vaporized: true };
      const inverse = invertStep(forward)!;
      expect(inverse).toEqual({ op: "destroy", target: "A", destroyed: false, vaporized: true });
      const redo = invertStep(inverse)!;
      expect(redo).toEqual(forward);
    });

    test("undo -> redo round-trips a vaporized destroy byte-identically", () => {
      const s = arena(a3mech("A"));
      const dead = applyResolvedStep(s, { op: "destroy", target: "A", destroyed: true, vaporized: true });
      const inverse = invertStep({ op: "destroy", target: "A", destroyed: true, vaporized: true })!;
      const undone = applyResolvedStep(dead, inverse);
      const redoStep = invertStep(inverse)!;
      const redone = applyResolvedStep(undone, redoStep);
      expect(redone.combatants.A!.statuses).toEqual(dead.combatants.A!.statuses);
    });

    // Every existing gate keyed on the "Destroyed" NAME is untouched by the extra
    // "Vaporized" status riding alongside it — proven directly against the real gates,
    // not re-derived: activation exclusion (isAble) and object-kind spatial contributions.
    test("isAble (activation exclusion) reads identically whether or not Vaporized rides alongside Destroyed", () => {
      const s = arena(a3mech("A"), a3mech("B"));
      const destroyedOnly = applyResolvedStep(s, { op: "destroy", target: "A", destroyed: true });
      const destroyedAndVaporized = applyResolvedStep(s, { op: "destroy", target: "B", destroyed: true, vaporized: true });
      expect(isAble(destroyedOnly.combatants.A!)).toBe(false);
      expect(isAble(destroyedAndVaporized.combatants.B!)).toBe(false);
      // Both read exactly the same way: the extra status changes nothing about the gate.
      expect(isAble(destroyedOnly.combatants.A!)).toBe(isAble(destroyedAndVaporized.combatants.B!));
    });

    test("an object's Destroyed-gated spatial contributions are unaffected by an (unreachable in practice) Vaporized rider", () => {
      const obj: Combatant = {
        id: "O", kind: "object", name: "Wall",
        base: {
          maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1,
          maxStructure: undefined, maxStress: undefined,
          objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" },
          allegiance: "npc",
        },
        current: { hp: 0, heat: 0 },
        statuses: [],
        pos: hexCell(0, 0),
      };
      const s = arena(obj);
      const destroyedOnly = applyResolvedStep(s, { op: "destroy", target: "O", destroyed: true });
      const destroyedAndVaporized = applyResolvedStep(s, { op: "destroy", target: "O", destroyed: true, vaporized: true });
      const destroyed = (c: Combatant) => hasStatus(c.statuses, "Destroyed");
      expect(destroyed(destroyedOnly.combatants.O!)).toBe(true);
      expect(destroyed(destroyedAndVaporized.combatants.O!)).toBe(true);
      // Both destroyed objects gate identically off the "Destroyed" name — Vaporized is inert here.
      expect(destroyed(destroyedOnly.combatants.O!)).toBe(destroyed(destroyedAndVaporized.combatants.O!));
    });
  });

  // ── discharge_set (Recharge) ────────────────────────────────────────────────────
  test("discharge_set marks/clears the keyed weapon discharged, idempotent + self-inverting", () => {
    const s = arena(a3mech("A"));
    const fired = applyResolvedStep(s, { op: "discharge_set", target: "A", key: "npc:0", discharged: true });
    expect(fired.combatants.A!.current.affordanceState).toEqual({ "npc:0": { discharged: true } });
    // idempotent (already discharged) — reference-identical, so no inverse can be minted from it.
    expect(applyResolvedStep(fired, { op: "discharge_set", target: "A", key: "npc:0", discharged: true })).toBe(fired);
    // inverse clears it, and — the sparse-absent convention `affordanceState` follows — drops the
    // whole table rather than leaving an empty `{}` residue, so a fire-then-undo is byte-identical
    // to a pristine state. (`current.discharged` left a `{}` here before Phase 3.1 deleted it.)
    const back = applyResolvedStep(fired, invertStep({ op: "discharge_set", target: "A", key: "npc:0", discharged: true })!);
    expect(back.combatants.A!.current.affordanceState).toBeUndefined();
    expect(back).toEqual(s);
    // idempotent the other direction too (already cleared).
    expect(applyResolvedStep(back, { op: "discharge_set", target: "A", key: "npc:0", discharged: false })).toBe(back);
  });

  test("discharge_set on a target already carrying an unrelated discharged key leaves it alone", () => {
    const base = a3mech("A");
    const s = arena({ ...base, current: { ...base.current, affordanceState: { "npc:1": { discharged: true as const } } } });
    const fired = applyResolvedStep(s, { op: "discharge_set", target: "A", key: "npc:0", discharged: true });
    expect(fired.combatants.A!.current.affordanceState).toEqual({ "npc:0": { discharged: true }, "npc:1": { discharged: true } });
    const cleared = applyResolvedStep(fired, { op: "discharge_set", target: "A", key: "npc:1", discharged: false });
    expect(cleared.combatants.A!.current.affordanceState).toEqual({ "npc:0": { discharged: true } });
  });

  test("discharge_set leaves a co-resident `uses` count on the SAME ledger entry alone (one table, two independent facts)", () => {
    const base = a3mech("A");
    const s = arena({ ...base, current: { ...base.current, affordanceState: { "npc:0": { uses: 2 } } } });
    const fired = applyResolvedStep(s, { op: "discharge_set", target: "A", key: "npc:0", discharged: true });
    expect(fired.combatants.A!.current.affordanceState).toEqual({ "npc:0": { uses: 2, discharged: true } });
    const cleared = applyResolvedStep(fired, { op: "discharge_set", target: "A", key: "npc:0", discharged: false });
    expect(cleared.combatants.A!.current.affordanceState).toEqual({ "npc:0": { uses: 2 } });
  });

  // ── destroy_item (item-level, sparse `current.resources`) ───────────────────────
  test("destroy_item marks the keyed item destroyed in `current.resources` (present=destroyed), idempotent + self-inverting", () => {
    const s = arena(a3mech("A"));
    const fired = applyResolvedStep(s, { op: "destroy_item", target: "A", key: "0:0", destroyed: true });
    expect(fired.combatants.A!.current.resources).toEqual({ "destroyed:0:0": 1 });
    expect(isItemDestroyed(fired.combatants.A!.current.resources, "0:0")).toBe(true);
    // idempotent (already destroyed).
    expect(applyResolvedStep(fired, { op: "destroy_item", target: "A", key: "0:0", destroyed: true })).toBe(fired);
    // inverse un-destroys — and drops `resources` back to absent (the last key cleared),
    // mirroring `resource_clear`'s own "absent == pristine" discipline.
    const back = applyResolvedStep(fired, invertStep({ op: "destroy_item", target: "A", key: "0:0", destroyed: true })!);
    expect(back.combatants.A!.current.resources).toBeUndefined();
    expect(isItemDestroyed(back.combatants.A!.current.resources, "0:0")).toBe(false);
    // idempotent the other direction too (already intact).
    expect(applyResolvedStep(back, { op: "destroy_item", target: "A", key: "0:0", destroyed: false })).toBe(back);
  });

  test("destroy_item shares `current.resources` with other keys without disturbing them", () => {
    const base = a3mech("A");
    const s = arena({ ...base, current: { ...base.current, resources: { repair_cap: 3 } } });
    const fired = applyResolvedStep(s, { op: "destroy_item", target: "A", key: "system:0", destroyed: true });
    expect(fired.combatants.A!.current.resources).toEqual({ repair_cap: 3, "destroyed:system:0": 1 });
    const back = applyResolvedStep(fired, { op: "destroy_item", target: "A", key: "system:0", destroyed: false });
    expect(back.combatants.A!.current.resources).toEqual({ repair_cap: 3 });
  });
});
