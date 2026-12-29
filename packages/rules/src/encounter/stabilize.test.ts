/**
 * Stabilize resolution tests — `resolveStabilize` turns a
 * `request_stabilize` (chosen primary + secondary) into ONE deterministic `apply_resolved`
 * (`kind: "stabilize"`). These cover the engine claims:
 *   - **Cool** primary clears all heat (`heat_delta` to 0) and removes **Exposed** (only when carried);
 *   - **Patch** primary spends one repair (`resource_delta repair_cap -1`) and restores ALL HP
 *     (`hp_delta` to full) — an in-combat consumer of the SHIPPED `repair_cap` resource;
 *   - each **secondary** (reload / clear_burn / clear_condition / end_save_effect) emits its step;
 *   - the whole action is invertible as ONE unit (apply then the reversed inverse steps round-trips);
 *   - **repair-cap exhaustion** hard-rejects a Patch (`checkStabilizeLegality`).
 */
import { describe, expect, test } from "bun:test";
import {
  emptyEncounter,
  applyEncounter,
  applyResolved,
  invertSteps,
  REPAIR_CAP_RESOURCE,
  type Combatant,
  type EncounterState,
  type StatusInstance,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestStabilize } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { resolveStabilize, stabilizeSteps } from "./stabilize";
import type { Resolved } from "./resolve";
import { checkStabilizeLegality } from "./economy";

type MechArgs = {
  id?: string;
  cur?: Partial<Combatant["current"]>;
  statuses?: StatusInstance[];
  maxHp?: number;
};
function mech(args: MechArgs = {}): Combatant {
  const { id = "A", cur = {}, statuses = [], maxHp = 20 } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      saveTarget: 11, attackBonus: 0, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc",
    },
    current: { hp: maxHp, heat: 0, structure: 4, stress: 4, resources: { [REPAIR_CAP_RESOURCE]: 5 }, ...cur },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const stabilize = (over: Partial<RequestStabilize> = {}): RequestStabilize => ({
  type: "request_stabilize", actor: "A", primary: "cool", ...over,
});

