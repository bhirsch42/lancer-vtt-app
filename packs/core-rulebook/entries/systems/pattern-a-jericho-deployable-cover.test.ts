/**
 * Entry test — `ms_pattern_a_jericho_deployable_cover`: "Deploy two sections of Size 1 hard cover
 * in free spaces adjacent to you and to each other. Each section is an object with 5 Evasion and 10
 * HP that can be targeted and destroyed individually. Sections of cover can be picked up again as a
 * full action. Repairing the system restores both sections."
 *
 * Deploy and recall ship; repair-restore is an open demand:
 *   - **Deploy**: `deploy_object` mints 2 Size-1 sections adjacent to the caster and to each
 *     other. RAW numbers are exact by construction.
 *   - **Recall**: `recall_object` despawns the live group through `DespawnObjectStep`, freeing the
 *     ids for redeploy.
 *   - **Repair-restore** is not mechanized
 *     (`activation_sub_selection_or_group_destroyed_predicate`). Widening Stabilize's Patch was a
 *     reachable over-grant and was reverted, since Patch heals the mech, not the system. The
 *     "control: Patch does NOT restore" test below pins that revert.
 *
 * **One toggling clause** (`if{object_group_deployed → recall_object, else → deploy_object}`):
 * `resolveActivate` merges every `action` clause on an entity into one activation, and the
 * compendium record has no `actions[]` to mint a second id. RAW's distinct Quick/Full costs
 * collapse to one advisory `"quick"` label.
 *
 * **Reachability** (`decisions/0083`): the fixture carries the entry in `base.equippedSystems`,
 * never `pilotEffectIds`, and `verifyEntryCarrier` checks that. The clause is invoked directly
 * through `resolveActivate`'s `intent.action`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type DespawnObjectStep, type SpawnObjectStep } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import {
  diceInputSource,
  resolveActivate,
  resolveStabilize,
  scriptedDiceSource,
  SEED_OVERLAY,
  verifyEntryCarrier,
  type EffectsConfig,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestStabilize } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_pattern_a_jericho_deployable_cover";
const SYSTEM_NAME = "Jericho Deployable Cover";

/** A carrier holding jericho WHERE A SYSTEM REALLY LIVES: `base.equippedSystems`. */
function systemCarrier(id: string, pos: Combatant["pos"]): Combatant {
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
      attackBonus: 0,
      weapons: [],
      equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: SYSTEM_NAME }],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function activateOverlay(shipped: OverlayEntry): Record<string, OverlayEntry> {
  return { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
}

/**
 * Directed placement (`jericho-directed-placement` D8): the deploy branch needs `sites`.
 * This fixture's carrier sits at `(0,0)` (unlike `deployedCoverFlagship.test.ts`'s `(5,5)`),
 * so `(1,0)`/`(1,1)` is the pair adjacent to the carrier AND mutually adjacent (Chebyshev
 * distance 1 all around) — the same RAW-satisfying-pair-by-construction the retired
 * auto-placer picked for THIS anchor. The recall branch ignores `sites` entirely, so
 * supplying them unconditionally keeps every call site — deploy, recall, redeploy — uniform.
 */
function activate(state: EncounterState, overlay: Record<string, OverlayEntry>) {
  const intent: RequestActivate = {
    type: "request_activate",
    actor: "A",
    action: ENTITY_ID,
    sites: [squareCell(1, 0), squareCell(1, 1)],
  };
  const effects: EffectsConfig = { overlay };
  return resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects });
}

function spawnSteps(r: ReturnType<typeof activate>): SpawnObjectStep[] {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
}

function despawnSteps(r: ReturnType<typeof activate>): DespawnObjectStep[] {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r.steps.filter((s): s is DespawnObjectStep => s.op === "despawn_object");
}

function applySteps(state: EncounterState, r: ReturnType<typeof activate>): EncounterState {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "gm", steps: r.steps, kind: "action" })).state;
}

