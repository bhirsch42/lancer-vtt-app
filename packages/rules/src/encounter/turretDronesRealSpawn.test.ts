/**
 * The REAL-spawn reachability test for
 * `ms_turret_drones` (GMS, `tg_limited` val 3). Lives here (an engine-layer test), NOT in the
 * pack's own `packs/core-rulebook/entries/systems/turret-drones.test.ts`, for the
 * SAME reason `limitedSystemChargeNamespace.test.ts` does: proving reachability off a REAL
 * `spawnMech` against a REAL `Compendium` needs `@lancer-vtt/compendium`, and
 * `packs/core-rulebook`'s own `package.json` deliberately does NOT depend on it (verified:
 * importing `loadCoreCompendium` from a pack entry test fails to resolve at test time).
 * The pack's own entry test stays scoped to the entry's clause CONTENT (schema/demands/RAW stats/
 * idempotency/reaction-gather) via a hand-built `equippedSystems` fixture — no compendium
 * needed there, since `gatherActions` resolves a clause by overlay lookup alone (bare-id
 * fallback + `:N` indexing), never by consulting `base.affordances`.
 *
 * **The defect this proves fixed:** a real `spawnMech` carrier never writes a bare
 * `ms_turret_drones` resource key, so a deploy clause gated on one silently no-ops at a real
 * table even though the engine mints a perfectly good composite action id + Limited-charge cap
 * for it. The clause is authored onto that engine ledger instead; this file is the "does a REAL
 * mech actually deploy" witness.
 *
 * **Every fixture below is a REAL `spawnMech` carrier** —
 * (`loadCoreCompendium` + an Everest with `loadout.systems: ["ms_turret_drones"]`), activating
 * the minted COMPOSITE id `ms_turret_drones:0`, resolved against the REAL merged sidecar
 * overlay (the production `parseSidecar → loadSidecarChain → mergeOverlays` path,
 * `deployablesSurfacing.test.ts`'s merged-overlay convention) — never a hand-built `base`, never a
 * `systemCarrier(...)`-style hand-injection of the retired bare charge key. The one legitimate
 * hand-seed left is the wall-assertion test, which seeds the engine's own CONSUMED count
 * (`affordanceState["ms_turret_drones"].uses`, the POOLED slot) directly — seeding the *available* bare key is the hack this
 * project removes; seeding the *consumed* key to test exhaustion is the engine's own ledger
 * and is explicitly sanctioned.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { grantedAffordanceKeys, findAffordance,
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type PilotData,
  type SpawnObjectStep,
} from "@lancer-vtt/domain";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { spawnMech } from "./spawn";
import { diceInputSource, resolveActivate } from "./resolve";
import { checkGrantedActionLegality } from "./economy";
import { scriptedDiceSource } from "../dice";
import { loadSidecarChain, mergeOverlays, NeedsDecisionSignal, parseSidecar, SEED_OVERLAY, type LoadedOverlay, type SidecarFiles } from "./effects";
import { TO_HIT_ACCEPT_OPTION, type ToHitReactionContext } from "./toHitReactionRegistry";
import { consultOutcome, consultReactions } from "./outcomeListeners.testing";

const ENTITY_ID = "ms_turret_drones";
const ACTION_ID = `${ENTITY_ID}:0`;
const EVEREST = "mf_standard_pattern_i_everest";

const compendium = loadCoreCompendium();

/** The REAL client/server merged overlay — `SEED_OVERLAY` + the shipped `core-rulebook`
 * sidecar, read off disk exactly as `deployablesSurfacing.test.ts`'s merged-overlay block does. */
function realOverlay(): LoadedOverlay {
  const root = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar");
  const files: SidecarFiles = { "manifest.json": readFileSync(join(root, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(root, "overlay"))) {
    if (name.endsWith(".json")) files[`overlay/${name}`] = readFileSync(join(root, "overlay", name), "utf8");
  }
  return mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(files)]));
}

function pilotWithTurret(): PilotData {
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
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [ENTITY_ID] }],
      },
    ],
    owner: "actor-1",
  };
}

/** The REAL spawn carrier — `uses` optionally seeds `current.affordanceState` post-spawn; the only
 * sanctioned use is seeding the engine's own CONSUMED count under the cap's pooled ledger key. */
function turretCarrier(id: string, uses?: Record<string, number>): Combatant {
  const spawned = unwrap(spawnMech({ combatantId: id, pilotData: pilotWithTurret(), mechIdx: 0, compendium }));
  if (!uses) return spawned;
  const affordanceState = Object.fromEntries(Object.entries(uses).map(([k, n]) => [k, { uses: n }]));
  return { ...spawned, current: { ...spawned.current, affordanceState } };
}

/** The FIRST combatant always lands at (0,0) (`spawnMech` freezes `pos: null` — unplaced —
 * and the deploy's site check needs a real position to validate the adjacent `(1,0)`
 * placement against) — mirrors `deployablesSurfacing.test.ts`'s own `arena` convention. Later
 * combatants keep their own `pos`. */
function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  cs.forEach((c, i) => {
    const combatant = i === 0 && c.pos == null ? { ...c, pos: squareCell(0, 0) } : c;
    state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant })).state;
  });
  return state;
}

