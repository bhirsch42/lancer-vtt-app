/**
 * Entry test — `npcf_tear_down_witch` (Witch, System, Quick Tech, +2/+4/+6, +1 Accuracy), Core p.320.
 *
 * RAW: "[rules text omitted]
 * ."
 *
 * The feature's compendium action carries a TOP-LEVEL `attack: "tech"`, so its granted row routes
 * `"attack"`, `spawnNpc` freezes the tech-attack fact, and the shipped entry is a hit-gated `onHit`
 * clause (see the entry's doc comment). This test drives the real `resolve()` of that
 * `request_attack{tech:true}`.
 *
 * Everything here is real: a Witch spawned off the purchased v3 fixture, the SHIPPED sidecar entry
 * (`loadEntry`), a real `resolve`, a real `applyEncounter`, and the real duration bus. The delayed
 * 4 Heat is asserted ABSENT, so the gap sits exactly where the doc comment says it does.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import type { Combatant, EncounterState, HeatDeltaStep, StatusAddStep, StatusRemoveStep } from "@lancer-vtt/domain";
import { applyEncounter, grantedAffordanceKeys, squareCell } from "@lancer-vtt/domain";
import {
  diceInputSource,
  enumerateActions,
  statusCleanupSteps,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type OverlayEntry,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_tear_down_witch";
const MARKER = "Tear Down";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const V3_PACK = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const COMPENDIUM = new Compendium([V3_PACK]);

/** Spawn a REAL Witch off the purchased v3 fixture at the given tier — never a synthetic stand-in. */
function spawnRealWitch(combatantId: string, tier: 1 | 2 | 3): Combatant {
  const witchClass = (V3_PACK.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_witch");
  if (!witchClass) throw new Error("npcc_witch not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: witchClass, tier, compendium: COMPENDIUM });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_witch: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

/**
 * Tear Down against the `pc` victim as the tech attack its row fires — the real `resolve()` of
 * `request_attack{tech:true, weapon:"npcf_tear_down_witch:0"}`. `dice`: the d20, then the +1
 * Accuracy d6.
 */
function tearDown(state: EncounterState, overlay: Record<string, OverlayEntry>, dice: number[] = [15, 1]): Resolved {
  const intent: RequestAttack = { type: "request_attack", attacker: "witch", target: { kind: "unit", id: "pc" }, weapon: `${ENTITY_ID}:0`, tech: true, accuracy: 0 };
  return resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), effects: { overlay } }));
}

/** A mech target with a real heat track (the GMS-ish default: 6 heat cap, 0 heat carried). */
function victim(id: string): Combatant {
  return combatant(id, { pos: squareCell(4, 0) });
}