function resolved(r: ReturnType<typeof resolveStabilize>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

describe("resolveStabilize — Cool primary", () => {
  test("clears all heat and removes Exposed", () => {
    const a = mech({ cur: { heat: 5 }, statuses: [{ name: "Exposed", expiry: { kind: "until_removed" } }] });
    const state = arena(a);
    const r = resolved(resolveStabilize({ state, intent: stabilize({ primary: "cool" }), actorId: "A" }));
    expect(r.command.kind).toBe("stabilize");
    expect(r.steps).toEqual([
      { op: "heat_delta", target: "A", delta: -5 },
      { op: "status_remove", target: "A", status: "Exposed" },
    ]);
    const after = applyResolved(state, r.steps);
    expect(after.combatants.A!.current.heat).toBe(0);
    expect(after.combatants.A!.statuses.some((s) => s.name === "Exposed")).toBe(false);
  });

  test("no Exposed → only the heat vent step (still emitted at 0 heat so the action is recorded)", () => {
    const r = resolved(resolveStabilize({ state: arena(mech({ cur: { heat: 0 } })), intent: stabilize({ primary: "cool" }), actorId: "A" }));
    expect(r.steps).toEqual([{ op: "heat_delta", target: "A", delta: -0 }]);
  });
});

describe("resolveStabilize — Patch primary", () => {
  test("spends one repair and restores ALL HP", () => {
    const a = mech({ cur: { hp: 8, resources: { [REPAIR_CAP_RESOURCE]: 3 } }, maxHp: 20 });
    const state = arena(a);
    const r = resolved(resolveStabilize({ state, intent: stabilize({ primary: "patch" }), actorId: "A" }));
    expect(r.steps).toEqual([
      { op: "resource_delta", target: "A", key: REPAIR_CAP_RESOURCE, delta: -1 },
      { op: "hp_delta", target: "A", delta: 12 },
    ]);
    const after = applyResolved(state, r.steps);
    expect(after.combatants.A!.current.hp).toBe(20);
    expect(after.combatants.A!.current.resources?.[REPAIR_CAP_RESOURCE]).toBe(2);
  });

  test("at full HP still spends the repair (no hp_delta when nothing to heal)", () => {
    const a = mech({ cur: { hp: 20, resources: { [REPAIR_CAP_RESOURCE]: 1 } }, maxHp: 20 });
    const r = resolved(resolveStabilize({ state: arena(a), intent: stabilize({ primary: "patch" }), actorId: "A" }));
    expect(r.steps).toEqual([{ op: "resource_delta", target: "A", key: REPAIR_CAP_RESOURCE, delta: -1 }]);
  });
});

describe("resolveStabilize — secondaries", () => {
  test("clear_burn → burn_set 0", () => {
    const a = mech({ cur: { heat: 0, burn: 4 } });
    const r = resolved(resolveStabilize({ state: arena(a), intent: stabilize({ primary: "cool", secondary: "clear_burn" }), actorId: "A" }));
    expect(r.steps).toContainEqual({ op: "burn_set", target: "A", burn: 0, prev: 4 });
    const after = applyResolved(arena(a), r.steps);
    expect(after.combatants.A!.current.burn ?? 0).toBe(0);
  });

  test("clear_condition → status_remove the named condition", () => {
    const a = mech({ statuses: [{ name: "Stunned", expiry: { kind: "until_removed" } }] });
    const r = resolved(resolveStabilize({
      state: arena(a),
      intent: stabilize({ primary: "cool", secondary: "clear_condition", secondaryStatus: "Stunned" }),
      actorId: "A",
    }));
    expect(r.steps).toContainEqual({ op: "status_remove", target: "A", status: "Stunned" });
  });

  test("end_save_effect → status_remove the named effect", () => {
    const a = mech({ statuses: [{ name: "Jammed", expiry: { kind: "save_ends" } }] });
    const r = resolved(resolveStabilize({
      state: arena(a),
      intent: stabilize({ primary: "cool", secondary: "end_save_effect", secondaryStatus: "Jammed" }),
      actorId: "A",
    }));
    expect(r.steps).toContainEqual({ op: "status_remove", target: "A", status: "Jammed" });
  });

  test("reload with no Loading weapons on the loadout → no step, a warning", () => {
    const r = resolved(resolveStabilize({ state: arena(mech()), intent: stabilize({ primary: "cool", secondary: "reload" }), actorId: "A" }));
    // Only the Cool heat-vent step; reload adds nothing (the fixture carries no weapons at all).
    expect(r.steps).toEqual([{ op: "heat_delta", target: "A", delta: -0 }]);
    expect(r.warnings.some((w) => w.toLowerCase().includes("reload"))).toBe(true);
  });

  test("reload (`weapon-tag-mechanics` Phase 1) reloads an unloaded Loading weapon: resource_set loaded:<key> = 1", () => {
    const w: WeaponProfile = { id: "w1", instanceId: "m1", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, loading: true };
    const a = mech({ cur: { resources: { [REPAIR_CAP_RESOURCE]: 5, "loaded:m1": 0 } } });
    a.base.weapons = [w];
    const r = resolved(resolveStabilize({ state: arena(a), intent: stabilize({ primary: "cool", secondary: "reload" }), actorId: "A" }));
    expect(r.steps).toContainEqual({ op: "resource_set", target: "A", key: "loaded:m1", val: 1, prev: 0 });
    const after = applyResolved(arena(a), r.steps);
    expect(after.combatants.A!.current.resources?.["loaded:m1"]).toBe(1);
  });

  test("reload skips an ALREADY-loaded Loading weapon (absent key) — no step, a warning", () => {
    const w: WeaponProfile = { id: "w1", instanceId: "m1", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, loading: true };
    const a = mech();
    a.base.weapons = [w];
    const r = resolved(resolveStabilize({ state: arena(a), intent: stabilize({ primary: "cool", secondary: "reload" }), actorId: "A" }));
    expect(r.steps.some((s) => s.op === "resource_set")).toBe(false);
    expect(r.warnings.some((w) => w.toLowerCase().includes("already loaded"))).toBe(true);
  });

  test("reload on a NPC combatant reloads its Loading weapon the same way (shared primitive, `npc-turn-control`'s reload-for-free)", () => {
    const w: WeaponProfile = { id: "npc_w", instanceId: "npc:0", name: "Auto-Cannon", damage: { count: 0, sides: 0, bonus: 4, type: "kinetic" }, ap: false, overkill: false, reliable: 0, loading: true };
    const npc: Combatant = {
      id: "N", kind: "npc", name: "N",
      base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 11, attackBonus: 0, weapons: [w], allegiance: "npc" },
      current: { hp: 10, heat: 0, resources: { "loaded:npc:0": 0 } },
      statuses: [],
    };
    const state = arena(npc);
    const r = resolved(resolveStabilize({ state, intent: stabilize({ actor: "N", primary: "cool", secondary: "reload" }), actorId: "N" }));
    expect(r.steps).toContainEqual({ op: "resource_set", target: "N", key: "loaded:npc:0", val: 1, prev: 0 });
  });

  test("clear_condition for a status the actor lacks → no step + a warning", () => {
    const r = resolved(resolveStabilize({
      state: arena(mech()),
      intent: stabilize({ primary: "cool", secondary: "clear_condition", secondaryStatus: "Stunned" }),
      actorId: "A",
    }));
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);
    expect(r.warnings.some((w) => w.includes("Stunned"))).toBe(true);
  });
});

