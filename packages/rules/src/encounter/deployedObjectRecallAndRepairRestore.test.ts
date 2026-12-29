/**
 * The REAL-SPAWN reachability test for `ms_pattern_a_jericho_deployable_cover`'s deploy/recall
 * toggle — lives here (an engine-layer test), NOT (only) in the pack's own
 * `packs/core-rulebook/entries/systems/pattern-a-jericho-deployable-cover.test.ts`,
 * because `packages/rules` depends on `@lancer-vtt/compendium` and the pack package deliberately
 * does not — so THIS file is what actually calls `spawnMech` against a REAL `Compendium` carrying
 * the REAL `ms_pattern_a_jericho_deployable_cover` system (no synthetic pack needed — jericho
 * already ships in `@massif/lancer-data`), proving the whole round trip through the genuine deploy
 * path a player would drive: a real pilot's mech, equipped with jericho, spawned via `spawnMech`,
 * activated via `resolveActivate`.
 *
 * Covers exactly what the entry test's inline-fixture tests already cover, but off a REAL spawned
 * combatant: deploy → recall → redeploy (the toggle).
 *
 * **Repair-restore is deliberately NOT mechanized on THIS entry (pack side).** Widening
 * Stabilize's Patch primary to ALSO restore a Destroyed section of any deployed object group the
 * actor owns is a reachable OVER-GRANT: it fires on ANY Patch by the deploying actor, and Patch's
 * `patch` primary heals the MECH's HP — it is not, under any RAW reading, "repairing the system".
 * `stabilize.ts` is therefore self-heal + spend-repair only, and the pinned-absent test below
 * guards against the over-grant's reintroduction. The missing "Repairing the system restores both
 * sections" affordance is recorded as an open demand (`repair_restores_deployed_sections`) on
 * `ms_pattern_a_jericho_deployable_cover` (`git show 4a83ea50:packs/core-rulebook/entries/systems/ms_pattern_a_jericho_deployable_cover/candidate.json`) — see its prose for the twist that
 * makes this a genuinely new primitive, not a reachable extension of Patch.
 *
 * The ENGINE half of that primitive does exist — a dedicated `repair_object_group` atom
 * (`atoms.ts`/`interpret.ts`, engine-tested in `effects/interpret.repairObjectGroup.test.ts`) that
 * spends a Repair, scoped to the group's own `near` actor, to restore every Destroyed section.
 * Still owed is the pack half: a third clause on jericho's entry invoking this atom,
 * its entry test, and the demand→mechanized coverage flip. The pinned-absent Stabilize-Patch test below
 * is unaffected — Patch itself was never widened.
 */
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { RequestActivate, RequestStabilize } from "@lancer-vtt/shared";
import { spawnMech } from "./spawn";
import { diceInputSource, resolveActivate, type EffectsConfig } from "./resolve";
import { resolveStabilize } from "./stabilize";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY } from "./effects/seed";
import { verifyEntryCarrier } from "./effects/entryReachability";

const GM = "gm";
const BLACKBEARD = "mf_blackbeard";
const ENTITY_ID = "ms_pattern_a_jericho_deployable_cover";

const compendium = new Compendium([...loadCoreCompendium().packs]);

// The authored toggle clause, as authored in the shipped entry — kept inline
// (not read off disk) per this file's own engine-layer convention (`limitedSystemChargeNamespace.test.ts`
// et al.: an engine test proves the ENGINE mechanism with an inline entry, never re-parses the
// pack artifact — that parity is the entry test's job).
const JERICHO_TOGGLE = {
  id: ENTITY_ID,
  effects: [
    {
      kind: "action" as const,
      activation: "quick" as const,
      effect: [
        {
          op: "if" as const,
          cond: { op: "object_group_deployed" as const, who: "self", groupId: "jericho_cover" },
          then: [{ op: "recall_object" as const, groupId: "jericho_cover" }],
          else: [
            {
              op: "deploy_object" as const,
              name: "Jericho Deployable Cover",
              sectionCount: 2,
              kind: "object" as const,
              armor: 0,
              objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" as const },
              groupId: "jericho_cover",
            },
          ],
        },
      ],
    },
  ],
};

function pilotWithJericho(): PilotData {
  return {
    id: "p1",
    callsign: "WALL",
    name: "Cover Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 2, eng: 1 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Wall Mech",
        frameId: BLACKBEARD,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [ENTITY_ID] }],
      },
    ],
    owner: "actor-1",
  };
}