describe("ms_pattern_a_jericho_deployable_cover — deploy/recall toggle MECHANIZED, repair-restore an OPEN demand", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the quick-activation deploy/recall toggle clause", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "if",
              cond: { op: "object_group_deployed", who: "self", groupId: "jericho_cover" },
              then: [{ op: "recall_object", groupId: "jericho_cover" }],
              else: [
                {
                  op: "deploy_object",
                  name: "Cover",
                  sectionCount: 2,
                  kind: "object",
                  armor: 0,
                  objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" },
                  groupId: "jericho_cover",
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(systemCarrier("A", squareCell(0, 0)));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier", () => {
    const hacked: Combatant = {
      id: "A",
      kind: "mech",
      name: "A",
      base: {
        allegiance: "pc",
        maxHp: 10,
        maxHeat: 6,
        armor: 0,
        evasion: 8,
        edef: 8,
        speed: 4,
        size: 1,
        attackBonus: 0,
        weapons: [],
        pilotEffectIds: [ENTITY_ID],
      },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos: squareCell(0, 0),
    };
    const state = arena(hacked);
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.reason).toContain("pilotEffectIds");
    }
  });

  describe("round trip: deploy → recall → redeploy (the toggle, via the REAL deploy path)", () => {
    test("first activation (group absent): DEPLOYS 2 sections, each 5 Evasion / 10 HP / hard cover, mutually + self adjacent", () => {
      const state = arena(systemCarrier("A", squareCell(0, 0)));
      const overlay = activateOverlay(shipped);
      const r1 = activate(state, overlay);
      const spawned = spawnSteps(r1);
      expect(spawned).toHaveLength(2);
      expect(despawnSteps(r1)).toHaveLength(0);
      for (const s of spawned) {
        expect(s.combatant.kind).toBe("object");
        expect(s.combatant.base.maxHp).toBe(10);
        expect(s.combatant.base.evasion).toBe(5);
        expect(s.combatant.base.size).toBe(1);
        expect(s.combatant.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard" });
        expect(s.combatant.pos).not.toBeNull();
      }
      expect(new Set(spawned.map((s) => s.combatant.id)).size).toBe(2);
      for (const s of spawned) {
        const p = s.combatant.pos as { grid: "square"; x: number; y: number };
        expect(Math.max(Math.abs(p.x - 0), Math.abs(p.y - 0))).toBe(1);
      }
      const [p0, p1] = spawned.map((s) => s.combatant.pos as { x: number; y: number });
      expect(Math.max(Math.abs(p0!.x - p1!.x), Math.abs(p0!.y - p1!.y))).toBe(1);
    });

    test("second activation (group live): RECALLS — despawns both sections, frees the group", () => {
      const overlay = activateOverlay(shipped);
      let state = arena(systemCarrier("A", squareCell(0, 0)));
      const deployed = activate(state, overlay);
      state = applySteps(state, deployed);
      expect(Object.keys(state.combatants)).toHaveLength(3); // A + 2 sections

      const recalled = activate(state, overlay);
      expect(spawnSteps(recalled)).toHaveLength(0);
      const despawned = despawnSteps(recalled);
      expect(despawned).toHaveLength(2);
      expect(new Set(despawned.map((s) => s.combatant.id))).toEqual(new Set(spawnSteps(deployed).map((s) => s.combatant.id)));

      state = applySteps(state, recalled);
      expect(Object.keys(state.combatants)).toEqual(["A"]); // group fully freed
    });

    test("third activation (group absent again, post-recall): REDEPLOYS — mints 2 fresh sections at the SAME deterministic ids", () => {
      const overlay = activateOverlay(shipped);
      let state = arena(systemCarrier("A", squareCell(0, 0)));
      state = applySteps(state, activate(state, overlay)); // deploy
      state = applySteps(state, activate(state, overlay)); // recall
      expect(Object.keys(state.combatants)).toEqual(["A"]);

      const redeployed = activate(state, overlay);
      const spawned = spawnSteps(redeployed);
      expect(spawned).toHaveLength(2);
      expect(despawnSteps(redeployed)).toHaveLength(0);
      expect(new Set(spawned.map((s) => s.combatant.id))).toEqual(new Set(["A:jericho_cover:0", "A:jericho_cover:1"]));

      state = applySteps(state, redeployed);
      expect(Object.keys(state.combatants)).toHaveLength(3);
    });

    test("control: recalling with no deployed group is an honest no-op (nothing live to recall)", () => {
      // Force the recall branch directly (bypassing the toggle) to prove the ATOM's own
      // no-op discipline, independent of the toggle predicate.
      const overlay: Record<string, OverlayEntry> = {
        ...SEED_OVERLAY,
        [ENTITY_ID]: {
          id: ENTITY_ID,
          effects: [{ kind: "action", activation: "quick", effect: [{ op: "recall_object", groupId: "jericho_cover" }] }],
        },
      };
      const state = arena(systemCarrier("A", squareCell(0, 0)));
      const r = activate(state, overlay);
      expect(spawnSteps(r)).toHaveLength(0);
      expect(despawnSteps(r)).toHaveLength(0);
      if (r.kind !== "resolved") throw new Error("expected resolved");
      expect(r.warnings.some((w) => w.includes("recall_object") && w.includes("no-op"))).toBe(true);
    });
  });

  describe("repairing the system does NOT restore sections — repair-restore is an OPEN demand, not mechanized", () => {
    function destroy(c: Combatant): Combatant {
      return { ...c, current: { ...c.current, hp: 0 }, statuses: [...c.statuses, { name: "Destroyed", expiry: { kind: "scene" } as const }] };
    }

    test("PINNED ABSENT: Patch does NOT restore a Destroyed section of the carrier's deployed group (the over-grant is gone)", () => {
      const overlay = activateOverlay(shipped);
      let state = arena(systemCarrier("A", squareCell(0, 0)));
      state = applySteps(state, activate(state, overlay)); // deploy 2 sections
      const [id0, id1] = Object.keys(state.combatants).filter((id) => id !== "A");
      expect(id0).toBeDefined();
      expect(id1).toBeDefined();
      // Destroy both sections AND damage the carrier itself — Patch's OWN self-heal still
      // fires normally; only the (reverted) section-restore is under test here.
      state = {
        ...state,
        combatants: {
          ...state.combatants,
          A: { ...state.combatants["A"]!, current: { ...state.combatants["A"]!.current, hp: 4 } },
          [id0!]: destroy(state.combatants[id0!]!),
          [id1!]: destroy(state.combatants[id1!]!),
        },
      };

      const intent: RequestStabilize = { type: "request_stabilize", actor: "A", primary: "patch" };
      const resolved = resolveStabilize({ state, intent });
      if (resolved.kind !== "resolved") throw new Error("expected resolved");
      expect(resolved.steps).toContainEqual({ op: "resource_delta", target: "A", key: "repair_cap", delta: -1 });
      expect(resolved.steps).toContainEqual({ op: "hp_delta", target: "A", delta: 6 }); // self: 4 -> 10, unaffected by the revert
      expect(resolved.steps.some((s) => s.op === "status_remove" && s.target === id0)).toBe(false);
      expect(resolved.steps.some((s) => s.op === "status_remove" && s.target === id1)).toBe(false);
      expect(resolved.steps.some((s) => s.op === "hp_delta" && s.target === id0)).toBe(false);
      expect(resolved.steps.some((s) => s.op === "hp_delta" && s.target === id1)).toBe(false);

      const applied = unwrap(applyEncounter(state, resolved.command)).state;
      expect(applied.combatants[id0!]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
      expect(applied.combatants[id1!]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
      expect(applied.combatants[id0!]!.current.hp).toBe(0);
      expect(applied.combatants[id1!]!.current.hp).toBe(0);
    });

    test("control: Cool (the OTHER Stabilize primary) also does NOT restore a Destroyed section", () => {
      const overlay = activateOverlay(shipped);
      let state = arena(systemCarrier("A", squareCell(0, 0)));
      state = applySteps(state, activate(state, overlay));
      const [id0] = Object.keys(state.combatants).filter((id) => id !== "A");
      state = { ...state, combatants: { ...state.combatants, [id0!]: destroy(state.combatants[id0!]!) } };

      const intent: RequestStabilize = { type: "request_stabilize", actor: "A", primary: "cool" };
      const resolved = resolveStabilize({ state, intent });
      if (resolved.kind !== "resolved") throw new Error("expected resolved");
      expect(resolved.steps.some((s) => s.op === "status_remove" && s.target === id0)).toBe(false);
    });
  });

  test("control: without the entity in the overlay, activating the (unregistered) action throws — honest degrade, no phantom deploy", () => {
    const state = arena(systemCarrier("A", squareCell(0, 0)));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID };
    expect(() => resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } })).toThrow();
  });
});