describe("npcf_tear_down_witch — the Quick Tech lands tier-scaled Heat + a marker that expires at the Witch's next turn start", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as ONE hit-gated clause on this feature's own tech attack: tier-scaled Heat, the marker, and the GM advisory", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, actionId: `${ENTITY_ID}:0` },
          effect: [
            { op: "add_heat", amount: { tier: [1, 2, 3] }, target: "target" },
            { op: "add_status", status: MARKER, target: "target", until: { kind: "turn", edge: "start", who: "source" } },
            { op: "advisory", message: expect.any(String) },
          ],
        },
      ],
    });
  });

  test("the advisory names the un-automated delayed 4 Heat and its demand", () => {
    const clause = shipped.effects[0]!;
    if (clause.kind !== "triggered") throw new Error("clause 0 is not a triggered clause");
    const advisory = clause.effect.find((a) => a.op === "advisory");
    expect(advisory).toBeDefined();
    const message = (advisory as { message: string }).message;
    expect(message).toContain("4 Heat");
    expect(message).toContain("start of the Witch's NEXT turn");
    expect(message).toContain("delayed_effect_at_source_turn_edge");
  });

  test("the bar row: the real Witch's Tear Down row routes 'attack', targets one unit, and reads resolvable:true now that the on-hit body is authored", () => {
    const witch = spawnRealWitch("witch", 1);
    const row = enumerateActions({ combatant: witch, compendium: COMPENDIUM, overlay }).find((d) => d.id === `${ENTITY_ID}:0`);
    expect(row).toMatchObject({ source: "granted", route: "attack", targeting: "single", resolvable: true });
  });

  test("reachability: a real Witch carries the feature in base.npcFeatureEffectIds (Tech-typed — never equippedSystems, the double-gather exclusion), and verifyEntryCarrier ACCEPTS it", () => {
    const witch = spawnRealWitch("witch", 1);
    expect(witch.base.npcFeatureEffectIds ?? []).toContain(ENTITY_ID);
    expect(witch.base.equippedSystems?.some((s) => s.id === ENTITY_ID) ?? false).toBe(false);
    // The composite id the granted row enumerates under — `gatherActions`' bare-id fallback is what
    // binds `npcf_tear_down_witch:0` to this entry's clause index 0.
    expect(grantedAffordanceKeys(witch.base.affordances)).toContain(`${ENTITY_ID}:0`);
    const verdict = verifyEntryCarrier({ state: arena(witch), combatantId: "witch", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("tech-attack freeze: the Witch's Tear Down action carries the feature's printed +2/+4/+6 and +1 Accuracy, so request_attack admits it", () => {
    expect(spawnRealWitch("witch", 1).base.techAttackActions?.[`${ENTITY_ID}:0`]).toEqual({ activation: "quick_tech", attackBonus: 2, accuracy: 1 });
    expect(spawnRealWitch("witch", 3).base.techAttackActions?.[`${ENTITY_ID}:0`]).toEqual({ activation: "quick_tech", attackBonus: 6, accuracy: 1 });
  });

  test("no recharge: the fixture carries no tg_recharge, so the frozen affordance record has none — Tear Down fires every turn", () => {
    const witch = spawnRealWitch("witch", 1);
    const record = (witch.base.affordances ?? []).find((a) => a.key === `${ENTITY_ID}:0`);
    expect(record).toBeDefined();
    expect(record!.recharge).toBeUndefined();
    // Contrast with the Witch's OWN sibling feature that IS recharge-tagged (Blind, tg_recharge 4)
    // — proving the absence above is a real read of this feature's tags, not a spawn that froze
    // no recharge for anything.
    const blind = (witch.base.affordances ?? []).find((a) => a.key === "npcf_blind_witch:0");
    expect(blind?.recharge).toBe(4);
  });

  test("negative control: a fresh target carries no heat and no marker before the attack", () => {
    const target = victim("pc");
    expect(target.current.heat).toBe(0);
    expect(target.statuses).toEqual([]);
  });

  test("a HIT from a real Tier-1 Witch lands 1 Heat on the TARGET plus the marker, sourced to the Witch", () => {
    const witch = spawnRealWitch("witch", 1);
    const state = arena(witch, victim("pc"));
    const r = tearDown(state, overlay);
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit" });

    const heats = r.steps.filter((s): s is HeatDeltaStep => s.op === "heat_delta");
    expect(heats).toHaveLength(1);
    expect(heats[0]!.target).toBe("pc");
    expect(heats[0]!.delta).toBe(1); // { tier: [1,2,3] } read off the WITCH's frozen tier

    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds).toHaveLength(1);
    expect(adds[0]!.status).toBe(MARKER);
    expect(adds[0]!.target).toBe("pc");
    expect(adds[0]!.expiry).toEqual({ kind: "turn", edge: "start", who: "source" });

    // The advisory is a warning, never a step — the "loud, not silent" GM-adjudication channel.
    expect(r.warnings.some((w) => w.startsWith("TEAR DOWN"))).toBe(true);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.pc!.current.heat).toBe(1);
    expect(applied.combatants.witch!.current.heat ?? 0).toBe(0); // the heat rides the TARGET, never the Witch
    const inst = applied.combatants.pc!.statuses.find((s) => s.name === MARKER);
    expect(inst).toBeDefined();
    expect(inst!.source).toBe("witch"); // auto-derived from the acting combatant — what the source-keyed expiry reads
    expect(applied.combatants.witch!.statuses).toEqual([]);
  });

  test("a MISS lands nothing: d20 1 + 2 + Accuracy 1 = 4 vs E-Defense 8 — the Heat is hit-gated", () => {
    const witch = spawnRealWitch("witch", 1);
    const r = tearDown(arena(witch, victim("pc")), overlay, [1, 1]);
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(r.steps.some((s) => s.op === "heat_delta" || s.op === "status_add")).toBe(false);
  });

  test("TIER SCALING reads the WITCH's own frozen tier, not the target's: a real Tier-3 Witch lands 3 Heat", () => {
    const witch = spawnRealWitch("witch", 3);
    expect(witch.tier).toBe(3);
    const state = arena(witch, victim("pc"));
    const r = tearDown(state, overlay);
    const heats = r.steps.filter((s): s is HeatDeltaStep => s.op === "heat_delta");
    expect(heats).toHaveLength(1);
    expect(heats[0]!.delta).toBe(3);
    // No "no frozen NPC tier" advisory — the magnitude resolved off a real tier, not the T1 fallback.
    expect(r.warnings.some((w) => w.includes("no frozen NPC tier"))).toBe(false);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.pc!.current.heat).toBe(3);
  });

  test("EXPIRY: the marker comes off at the start of the WITCH's next turn — not the target's, and not at a turn end", () => {
    const witch = spawnRealWitch("witch", 1);
    const before = arena(witch, victim("pc"));
    const after = unwrap(applyEncounter(before, tearDown(before, overlay).command)).state;
    expect(after.combatants.pc!.statuses.map((s) => s.name)).toEqual([MARKER]);

    // Wrong actor: the TARGET's turn starting does nothing — this expiry is source-keyed.
    expect(statusCleanupSteps(after, { kind: "turn_start", combatant: "pc", turnOrdinal: 1 })).toHaveLength(0);
    // Wrong edge: the Witch's turn ENDING is one edge too early.
    expect(statusCleanupSteps(after, { kind: "turn_end", combatant: "witch", turnOrdinal: 1 })).toHaveLength(0);

    // The real moment: the start of the Witch's genuinely-next turn (`turnOrdinal: 1` — the
    // instance was stamped `appliedTurn: 0`, and the bus skips the coinciding ordinal).
    const removed = statusCleanupSteps(after, { kind: "turn_start", combatant: "witch", turnOrdinal: 1 });
    expect(removed).toHaveLength(1);
    expect((removed[0] as StatusRemoveStep).status).toBe(MARKER);
    expect((removed[0] as StatusRemoveStep).target).toBe("pc");
  });

  test("HONEST GAP, proven absent: the expiry emits NO second 4-Heat tick — the delayed half is GM-applied, not silently faked", () => {
    const witch = spawnRealWitch("witch", 1);
    const before = arena(witch, victim("pc"));
    const after = unwrap(applyEncounter(before, tearDown(before, overlay).command)).state;
    const removed = statusCleanupSteps(after, { kind: "turn_start", combatant: "witch", turnOrdinal: 1 });
    // The duration bus emits removals only — no heat rides it, by construction.
    expect(removed.every((s) => s.op === "status_remove")).toBe(true);
    const expired = unwrap(applyEncounter(after, { type: "apply_resolved", actorId: "authority", steps: removed, kind: "status_expiry" })).state;
    expect(expired.combatants.pc!.current.heat).toBe(1); // still just the immediate tick — never 1 + 4
    expect(expired.combatants.pc!.statuses).toEqual([]);
  });

  test("one Quick Tech, one payment: with no action-kind clause, request_activate on the row's id is refused rather than charging a second action", () => {
    const witch = spawnRealWitch("witch", 1);
    const state = arena(witch, victim("pc"));
    const intent: RequestActivate = { type: "request_activate", actor: "witch", action: `${ENTITY_ID}:0`, target: "pc" };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    ).toThrow(/has no overlay action/);
  });

  test("control: without the entry in the overlay, the same hit lands no Heat and no marker — the compendium action's own damage/add_special data does nothing on its own", () => {
    const witch = spawnRealWitch("witch", 1);
    const r = tearDown(arena(witch, victim("pc")), SEED_OVERLAY);
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit" });
    expect(r.steps.some((s) => s.op === "heat_delta" || s.op === "status_add")).toBe(false);
  });
});
