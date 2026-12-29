/**
 * Entry test — `npcf_trample_cataphract` (Cataphract, Trait), Core p.297.
 *
 * `backend/src/npcFeatureTrampleSweep.integration.test.ts` proves the fire mechanism (marker grant
 * + sweep trigger + engine-side turn cap) against a test-local clause with a literal `2` kinetic.
 * This entry test proves the SHIPPED clause, including the `{tier:[2,3,4]}` binding, end to end
 * against a REAL Cataphract spawned from the purchased v3 fixture.
 *
 * **Rules-tier, off `backend`.** Driven through the real `refereeCommand`/`refereeMove` entry
 * points (`packages/rules/src/encounter/referee/*`) rather than a live `EncounterRoom` — both
 * are pure `packages/rules` functions returning a `RefereePlan` whose `entries` record EVERY
 * applied command (including `trampleInto`'s own non-primary follow-up), so the sweep's damage
 * is readable directly off `plan.entries` without the wire-broadcast limitation a backend
 * integration test has (`resolution.steps` is empty for a non-primary entry). Mirrors `packages/rules/src/encounter/bulldoze.test.ts`'s own
 * `refereeMove`-driven shape.
 *
 * **Real carrier, not an injection.** `npcf_trample_cataphract` is `type: "Trait"` in the
 * purchased v3 fixture, so a real `spawnNpc`'d Cataphract carries it in
 * `base.npcFeatureEffectIds` — verified directly below.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  freshActivation,
  squareCell,
  type Cell,
  type Combatant,
  type DamageStep,
  type EncounterCommand,
  type EncounterState,
} from "@lancer-vtt/domain";
import {
  refereeCommand,
  refereeMove,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  type NpcClassBlock,
  type RefereeCommandCtx,
  type RefereeMoveCtx,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_trample_cataphract";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const ACTOR = "gm";

/** Spawn a REAL Cataphract off the purchased v3 fixture, at the given tier (default 1). */
function spawnRealCataphract(combatantId: string, tier: 1 | 2 | 3 = 1): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cataphractClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cataphractClass) throw new Error("npcc_cataphract not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: cataphractClass, tier, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_cataphract: ${r.error}`);
  return r.value;
}

/** A bystander mech with armor 1 — nonzero so the tier-1/tier-2 arithmetic below shows both the raw {tier} value AND the mitigated final. */
function bystander(id: string, pos: Cell): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 1, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function squareArena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  s = { ...s, mapRadius: 20 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

/** Every `DamageStep` recorded in a `RefereePlan`'s applied commands, walking `batch` commands too. */
function damageSteps(commands: EncounterCommand[]): DamageStep[] {
  const out: DamageStep[] = [];
  for (const c of commands) {
    if (c.type === "apply_resolved") out.push(...c.steps.filter((s): s is DamageStep => s.op === "damage"));
    if (c.type === "batch") out.push(...damageSteps(c.commands));
  }
  return out;
}

function cmdCtx(overlay = SEED_OVERLAY): RefereeCommandCtx {
  return { actorId: ACTOR, dice: scriptedDiceSource([]), overlay };
}
function moveCtx(overlay = SEED_OVERLAY): RefereeMoveCtx {
  return { actorId: ACTOR, dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] };
}

/** Flip to the npc side, then activate `combatantId` — the real turn-start firing chain (`driveActivation`), not the bare domain reducer. */
function activateNpcTurn(state: EncounterState, combatantId: string, overlay = SEED_OVERLAY): EncounterState {
  const flipped = unwrap(applyEncounter(state, { type: "set_activation", actorId: ACTOR, activation: freshActivation("npc") })).state;
  const plan = refereeCommand(flipped, { type: "activate_unit", actorId: ACTOR, combatantId }, cmdCtx(overlay));
  expect(plan.rejection).toBeUndefined();
  return plan.finalState;
}

