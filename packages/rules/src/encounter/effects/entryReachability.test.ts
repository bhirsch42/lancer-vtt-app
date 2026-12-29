/**
 * `verifyEntryCarrier` — the entry-test reachability check's runtime tool-check form.
 * Proves the required contract directly: a `pilotEffectIds`-hack entry test for a SYSTEM carrier is
 * REJECTED, while a REAL `spawnMech`'d entry test (the entity living in `base.equippedSystems`,
 * where it really lives) is ACCEPTED. Mirrors the exact false-clear shape
 * `ms_type_i_flight_system` once shipped.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { spawnMech, spawnNpc, spawnPilot, type NpcClassBlock } from "../spawn";
import { verifyEntryCarrier } from "./entryReachability";

const GM = "gm";
const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
const PAINT_JOB = "ms_custom_paint_job"; // a real, simple core-rulebook system id.
const MOBILITY_HARDSUIT = "pg_mobility_hardsuit"; // a real core-rulebook pilot-gear id.

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function everestPilot(): PilotData {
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
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "actor-1",
  };
}

describe("verifyEntryCarrier — the carrier-reachability convention as a callable check", () => {
  test("REJECTS a pilotEffectIds-hack fixture for a SYSTEM carrier — the exact ms_type_i_flight_system false-clear shape", () => {
    // The hack: inject the system id via `pilotEffectIds` (a talent field) instead of the
    // real `base.equippedSystems` field a system actually lives in.
    const r = spawnMech({ combatantId: "atk", pilotData: everestPilot(), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn setup failed");
    const hacked: Combatant = { ...r.value, base: { ...r.value.base, pilotEffectIds: [PAINT_JOB], equippedSystems: undefined } };
    const state = arena(hacked);

    const verdict = verifyEntryCarrier({ state, combatantId: "atk", entryId: PAINT_JOB });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.kind).toBe("system");
    expect(verdict.reason).toContain("pilotEffectIds-hack");
  });

  test("ACCEPTS a REAL spawnMech'd entry test — the system genuinely lives in base.equippedSystems", () => {
    const p = everestPilot();
    p.mechs[0]!.loadouts = [{ id: "l1", name: "Default", mounts: [], systems: [PAINT_JOB] }];
    const r = spawnMech({ combatantId: "atk", pilotData: p, mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn setup failed");
    const state = arena(r.value);

    const verdict = verifyEntryCarrier({ state, combatantId: "atk", entryId: PAINT_JOB });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("REJECTS a fixture where the system id is simply absent (not carried anywhere) — the plain not-found case", () => {
    const r = spawnMech({ combatantId: "atk", pilotData: everestPilot(), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn setup failed");
    const state = arena(r.value); // no systems equipped at all
    const verdict = verifyEntryCarrier({ state, combatantId: "atk", entryId: PAINT_JOB });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.reason).not.toContain("pilotEffectIds-hack"); // not carried anywhere, not specifically the hack shape.
  });

  test("an UNCLASSIFIED id (a bare status/talent-unrelated name) always passes — this check only polices what it can confidently classify", () => {
    const r = spawnMech({ combatantId: "atk", pilotData: everestPilot(), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn setup failed");
    const state = arena(r.value);
    const verdict = verifyEntryCarrier({ state, combatantId: "atk", entryId: "Lock On" });
    expect(verdict).toEqual({ ok: true, kind: undefined });
  });

  test("a missing combatant fails closed, never crashes", () => {
    const state = emptyEncounter("enc", "Arena");
    const verdict = verifyEntryCarrier({ state, combatantId: "nobody", entryId: PAINT_JOB });
    expect(verdict.ok).toBe(false);
  });
});

describe("verifyEntryCarrier — pilot-gear carrier (`ll0-dsl-primitives-6` P2, the pg_ classification fix; re-authored `session-one-combat-readiness` Phase 3.1, D2 — spawnPilot, not spawnMech)", () => {
  test("ACCEPTS a REAL spawnPilot'd entry test — the pilot-gear id genuinely lives in base.pilotGearEffectIds", () => {
    const p = everestPilot();
    p.gear = [MOBILITY_HARDSUIT];
    const r = spawnPilot({ combatantId: "atk", pilotData: p, compendium });
    if (!r.ok) throw new Error("spawn setup failed");
    const state = arena(r.value);

    const verdict = verifyEntryCarrier({ state, combatantId: "atk", entryId: MOBILITY_HARDSUIT });
    expect(verdict).toEqual({ ok: true, kind: "pilot_gear" });
  });

  test("REJECTS a fixture where the pilot-gear id is simply absent (pilot never took it)", () => {
    const r = spawnPilot({ combatantId: "atk", pilotData: everestPilot(), compendium }); // gear: []
    if (!r.ok) throw new Error("spawn setup failed");
    const state = arena(r.value);
    const verdict = verifyEntryCarrier({ state, combatantId: "atk", entryId: MOBILITY_HARDSUIT });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.kind).toBe("pilot_gear");
    expect(verdict.reason).toContain("base.pilotGearEffectIds");
  });

  test("`session-one-combat-readiness` Phase 3.1 (D2): REJECTS a REAL spawnMech'd fixture — the mech no longer carries pilotGearEffectIds at all, even when its pilot took the gear", () => {
    const p = everestPilot();
    p.gear = [MOBILITY_HARDSUIT];
    const r = spawnMech({ combatantId: "atk", pilotData: p, mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn setup failed");
    expect(r.value.base.pilotGearEffectIds).toBeUndefined();
    const state = arena(r.value);
    const verdict = verifyEntryCarrier({ state, combatantId: "atk", entryId: MOBILITY_HARDSUIT });
    expect(verdict.ok).toBe(false);
  });
});

describe("verifyEntryCarrier — npc_feature carrier (npc-features-fielded-roster fold session C, extended by the Phase 9 fold: reachabilityKindOf's prefix-only npcf_ classification means a System-typed feature legitimately rides equippedSystems and a Weapon-typed one legitimately rides base.weapons, neither of them npcFeatureEffectIds)", () => {
  const FIXTURES = join(import.meta.dir, "..", "..", "..", "..", "compendium", "test", "fixtures");
  const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp"))))]);
  const specterClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_specter")!;
  const cataphractClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract")!;
  const PROWL = "npcf_prowl_specter"; // System-typed — rides equippedSystems.
  const TRAMPLE = "npcf_trample_cataphract"; // Trait-typed — rides npcFeatureEffectIds.
  const PDS = "npcf_point_defense_shield_cataphract"; // System-typed — rides equippedSystems.
  const berserkerClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_berserker")!;
  const CHAIN_AXE = "npcf_chain_axe_berserker"; // Weapon-typed — rides base.weapons, the third leg.

  test("ACCEPTS a real fixture Specter for npcf_prowl_specter (System-typed, carried via equippedSystems only)", () => {
    const r = spawnNpc({ combatantId: "spec", npcClass: specterClass, tier: 1, compendium: v3 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const state = arena(r.value);
    const verdict = verifyEntryCarrier({ state, combatantId: "spec", entryId: PROWL });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("ACCEPTS a real fixture Cataphract for npcf_trample_cataphract (Trait, carried via npcFeatureEffectIds only)", () => {
    const r = spawnNpc({ combatantId: "cataphract-1", npcClass: cataphractClass, tier: 1, compendium: v3 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const state = arena(r.value);
    const verdict = verifyEntryCarrier({ state, combatantId: "cataphract-1", entryId: TRAMPLE });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("ACCEPTS the SAME real fixture Cataphract for npcf_point_defense_shield_cataphract (System, carried via equippedSystems only) — the false-negative this session's fix closes", () => {
    const r = spawnNpc({ combatantId: "cataphract-1", npcClass: cataphractClass, tier: 1, compendium: v3 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const state = arena(r.value);
    const verdict = verifyEntryCarrier({ state, combatantId: "cataphract-1", entryId: PDS });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("REJECTS a hand-built combatant carrying the SAME npc_feature id in BOTH npcFeatureEffectIds and equippedSystems — the double-gather shape", () => {
    const r = spawnNpc({ combatantId: "cataphract-1", npcClass: cataphractClass, tier: 1, compendium: v3 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Force the double-gather: PDS already lives in equippedSystems (real spawn); also inject it
    // into npcFeatureEffectIds, the exact shape Q1's exclusion is supposed to prevent.
    const doubled: Combatant = {
      ...r.value,
      base: { ...r.value.base, npcFeatureEffectIds: [...(r.value.base.npcFeatureEffectIds ?? []), PDS] },
    };
    const state = arena(doubled);
    const verdict = verifyEntryCarrier({ state, combatantId: "cataphract-1", entryId: PDS });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.kind).toBe("npc_feature");
    // Names the two fields it actually found the id in, so the message stays diagnostic now that
    // the arm checks THREE fields and "both" is no longer the only over-carry shape.
    expect(verdict.reason).toContain("base.npcFeatureEffectIds");
    expect(verdict.reason).toContain("base.equippedSystems");
    expect(verdict.reason).toContain("double-gather");
  });

  test("ACCEPTS a real fixture Berserker for npcf_chain_axe_berserker (Weapon-typed, carried via base.weapons only) — the third leg, and the false-negative the Phase 9 fold closes", () => {
    const r = spawnNpc({ combatantId: "zerk", npcClass: berserkerClass, tier: 1, compendium: v3 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Non-vacuity: it really is in `weapons` and really is in NEITHER of the other two fields —
    // `spawnNpc` routes a Weapon-typed feature through `freezeNpcWeapon` and drops it from
    // `displayFeatures`, so before the third leg this exact fixture read `ok: false`.
    expect((r.value.base.weapons ?? []).map((w) => w.id)).toContain(CHAIN_AXE);
    expect(r.value.base.npcFeatureEffectIds ?? []).not.toContain(CHAIN_AXE);
    expect((r.value.base.equippedSystems ?? []).map((sy) => sy.id)).not.toContain(CHAIN_AXE);
    const state = arena(r.value);
    expect(verifyEntryCarrier({ state, combatantId: "zerk", entryId: CHAIN_AXE })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("REJECTS the Weapon-typed id ALSO injected into npcFeatureEffectIds — the third leg widened the arm without weakening the exactly-one-of rule", () => {
    const r = spawnNpc({ combatantId: "zerk", npcClass: berserkerClass, tier: 1, compendium: v3 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const doubled: Combatant = {
      ...r.value,
      base: { ...r.value.base, npcFeatureEffectIds: [...(r.value.base.npcFeatureEffectIds ?? []), CHAIN_AXE] },
    };
    const verdict = verifyEntryCarrier({ state: arena(doubled), combatantId: "zerk", entryId: CHAIN_AXE });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.reason).toContain("base.npcFeatureEffectIds");
    expect(verdict.reason).toContain("base.weapons");
    expect(verdict.reason).toContain("double-gather");
  });

  test("REJECTS a fixture where the npc_feature id is simply absent (not carried anywhere) — the plain not-found case", () => {
    const r = spawnNpc({ combatantId: "cataphract-1", npcClass: cataphractClass, tier: 1, compendium: v3 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const state = arena(r.value);
    const verdict = verifyEntryCarrier({ state, combatantId: "cataphract-1", entryId: "npcf_does_not_exist" });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.reason).not.toContain("double-gather");
    expect(verdict.reason).toContain("is not carried by combatant");
  });
});