function unitAt(args: { id: string; x: number; y: number; allegiance?: Combatant["base"]["allegiance"] }): Combatant {
  const { id, x, y, allegiance = "pc" } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance, maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

function activate(state: EncounterState, overlay: LoadedOverlay) {
  const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, sites: [squareCell(1, 0)] };
  return resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } });
}

describe("ms_turret_drones — REAL spawnMech reachability (turret-drones-deploy-gate D1/D4)", () => {
  const overlay = realOverlay();

  test("mint: a real spawn mints the composite deploy id and freezes the engine's own Limited-charge cap (decisions/0123 D4)", () => {
    const c = turretCarrier("A");
    expect(grantedAffordanceKeys(c.base.affordances)).toContain(ACTION_ID);
    expect(findAffordance(c.base.affordances, ACTION_ID)?.limited).toEqual({ max: 3, pool: ENTITY_ID });
    // The retired bare key is never written by a real spawn — pristine == absent, never seeded.
    expect(c.current.resources?.[ENTITY_ID]).toBeUndefined();
  });

  test("the FIX, witnessed: activating the composite id on a REAL mech now actually deploys (pre-fix this resolved with ZERO spawn_object steps and a 'condition unmet' warning)", () => {
    const state = arena(turretCarrier("A"));
    const r = activate(state, overlay);
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const spawned = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.combatant.base.size).toBe(0.5);
    expect(spawned[0]!.combatant.base.maxHp).toBe(5); // 10 * size(0.5), by construction
    expect(spawned[0]!.combatant.base.evasion).toBe(10);
    expect(spawned[0]!.combatant.base.edef).toBe(10);
    expect(r.warnings.some((w) => w.includes("condition unmet"))).toBe(false);
  });

  test("control: a turret is ALREADY deployed — a repeat activation is a clean no-op (condition unmet, zero steps — no phantom second turret)", () => {
    let state = arena(turretCarrier("A"));
    const first = activate(state, overlay);
    if (first.kind !== "resolved") throw new Error("expected resolved");
    state = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "gm", steps: first.steps, kind: "action" })).state;

    const second = activate(state, overlay);
    if (second.kind !== "resolved") throw new Error("expected resolved");
    expect(second.steps.filter((s) => s.op === "spawn_object")).toHaveLength(0);
    expect(second.warnings.some((w) => w.includes("condition unmet"))).toBe(true);
  });

  test("wall: checkGrantedActionLegality is OPEN on a fresh real spawn (nothing consumed yet)", () => {
    const state = arena(turretCarrier("A"));
    expect(checkGrantedActionLegality({ state, actor: "A", action: ACTION_ID })).toEqual({ ok: true, value: undefined });
  });

  test("wall: checkGrantedActionLegality REJECTS once the engine's own CONSUMED count (the pooled ledger slot ms_turret_drones) reads 3 — the sanctioned D4 hand-seed", () => {
    const state = arena(turretCarrier("A", { [ENTITY_ID]: 3 }));
    const v = checkGrantedActionLegality({ state, actor: "A", action: ACTION_ID });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("already spent");
  });

  // ── The Turret Attack reaction reachability test, on the real-spawn carrier: proves the
  // attack outcome's reactions off a genuine `spawnMech` deployer. ──────────────────────────
  test("reachability: deploy the drone via the REAL action clause off a REAL mech, then an ally's hit compiles a live offer off the REAL triggered clause — accepting deals 3 Kinetic to the ally's target", () => {
    const state0 = arena(
      { ...turretCarrier("A"), pos: squareCell(0, 0) },
      unitAt({ id: "ALLY", x: 4, y: 0 }),
      unitAt({ id: "ENEMY", x: 10, y: 0, allegiance: "npc" }),
    );

    const deployed = activate(state0, overlay);
    if (deployed.kind !== "resolved") throw new Error(`expected resolved, got ${deployed.kind}`);
    const spawnStep = deployed.steps.find((s): s is SpawnObjectStep => s.op === "spawn_object");
    if (!spawnStep) throw new Error("expected the deploy to spawn a drone");
    let state = unwrap(applyEncounter(state0, { type: "apply_resolved", actorId: "gm", steps: deployed.steps, kind: "action" })).state;
    expect(spawnStep.combatant.id).toBe("A:turret_drones:0");

    state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "ALLY" })).state;

    const reactionCtx: ToHitReactionContext = {
      state,
      attacker: state.combatants["ALLY"]!,
      target: state.combatants["ENEMY"]!,
      isHit: true,
      isCrit: false,
      choices: undefined,
      interactive: true,
      dice: scriptedDiceSource([]),
      overlay,
    };
    let caught: unknown;
    try {
      consultOutcome(reactionCtx);
    } catch (e) {
      caught = e;
    }
    if (!(caught instanceof NeedsDecisionSignal)) throw new Error(`expected NeedsDecisionSignal, got ${String(caught)}`);
    expect(caught.who).toBe("A");

    const outcome = consultOutcome({ ...reactionCtx, interactive: false, choices: { [caught.promptId]: TO_HIT_ACCEPT_OPTION } });
    expect(outcome.steps).toEqual([
      { op: "damage", dtype: "kinetic", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "ENEMY" },
      { op: "hp_delta", target: "ENEMY", delta: -3 },
    ]);
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "A", name: "turret_attack" }]);
  });
});
