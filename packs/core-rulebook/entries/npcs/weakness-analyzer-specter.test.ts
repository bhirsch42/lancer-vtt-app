/**
 * Entry test — `npcf_weakness_analyzer_specter` (Specter, System), Core p.318.
 *
 * RAW: "[rules text omitted]
 * ." This entry authors the
 * marker-planting half — the turn-start gate. The bonus itself and the crit rider live on the
 * planted status, `Weakness Analyzer Primed` (see that entry's own entry test).
 *
 * **The load-bearing discriminator:** RAW gates on STARTING the turn Hidden — strictly narrower
 * than BEING Hidden at any point — so this entry test drives BOTH directions: a turn started NOT
 * Hidden must not prime, and only then does a turn started Hidden prove the gate is real.
 *
 * **Real carrier, not an injection.** `npcf_weakness_analyzer_specter` is `type: "System"`, so a
 * real spawned Specter carries it in `base.equippedSystems`. Its `on: "start_turn"` trigger fires off
 * `resolveLifecycleTrigger`'s system-carried gather — a visited point, unlike the
 * `ms_type_i_flight_system` false-clear class (a system carrying a clause at a point the gather
 * never visits at all; `pack-authoring.md`'s reachability note).
 *
 * **Weakness Analyzer is an OPTIONAL Specter feature, not a base one** — verified live (a probe
 * spawn at tier 1 with no `optionalFeatureIds` carries only Prowl in `equippedSystems`; Weakness
 * Analyzer is absent from both `equippedSystems` and `npcFeatureEffectIds`). `spawnNpc` needs
 * `optionalFeatureIds: [ENTITY_ID]` to field it, as
 * `lvtt encounter add --npc npcc_specter --feature "Weakness Analyzer"` does.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import type { Combatant, StatusAddStep } from "@lancer-vtt/domain";
import { diceInputSource, resolveLifecycleTrigger, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type NpcClassBlock } from "@lancer-vtt/rules";
import { arena, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_weakness_analyzer_specter";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Specter (tier 1) off the purchased v3 fixture, optionally starting Hidden. */
function spawnRealSpecter(combatantId: string, opts: { hidden?: boolean } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const specterClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_specter");
  if (!specterClass) throw new Error("npcc_specter not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: specterClass, tier: 1, compendium, optionalFeatureIds: [ENTITY_ID] });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_specter: ${r.error}`);
  const specter = r.value;
  if (opts.hidden) return { ...specter, statuses: [{ name: "Hidden", expiry: { kind: "until_removed" } }] };
  return specter;
}

describe("npcf_weakness_analyzer_specter — turn-start marker, gated on STARTING the turn Hidden", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as a turn_start clause gated has_status(self, Hidden)", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "start_turn",
          condition: { op: "has_status", who: "self", status: "Hidden" },
          effect: [{ op: "add_status", status: "Weakness Analyzer Primed", target: "self", until: { kind: "turn", edge: "end", who: "source" } }],
        },
      ],
    });
  });

  test("reachability convention: a REAL spawned Specter carries the feature in base.equippedSystems (never npcFeatureEffectIds), and verifyEntryCarrier ACCEPTS it", () => {
    const specter = spawnRealSpecter("spec");
    expect(specter.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(specter.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    const state = arena(specter);
    const verdict = verifyEntryCarrier({ state, combatantId: "spec", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("THE LOAD-BEARING NEGATIVE: a turn started NOT Hidden does NOT prime Weakness Analyzer", () => {
    const specter = spawnRealSpecter("spec", { hidden: false });
    const state = arena(specter);
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["spec"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (fired) {
      const adds = fired.steps.filter((s): s is StatusAddStep => s.op === "status_add");
      expect(adds.some((s) => s.status === "Weakness Analyzer Primed")).toBe(false);
    }
    // Either nothing fired at all, or it fired without planting the marker — both satisfy "did not prime".
  });

  test("a turn started Hidden PRIMES Weakness Analyzer (until self turn end)", () => {
    const specter = spawnRealSpecter("spec", { hidden: true });
    const state = arena(specter);
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["spec"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_start to fire — the Specter starts the turn Hidden");
    const adds = fired.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    const primed = adds.find((s) => s.status === "Weakness Analyzer Primed");
    expect(primed).toBeDefined();
    expect(primed!.target).toBe("spec");
    expect(primed!.expiry).toEqual({ kind: "turn", edge: "end", who: "source" });
  });

  test("control: without the entry in the overlay, a turn started Hidden plants nothing (honest degrade)", () => {
    const specter = spawnRealSpecter("spec", { hidden: true });
    const state = arena(specter);
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["spec"], input: diceInputSource(scriptedDiceSource([])), overlay: SEED_OVERLAY });
    if (fired) {
      const adds = fired.steps.filter((s): s is StatusAddStep => s.op === "status_add");
      expect(adds.some((s) => s.status === "Weakness Analyzer Primed")).toBe(false);
    }
  });
});