function spawnedCarrier(): Combatant {
  const r = spawnMech({ combatantId: "A", pilotData: pilotWithJericho(), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn setup failed: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

/**
 * Directed placement: the deploy branch of the toggle
 * needs `sites` (two cells adjacent to A(0,0) and to each other); the recall branch ignores
 * them. Always supplying the same pair keeps every call site — deploy, recall, redeploy —
 * uniform, since `activate` is the single toggle both branches share.
 */
function activate(state: EncounterState) {
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: JERICHO_TOGGLE };
  const intent: RequestActivate = {
    type: "request_activate",
    actor: "A",
    action: ENTITY_ID,
    sites: [squareCell(1, 0), squareCell(1, 1)],
  };
  const effects: EffectsConfig = { overlay };
  return resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects });
}

function apply(state: EncounterState, r: ReturnType<typeof activate>): EncounterState {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return unwrap(applyEncounter(state, { type: "apply_resolved", actorId: GM, steps: r.steps, kind: "action" })).state;
}

describe("deployed_object_recall_and_repair_restore — REAL spawnMech reachability test", () => {
  test("a real pilot's mech, spawned via spawnMech with jericho equipped, carries it in base.equippedSystems — NOT pilotEffectIds", () => {
    const c = spawnedCarrier();
    expect(c.base.equippedSystems?.map((s) => s.id)).toEqual(expect.arrayContaining([ENTITY_ID]));
    expect(c.base.pilotEffectIds ?? []).not.toContain(ENTITY_ID);
    const state = arena(c);
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("end to end via the REAL deploy path: activate → deploy 2 sections; activate again → recall (despawn); activate again → redeploy fresh", () => {
    let state = arena(spawnedCarrier());

    const deployed = activate(state);
    if (deployed.kind !== "resolved") throw new Error("expected resolved");
    const spawned = deployed.steps.filter((s) => s.op === "spawn_object");
    expect(spawned).toHaveLength(2);
    state = apply(state, deployed);
    expect(Object.keys(state.combatants)).toHaveLength(3); // A + 2 sections

    const recalled = activate(state);
    if (recalled.kind !== "resolved") throw new Error("expected resolved");
    expect(recalled.steps.filter((s) => s.op === "despawn_object")).toHaveLength(2);
    expect(recalled.steps.filter((s) => s.op === "spawn_object")).toHaveLength(0);
    state = apply(state, recalled);
    expect(Object.keys(state.combatants)).toEqual(["A"]); // group freed

    const redeployed = activate(state);
    if (redeployed.kind !== "resolved") throw new Error("expected resolved");
    expect(redeployed.steps.filter((s) => s.op === "spawn_object")).toHaveLength(2);
    state = apply(state, redeployed);
    expect(Object.keys(state.combatants)).toHaveLength(3);
  });

  test("PINNED ABSENT: Stabilize Patch does NOT restore a Destroyed deployed section (the over-grant is gone)", () => {
    let state = arena(spawnedCarrier());
    state = apply(state, activate(state));
    const [sectionId] = Object.keys(state.combatants).filter((id) => id !== "A");
    expect(sectionId).toBeDefined();

    // Destroy the section (0 HP + the "Destroyed" marker — the same shape `tables.ts`'s
    // outright-destroy branch stamps).
    state = {
      ...state,
      combatants: {
        ...state.combatants,
        [sectionId!]: {
          ...state.combatants[sectionId!]!,
          current: { ...state.combatants[sectionId!]!.current, hp: 0 },
          statuses: [...state.combatants[sectionId!]!.statuses, { name: "Destroyed", expiry: { kind: "scene" } as const }],
        },
      },
    };
    expect(state.combatants[sectionId!]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);

    // The carrier itself is also below max HP so Patch's self-heal has something to do —
    // proving Patch still self-heals normally while genuinely NOT touching the section.
    state = { ...state, combatants: { ...state.combatants, A: { ...state.combatants.A!, current: { ...state.combatants.A!.current, hp: 1 } } } };

    const intent: RequestStabilize = { type: "request_stabilize", actor: "A", primary: "patch" };
    const resolved = resolveStabilize({ state, intent });
    if (resolved.kind !== "resolved") throw new Error("expected resolved");
    // Self-heal + repair spend still fire (Patch's pre-existing behavior, untouched).
    expect(resolved.steps).toContainEqual({ op: "resource_delta", target: "A", key: "repair_cap", delta: -1 });
    expect(resolved.steps.some((s) => s.op === "hp_delta" && s.target === "A")).toBe(true);
    // But NOTHING targets the destroyed section — the over-grant is gone.
    expect(resolved.steps.some((s) => s.op === "status_remove" && s.target === sectionId)).toBe(false);
    expect(resolved.steps.some((s) => s.op === "hp_delta" && s.target === sectionId)).toBe(false);

    const applied = unwrap(applyEncounter(state, resolved.command)).state;
    expect(applied.combatants[sectionId!]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(applied.combatants[sectionId!]!.current.hp).toBe(0);
  });
});