describe("npcf_trample_cataphract — turn-start Trampling grant + {tier}-scaled sweep hit", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay schema-validates as two clauses: a turn-start marker grant + an on:\"trample\" tier-scaled kinetic hit", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "start_turn",
          condition: { op: "not", pred: { op: "has_status", who: "self", status: "Trampling" } },
          effect: [{ op: "add_status", status: "Trampling", target: "self", until: { kind: "until_removed" } }],
        },
        {
          kind: "triggered",
          on: "trample",
          effect: [{ op: "damage", amount: { tier: [2, 3, 4] }, dtype: "kinetic", target: "target" }],
        },
      ],
    });
  });

  test("reachability: a REAL spawned Cataphract carries the feature in base.npcFeatureEffectIds (Gap A, Trait-typed)", () => {
    const cataphract = spawnRealCataphract("prince");
    expect(cataphract.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(cataphract.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).not.toBe(true);
  });

  test("turn start grants Trampling; a driven move through an occupied cell deals the tier-1 amount ONCE (after armor), ends beyond, no knockback, terrain untouched — then a second pass the SAME turn deals nothing", () => {
    const cataphract = { ...spawnRealCataphract("prince", 1), pos: squareCell(0, 0) };
    const victim = bystander("victim", squareCell(2, 0));
    const s0 = squareArena(cataphract, victim);
    const terrainBefore = s0.terrain;
    const edgesBefore = s0.edges;

    const activated = activateNpcTurn(s0, "prince", overlay);
    expect(activated.combatants["prince"]!.statuses.some((st) => st.name === "Trampling")).toBe(true);

    // Speed 8 budget: (0,0) -> (4,0) costs 4, crossing victim's cell at (2,0).
    const plan1 = refereeMove(activated, { type: "request_move", combatantId: "prince", to: squareCell(4, 0), path: [0, 1, 2, 3, 4].map((x) => squareCell(x, 0)) }, moveCtx(overlay));
    expect(plan1.rejection).toBeUndefined();
    expect(plan1.needsDecision).toBeUndefined();
    const after1 = plan1.finalState;

    expect(after1.combatants["prince"]!.pos).toEqual(squareCell(4, 0)); // ended BEYOND the crossed cell.
    // Arithmetic: tier 1 -> {tier:[2,3,4]}[0] = 2 kinetic, armor 1 -> mitigate: max(0, 2-1) = 1.
    expect(after1.combatants["victim"]!.current.hp).toBe(20 - 1);
    expect(after1.combatants["victim"]!.pos).toEqual(squareCell(2, 0)); // no knockback.
    expect(after1.terrain).toEqual(terrainBefore); // Trample has no terrain-erasure exemption, unlike bulldoze.
    expect(after1.edges).toEqual(edgesBefore);

    const hits1 = damageSteps(plan1.entries.map((e) => e.command));
    expect(hits1).toHaveLength(1);
    expect(hits1[0]).toMatchObject({ dtype: "kinetic", preMitigation: 2, armor: 1, resisted: false, final: 1 });

    // Second move, SAME turn, within the remaining budget (8 - 4 = 4): back across victim's cell.
    // RAW "1/turn" (the engine-side TRAMPLE_SWEEP_RESOURCE cap) — must deal NOTHING.
    const plan2 = refereeMove(after1, { type: "request_move", combatantId: "prince", to: squareCell(0, 0), path: [4, 3, 2, 1, 0].map((x) => squareCell(x, 0)) }, moveCtx(overlay));
    expect(plan2.rejection).toBeUndefined();
    const after2 = plan2.finalState;
    expect(after2.combatants["prince"]!.pos).toEqual(squareCell(0, 0));
    expect(after2.combatants["victim"]!.current.hp).toBe(20 - 1); // unchanged — the second sweep this turn dealt nothing.
    expect(damageSteps(plan2.entries.map((e) => e.command))).toHaveLength(0);
  });

  test("the SAME class re-spawned at tier 2 deals 3 (pre-armor) — the {tier} proof", () => {
    const cataphract = { ...spawnRealCataphract("prince-t2", 2), pos: squareCell(0, 0) };
    const victim = bystander("victim-t2", squareCell(2, 0));
    const s0 = squareArena(cataphract, victim);
    const activated = activateNpcTurn(s0, "prince-t2", overlay);

    const plan = refereeMove(activated, { type: "request_move", combatantId: "prince-t2", to: squareCell(4, 0), path: [0, 1, 2, 3, 4].map((x) => squareCell(x, 0)) }, moveCtx(overlay));
    expect(plan.rejection).toBeUndefined();

    const hits = damageSteps(plan.entries.map((e) => e.command));
    expect(hits).toHaveLength(1);
    // {tier:[2,3,4]}[1] = 3 — the tier-2 value, BEFORE the victim's own armor (1) is subtracted.
    expect(hits[0]!.preMitigation).toBe(3);
    expect(hits[0]!.final).toBe(2); // max(0, 3 - 1).
  });

  test("control: stopping IN an occupied cell is still rejected — Trampling only grants passing THROUGH, never landing on", () => {
    const cataphract = { ...spawnRealCataphract("prince-stop", 1), pos: squareCell(0, 0) };
    const victim = bystander("victim-stop", squareCell(2, 0));
    const s0 = squareArena(cataphract, victim);
    const activated = activateNpcTurn(s0, "prince-stop", overlay);

    const plan = refereeMove(activated, { type: "request_move", combatantId: "prince-stop", to: squareCell(2, 0) }, moveCtx(overlay));
    expect(plan.rejection).toBeDefined();
  });

  test("control: without the entry in the overlay, turn start grants no Trampling and the same crossing move is illegal (no damage, no pass-through)", () => {
    const cataphract = { ...spawnRealCataphract("prince-control", 1), pos: squareCell(0, 0) };
    const victim = bystander("victim-control", squareCell(2, 0));
    const s0 = squareArena(cataphract, victim);

    const activated = activateNpcTurn(s0, "prince-control", SEED_OVERLAY);
    expect(activated.combatants["prince-control"]!.statuses.some((st) => st.name === "Trampling")).toBe(false);

    // Without Trampling, a same-size hostile occupant is BLOCKED for `classifyOccupant`'s
    // default tier (not `noStop`) — the router either finds a longer path around it or the
    // move is illegal outright; either way nothing ever crosses THROUGH victim-control's cell,
    // so no trample hit can fire.
    const plan = refereeMove(activated, { type: "request_move", combatantId: "prince-control", to: squareCell(4, 0) }, moveCtx(SEED_OVERLAY));
    expect(damageSteps(plan.entries.map((e) => e.command))).toHaveLength(0);
    expect(plan.finalState.combatants["victim-control"]!.current.hp).toBe(20);
  });
});