describe("resolveStabilize — one undo for the whole action", () => {
  test("Patch + clear_burn round-trips via the reversed inverse steps", () => {
    const a = mech({ cur: { hp: 6, burn: 3, resources: { [REPAIR_CAP_RESOURCE]: 2 } }, maxHp: 20 });
    const state = arena(a);
    const r = resolved(resolveStabilize({
      state,
      intent: stabilize({ primary: "patch", secondary: "clear_burn" }),
      actorId: "A",
    }));
    const after = applyResolved(state, r.steps);
    expect(after.combatants.A!.current.hp).toBe(20);
    expect(after.combatants.A!.current.burn ?? 0).toBe(0);
    expect(after.combatants.A!.current.resources?.[REPAIR_CAP_RESOURCE]).toBe(1);
    // The single undo: applying the reversed inverse list restores the pre-action state exactly.
    const back = applyResolved(after, invertSteps(r.steps));
    expect(back.combatants.A!.current.hp).toBe(6);
    expect(back.combatants.A!.current.burn ?? 0).toBe(3);
    expect(back.combatants.A!.current.resources?.[REPAIR_CAP_RESOURCE]).toBe(2);
  });
});

describe("checkStabilizeLegality — repair-cap exhaustion", () => {
  test("Patch with 0 repairs remaining is hard-rejected", () => {
    const a = mech({ cur: { hp: 1, resources: { [REPAIR_CAP_RESOURCE]: 0 } } });
    const v = checkStabilizeLegality(arena(a), stabilize({ primary: "patch" }));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no repairs remaining");
  });

  test("Patch with repairs remaining is allowed", () => {
    const a = mech({ cur: { resources: { [REPAIR_CAP_RESOURCE]: 1 } } });
    expect(checkStabilizeLegality(arena(a), stabilize({ primary: "patch" })).ok).toBe(true);
  });

  test("Cool is always allowed regardless of repairs (no resource cost)", () => {
    const a = mech({ cur: { resources: { [REPAIR_CAP_RESOURCE]: 0 } } });
    expect(checkStabilizeLegality(arena(a), stabilize({ primary: "cool" })).ok).toBe(true);
  });
});

describe("stabilizeSteps — the NPC subset uses the same primitive (no PC menu baked in)", () => {
  test("cool + reload (the NPC Stabilize shape) clears heat + Exposed, no HP heal / condition clear", () => {
    const a = mech({ cur: { heat: 4, hp: 5 }, statuses: [{ name: "Exposed", expiry: { kind: "until_removed" } }] });
    const { steps } = stabilizeSteps(a, { primary: "cool", secondary: "reload" });
    expect(steps).toEqual([
      { op: "heat_delta", target: "A", delta: -4 },
      { op: "status_remove", target: "A", status: "Exposed" },
    ]);
    // No hp_delta (no Patch heal) and no resource spend in the NPC subset.
    expect(steps.some((s) => s.op === "hp_delta" || s.op === "resource_delta")).toBe(false);
  });

  test("cool + reload leaves every OTHER carried condition untouched (`npc-turn-control` Phase 2.2 — RAW: NPC Stabilize does NOT clear conditions)", () => {
    const a = mech({
      cur: { heat: 4, hp: 5 },
      statuses: [
        { name: "Exposed", expiry: { kind: "until_removed" } },
        { name: "Impaired", expiry: { kind: "until_removed" } },
        { name: "Shredded", expiry: { kind: "until_removed" } },
      ],
    });
    const { steps } = stabilizeSteps(a, { primary: "cool", secondary: "reload" });
    // Only Exposed is ever removed by the NPC subset's fixed choice — Impaired/Shredded are never named.
    const removed = steps.filter((s) => s.op === "status_remove").map((s) => (s as { status: string }).status);
    expect(removed).toEqual(["Exposed"]);
  });
});
