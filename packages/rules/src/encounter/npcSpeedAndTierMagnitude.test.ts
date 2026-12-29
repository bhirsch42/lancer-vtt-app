/**
 * `StatScaledAmount.stat: "speed"` (`npc-features-fielded-roster` Phase 3.3) and
 * `TierScaledAmount` (Phase 3.4, demand (d)) — the two `MagnitudeValue` widenings that close
 * "Tier notation has no overlay binding source" (the tracker's Inventory amendment).
 *
 * Both resolve at INTERPRET time off the referenced combatant's own frozen state
 * (`base.speed` / `Combatant.tier`) — never a hand-authored per-tier literal. Proven over a
 * REAL Cataphract spawned off the purchased v3 fixture (speed 8 at every tier, maxHp
 * 15/17/20 at tier 1/2/3 — confirmed by a throwaway probe script, not assumed) alongside a
 * hand-built mech (no frozen tier) as the control/degrade case.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, hexCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { interpretEffect, loadOverlay, SEED_OVERLAY, type EffectContext } from "./effects";
import { diceInputSource, resolveActivate } from "./resolve";
import { spawnNpc, type NpcClassBlock } from "./spawn";

const ACTOR = "gm";
const FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");
const V3_LCP = join(FIXTURES, "lancer-npc-data-v3.lcp");
const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const cataphractClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract")!;

/** A real Cataphract spawned off the purchased v3 fixture — speed 8 at every tier (confirmed by probe). */
function spawnRealCataphract(combatantId: string, tier: 1 | 2 | 3): Combatant {
  const r = spawnNpc({ combatantId, npcClass: cataphractClass, tier, compendium: v3 });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_cataphract: ${r.error}`);
  return r.value;
}

/** A hand-built mech with NO frozen `tier` — the "no frozen NPC tier" degrade control for both magnitude forms. */
function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 5, size: 1, ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function placed(c: Combatant, pos: Combatant["pos"]): Combatant {
  return { ...c, pos };
}

function hexArena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

// ── Phase 3.3 — StatScaledAmount gains "speed" ──────────────────────────────────────────

describe("move_self_toward_target { dist: { stat: \"speed\" } } — walks exactly the mover's frozen Speed (Phase 3.3)", () => {
  test("a real spawned fixture Cataphract (Speed 8) walks exactly 8 cells toward a distant target", () => {
    const cataphract = spawnRealCataphract("cataphract-1", 1);
    expect(cataphract.base.speed).toBe(8); // non-vacuity: the fixture value this test depends on
    const state = hexArena(placed(cataphract, hexCell(0, 0, 0)), placed(mech("target"), hexCell(10, 0, -10)));
    const ctx: EffectContext = { state, actors: { self: "cataphract-1", target: "target" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: { stat: "speed" } }], ctx);
    expect(r.steps).toEqual([{ op: "forced_move", target: "cataphract-1", from: hexCell(0, 0, 0), to: hexCell(8, 0, -8), distance: 8 }]);
  });

  test("a mech with a DIFFERENT Speed (5) walks exactly 5 cells — the SAME authored entry varies per wielder", () => {
    const state = hexArena(placed(mech("A", { speed: 5 }), hexCell(0, 0, 0)), placed(mech("target"), hexCell(10, 0, -10)));
    const ctx: EffectContext = { state, actors: { self: "A", target: "target" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: { stat: "speed" } }], ctx);
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(5, 0, -5), distance: 5 }]);
  });

  test("a plain bound number dist still works unchanged (the pre-Phase-3.3 common case, control)", () => {
    const state = hexArena(placed(mech("A"), hexCell(0, 0, 0)), placed(mech("target"), hexCell(10, 0, -10)));
    const ctx: EffectContext = { state, actors: { self: "A", target: "target" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 3 }], ctx);
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(3, 0, -3), distance: 3 }]);
  });
});

// ── Phase 3.4 — TierScaledAmount, the {TIER} binding (demand (d)) ───────────────────────

const TRAMPLE_ID = "npcf_trample_cataphract"; // a real base feature on every Cataphract (Trait, npcFeatureEffectIds) — a convenient real id to key the test-local overlay entry on.
const TIER_HEAL_OVERLAY = loadOverlay([{ id: TRAMPLE_ID, effects: [{ kind: "action", activation: "quick", effect: [{ op: "heal", amount: { tier: [2, 3, 4] } }] }] }]);
const OVERLAY_WITH_TIER_HEAL = { ...SEED_OVERLAY, ...TIER_HEAL_OVERLAY };

/** Damage a freshly-spawned combatant so a subsequent `heal` records a real, non-clamped delta. */
function damaged(c: Combatant, by: number): Combatant {
  return { ...c, current: { ...c.current, hp: c.current.hp - by } };
}

describe("TierScaledAmount { tier: [2,3,4] } — resolves off the carrier's frozen Combatant.tier, driven through a real resolveActivate (Phase 3.4)", () => {
  test("a real fixture Cataphract at tier 1 heals the T1 magnitude (2), off a { tier: [2,3,4] } entry driven through resolveActivate", () => {
    const cataphract = damaged(spawnRealCataphract("cataphract-t1", 1), 10);
    expect(cataphract.tier).toBe(1); // non-vacuity
    const state = arena(cataphract);
    const r = resolveActivate({
      state,
      intent: { type: "request_activate", actor: "cataphract-t1", action: `${TRAMPLE_ID}:0` },
      input: diceInputSource(scriptedDiceSource([])),
      effects: { overlay: OVERLAY_WITH_TIER_HEAL },
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const hpDelta = r.steps.find((s) => s.op === "hp_delta") as { op: "hp_delta"; delta: number } | undefined;
    expect(hpDelta?.delta).toBe(2); // tier[0] — T1
  });

  test("the SAME entry, on the SAME Cataphract re-spawned at tier 2, heals the T2 magnitude (3)", () => {
    const cataphract = damaged(spawnRealCataphract("cataphract-t2", 2), 10);
    expect(cataphract.tier).toBe(2); // non-vacuity
    const state = arena(cataphract);
    const r = resolveActivate({
      state,
      intent: { type: "request_activate", actor: "cataphract-t2", action: `${TRAMPLE_ID}:0` },
      input: diceInputSource(scriptedDiceSource([])),
      effects: { overlay: OVERLAY_WITH_TIER_HEAL },
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const hpDelta = r.steps.find((s) => s.op === "hp_delta") as { op: "hp_delta"; delta: number } | undefined;
    expect(hpDelta?.delta).toBe(3); // tier[1] — T2
  });

  test("a mech (NO frozen tier) reads the T1 magnitude (2) with an advisory warning naming npc_tier_magnitude", () => {
    const m = damaged(mech("M"), 5);
    expect(m.tier).toBeUndefined(); // non-vacuity — the degrade arm this test exercises
    const state = arena(m);
    const r = resolveActivate({
      state,
      intent: { type: "request_activate", actor: "M", action: `${TRAMPLE_ID}:0` },
      input: diceInputSource(scriptedDiceSource([])),
      effects: { overlay: OVERLAY_WITH_TIER_HEAL },
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const hpDelta = r.steps.find((s) => s.op === "hp_delta") as { op: "hp_delta"; delta: number } | undefined;
    expect(hpDelta?.delta).toBe(2); // tier[0] fallback
    expect(r.warnings.some((w) => w.includes("npc_tier_magnitude"))).toBe(true);
  });

  test("a plain bound number amount still works unchanged (control)", () => {
    const m = damaged(mech("M2"), 5);
    const overlay = { ...SEED_OVERLAY, ...loadOverlay([{ id: TRAMPLE_ID, effects: [{ kind: "action", activation: "quick", effect: [{ op: "heal", amount: 4 }] }] }]) };
    const state = arena(m);
    const r = resolveActivate({
      state,
      intent: { type: "request_activate", actor: "M2", action: `${TRAMPLE_ID}:0` },
      input: diceInputSource(scriptedDiceSource([])),
      effects: { overlay },
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const hpDelta = r.steps.find((s) => s.op === "hp_delta") as { op: "hp_delta"; delta: number } | undefined;
    expect(hpDelta?.delta).toBe(4);
  });
});
