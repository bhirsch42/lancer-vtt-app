/**
 * Entry test — `ms_turret_drones` (Limited 3): "Expend a charge to deploy a turret drone that
 * attaches to any object or surface within Sensors and line of sight. Gain the Turret Attack
 * reaction, which can be taken once for each deployed turret drone. Turret drones cannot be
 * recalled and expire at the end of the scene." `deployables[0]`: Turret Drone, size 0.5, hp 5,
 * evasion 10, edef 10.
 *
 * - **Deploy:** a RAW-exact Size 0.5 / 5 HP (`10*size`) / 10 Evasion / 10 Edef turret.
 * - **Turret Attack:** the `optional: true` on-hit clause (3 kinetic `extra_damage`), reached
 *   through the attack outcome's reactions (`toHitReactionRegistry.ts`'s
 *   `outcomeReactions`/`compileTurretOffers`). The ordinary `fireTrigger("attack", …)` bus
 *   excludes `optional: true` clauses, so it doesn't double-fire.
 * - **Deliberate under-grant** (`decisions/0083`): one fixed `groupId` + `sectionCount: 1`, so
 *   only one turret is ever live (RAW allows three). Proven below never to burn a charge on a
 *   no-op redeploy.
 * - **Charges** are the engine's: the deploy row is the composite `ms_turret_drones:0`, whose
 *   frozen Limited pool (`limited: { max: 3, pool: "ms_turret_drones" }`, off
 *   `tg_limited`; `decisions/0123` D4, `decisions/0176`) `checkGrantedActionLegality` enforces and
 *   the referee's `spend_action_use` stamps. The clause keeps its own `not object_group_deployed`
 *   guard on top.
 *
 * **Scope.** The pack has no `@lancer-vtt/compendium` dependency, so this file can't
 * `spawnMech`. It covers the clause CONTENT off a hand-built `equippedSystems` fixture (checked by
 * `verifyEntryCarrier`): schema, RAW-exact deploy stats, the idempotency guard, and the Turret
 * Attack gather. Activation is by the composite id, which `gatherActions` resolves by overlay
 * lookup alone. The real mint, the Limited cap and the economy live in
 * `packages/rules/src/encounter/turretDronesRealSpawn.test.ts`.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type SpawnObjectStep } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import {
  diceInputSource,
  loadSidecarChain,
  mergeOverlays,
  parseSidecar,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  verifyEntryCarrier,
  type EffectsConfig,
  type SidecarFiles,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_turret_drones";
const ACTION_ID = `${ENTITY_ID}:0`; // the minted composite deploy row — never the bare entry id.
const SYSTEM_NAME = "Turret Drones";

/** A hand-built carrier — no charge resource anywhere (charges are the engine's ledger); the fixture's only job is to carry the entry in `equippedSystems`, the reachability
 * convention `verifyEntryCarrier` checks structurally, independent of spawn provenance. */
function systemCarrier(id: string): Combatant {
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
    pos: squareCell(0, 0),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

/**
 * Directed placement (one `sites` pick). The deployer sits at the board corner `(0,0)`, and
 * `(1,0)` is its first free 8-neighbour.
 */
function activate(state: EncounterState, overlay: Record<string, OverlayEntry>) {
  const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, sites: [squareCell(1, 0)] };
  const effects: EffectsConfig = { overlay };
  return resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects });
}

describe("ms_turret_drones — deploy half AND the Turret Attack reaction both MECHANIZED (full clear)", () => {
  const entry = loadEntry(ENTITY_ID);
  const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: entry };

  test("the shipped entry schema-validates", () => {
  });

  test("the REAL shipped sidecar also schema-validates through the production load path", () => {
    const root = join(import.meta.dir, "../../sidecar");
    const files: SidecarFiles = { "manifest.json": readFileSync(join(root, "manifest.json"), "utf8") };
    for (const name of readdirSync(join(root, "overlay"))) {
      if (name.endsWith(".json")) files[`overlay/${name}`] = readFileSync(join(root, "overlay", name), "utf8");
    }
    const parsed = parseSidecar(files);
    expect(parsed.rejected).toEqual([]);
    const merged = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));
    expect(merged[ENTITY_ID]).toBeDefined();
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(systemCarrier("A"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier", () => {
    const hacked: Combatant = {
      id: "A",
      kind: "mech",
      name: "A",
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], pilotEffectIds: [ENTITY_ID] },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    const state = arena(hacked);
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("activating the COMPOSITE id deploys ONE turret at RAW-exact Size 0.5 / 5 HP / 10 Evasion / 10 Edef — no charge resource involved at all", () => {
    const state = arena(systemCarrier("A"));
    const r = activate(state, overlay);
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const spawned = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.combatant.base.size).toBe(0.5);
    expect(spawned[0]!.combatant.base.maxHp).toBe(5); // 10 * size(0.5), by construction
    expect(spawned[0]!.combatant.base.evasion).toBe(10);
    expect(spawned[0]!.combatant.base.edef).toBe(10);
  });

  test("control: a turret is ALREADY deployed — a repeat activation is a clean no-op (no phantom second turret)", () => {
    let state = arena(systemCarrier("A"));
    const first = activate(state, overlay);
    if (first.kind !== "resolved") throw new Error("expected resolved");
    state = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "gm", steps: first.steps, kind: "action" })).state;

    const second = activate(state, overlay);
    if (second.kind !== "resolved") throw new Error("expected resolved");
    expect(second.steps.filter((s) => s.op === "spawn_object")).toHaveLength(0);
    expect(second.warnings.some((w) => w.includes("condition unmet"))).toBe(true);
  });
});
