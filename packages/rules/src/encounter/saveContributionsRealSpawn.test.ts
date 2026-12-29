/**
 * Per-source SAVE provenance, proven over a real spawn.
 *
 * `SaveStep.accuracy` records only the rolled d6 magnitude — a player can see that a save
 * rolled better or worse, but never *which* modifier did it. That is the same defect
 * `accuracyContributionsRealSpawn.test.ts` closed on the to-hit axis, and it undercuts that
 * proof's own rationale ("a player cannot tell a working talent from a broken one") for every
 * carrier-self save boon we ship. This suite proves `SaveStep.accuracyContributions`
 * (`packages/domain/src/encounter/steps.ts`) records the per-source breakdown behind that roll.
 *
 * Real spawns throughout — real `loadCoreCompendium`, real `spawnMech`, the real shipped
 * `packs/core-rulebook/sidecar` merged the way `WorldRooms.boot` merges it, and statuses
 * planted through the real `apply_status` reducer rather than hand-stamped onto a frozen
 * combatant. The shape is `accuracyContributionsRealSpawn.test.ts`'s (its header carries the
 * full rationale for why a hand-built fixture bypasses the freeze and proves nothing).
 *
 * Four things a single-contribution test cannot distinguish, each proven here:
 *
 *   1. **Multi-source, and counts are NOT the rolled magnitude.** Bolster (+2) and Impaired
 *      (−1) on one forced save appear as two separate, correctly-signed entries summing to the
 *      net count (+1) handed to the roll — while the step's own `accuracy` reads the d6
 *      magnitude that count produced (+3). Those two numbers deliberately differ here, so a
 *      reader cannot mistake one field for a restatement of the other.
 *   2. **The discriminating negative.** A real `ms_stable_structure`'s cause-scoped facet on an
 *      UNCAUSED save is stripped by `scopeSaveModifiers` before the fold — it must produce NO
 *      entry, with the same system equipped and a matching-cause contrast proving the negative
 *      isn't just an empty fixture. A list that recorded every *gathered* modifier rather than
 *      every *applied* one would pass a positive-only test and fail this.
 *   3. **Byte-stability.** A save with no modifier at all omits the field ENTIRELY (not `[]`),
 *      which is what keeps every pre-existing recorded step and replay fixture unchanged.
 *   4. **The second emitter, and its first-re-save-only gate.** `resolveSaveEnds` rides the
 *      boon on only the first re-save of a resolution; the contributions ride the SAME gate, so
 *      a later re-save in that same resolution carries neither. Total and named parts move
 *      together — the property the single-guard fold exists to guarantee.
 *
 * The CONFERRED case (a contribution whose `carrier` is the conferring ally rather than the
 * roller — t_bonded:1's Bondmate) is deliberately NOT duplicated here: it is proven on the
 * existing fielded reachability proof, `bondmateReachability.test.ts`'s "Confer positive" arm,
 * which already drives a real spawn + a real `apply_status`-planted Bondmate designation and
 * now pins `carrier: "x"` on a step whose `actor` is `"y"`. Proving reach once, where the
 * mechanism already lives, beats a second fixture that would rot independently.
 *
 * Non-circularity is recorded at the bottom of this file — a green run alone is not evidence
 * the list is real, so the per-source push was mutated in isolation and the reds witnessed.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { saveBonusFor } from "@lancer-vtt/domain";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type ApplyStatusCommand,
  type Combatant,
  type EncounterState,
  type PilotData,
  type SaveStep,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY } from "./effects";
import type { EffectAtom } from "./effects/atoms";
import { interpretEffect } from "./effects/interpret";
import { mergeOverlays } from "./effects/loader";
import { resolveSaveEnds } from "./saves";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { spawnMech } from "./spawn";

// `npc-features-fielded-roster` Phase 3.5+ folded `npcf_*`-keyed entries into
// `packs/core-rulebook/sidecar`, so the WHOLE-pack `requireSidecarContent` check below needs the
// purchased NPC `.lcp` merged in too, unrelated to this file's own facets — see
// `pilot-gear/stealth-hardsuit.test.ts`'s identical fix for the full reasoning. (No count named on
// purpose: the roster lane keeps landing entries. `requireSidecarContent` is the AUTHORING gate
// and still throws whole-pack — `decisions/0135`'s 2026-09-03 amendment made only the BOOT
// loader per-entry, via `partitionSidecarContent`, so this file's use is unaffected.)
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const EVEREST = "mf_standard_pattern_i_everest";
const STABLE_STRUCTURE = "ms_stable_structure";

// ── the real shipped sidecar, merged the way WorldRooms.boot merges it (mirrors
// aceReachability.test.ts / bondmateReachability.test.ts) — never a hand-built overlay entry ──
const SIDECAR_DIR = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  const overlayNames = readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"));
  for (const name of overlayNames) files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, compendium);
const MERGED = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

/** A real level-2 GMS Everest pilot, optionally carrying `ms_stable_structure` in its loadout. */
function pilot(id: string, opts: { stableStructure?: boolean } = {}): PilotData {
  return {
    id,
    callsign: id,
    name: id,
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
        name: "M1",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], ...(opts.stableStructure ? { systems: [STABLE_STRUCTURE] } : {}) }],
      },
    ],
    owner: "actor-1",
  };
}

/** A REAL `spawnMech` of `pilot(...)` as combatant "m1", placed in a fresh 2D-square arena. */
function spawnedArena(opts: { stableStructure?: boolean } = {}): EncounterState {
  const spawned = spawnMech({ combatantId: "m1", pilotData: pilot("p1", opts), mechIdx: 0, compendium });
  if (!spawned.ok) throw new Error(`spawn failed: ${JSON.stringify(spawned)}`);
  return unwrap(
    applyEncounter(emptyEncounter("enc", "Arena", "2d-square"), {
      type: "add_combatant",
      actorId: "gm",
      combatant: { ...spawned.value, pos: squareCell(0, 0) },
    }),
  ).state;
}

/** Plant a status through the REAL `apply_status` reducer — never a hand-stamped `StatusInstance`. */
function withStatus(state: EncounterState, status: string, expiry?: ApplyStatusCommand["expiry"]): EncounterState {
  const cmd: ApplyStatusCommand = { type: "apply_status", actorId: "gm", combatantId: "m1", status, ...(expiry ? { expiry } : {}) };
  return unwrap(applyEncounter(state, cmd)).state;
}

/** Fire a real `force_save` through `interpretEffect` and return the one recorded `save` step. */
function forcedSave(state: EncounterState, dice: number[], over: { stat?: string; cause?: string } = {}): SaveStep {
  const atom: EffectAtom = { op: "force_save", stat: over.stat ?? "hull", dc: 15, actor: "self", on_fail: [], ...(over.cause ? { cause: over.cause } : {}) };
  const r = interpretEffect([atom], { state, actors: { self: "m1", target: "m1", attacker: "m1" }, dice: scriptedDiceSource(dice), overlay: MERGED });
  const step = r.steps.find((s): s is SaveStep => s.op === "save");
  if (!step) throw new Error("no save step in interpreted steps");
  return step;
}

/**
 * The real spawned Everest's own save bonus on the axis the save names — read off state through
 * the SAME resolver the engine uses (`saveBonusFor`, `decisions/0163`), never hardcoded and
 * never off the deleted flat `save`. `forcedSave` below defaults to a HULL save.
 */
function saveBonusOf(state: EncounterState, axis = "hull"): number {
  const c: Combatant | undefined = state.combatants.m1;
  if (!c) throw new Error("no m1");
  return saveBonusFor(c, axis);
}

describe("save contributions — multi-source, and the count is NOT the rolled magnitude", () => {
  test("Bolster (+2) and Impaired (−1) on one real forced save each appear as a separate, correctly-signed entry summing to the net count — while `accuracy` records the d6 magnitude that count produced", () => {
    let s = spawnedArena();
    s = withStatus(s, "Bolster");
    s = withStatus(s, "Impaired");

    // Net count = +2 − 1 = +1, so `rollD20` draws ONE accuracy d6. Scripted [10, 3]: d20=10,
    // that d6 = 3 → the step's `accuracy` reads +3.
    const step = forcedSave(s, [10, 3]);
    const bonus = saveBonusOf(s);

    // The rolled magnitude — deliberately 3, NOT the +1 count, so the two fields cannot be
    // confused for each other by a reader or by a future assertion copied off this one.
    expect(step.accuracy).toBe(3);
    expect(step.total).toBe(10 + bonus + 3);

    // The per-source breakdown: two distinguishable sources, not one collapsed entry.
    const contributions = step.accuracyContributions ?? [];
    expect(contributions).toHaveLength(2);
    expect(contributions).toContainEqual({ name: "Bolster", carrier: "m1", value: 2 });
    expect(contributions).toContainEqual({ name: "Impaired", carrier: "m1", value: -1 });

    // Non-tautological cross-check: the list sums to the COUNT handed to the roll (+1), which
    // is a different number from the magnitude asserted above — so this line genuinely
    // constrains the list rather than restating `accuracy`.
    expect(contributions.reduce((sum, c) => sum + c.value, 0)).toBe(1);
  });
});

describe("save contributions — the discriminating negative: a modifier `scopeSaveModifiers` stripped must not appear", () => {
  test("a real Stable-Structure-equipped mech taking an UNCAUSED save gets NO entry — the cause-scoped facet is stripped before the fold, and the field is omitted entirely", () => {
    const s = spawnedArena({ stableStructure: true });
    // No accuracy die is drawn at all (net count 0), so one scripted value suffices; a stray
    // draw would exhaust the source and throw.
    const step = forcedSave(s, [10]);
    expect(step.accuracy).toBe(0);
    // Omitted, not `[]` — the byte-stability property.
    expect(step.accuracyContributions).toBeUndefined();
  });

  test("CONTRAST — the SAME equipped mech taking a PRONE-caused save DOES get the entry, naming the system", () => {
    const s = spawnedArena({ stableStructure: true });
    const step = forcedSave(s, [10, 4], { cause: "prone" });
    expect(step.accuracy).toBe(4);
    expect(step.accuracyContributions).toEqual([{ name: STABLE_STRUCTURE, carrier: "m1", value: 1 }]);
  });

  test("a real mech carrying no modifier at all omits the field entirely — an unaffected save's step is byte-identical to a pre-attribution one", () => {
    const s = spawnedArena();
    const step = forcedSave(s, [10]);
    expect(step.accuracy).toBe(0);
    expect(step.accuracyContributions).toBeUndefined();
    expect("accuracyContributions" in step).toBe(false);
  });
});

describe("save contributions — the second emitter (`resolveSaveEnds`) and its first-re-save-only gate", () => {
  test("the boon's contributions ride ONLY the first re-save, exactly where the count rides — a later re-save in the same resolution carries neither", () => {
    let s = spawnedArena();
    s = withStatus(s, "Bolster");
    // Two save_ends statuses → two re-saves in ONE resolution. Neither marker carries a
    // saveCheckBonus of its own (unlike the seeded "Impaired"), so Bolster is the only source
    // and the gate is observed cleanly.
    s = withStatus(s, "Grappled", { kind: "save_ends" });
    s = withStatus(s, "Slowed", { kind: "save_ends" });

    // First re-save: Bolster's +2 → TWO accuracy d6 (keep highest). Scripted d20=5, then 3 and
    // 6 → keeps 6. Second re-save: acc 0, so just its d20=5, no accuracy draw.
    const result = resolveSaveEnds({ state: s, combatantId: "m1", dice: scriptedDiceSource([5, 3, 6, 5]), overlay: MERGED });
    if (!result) throw new Error("expected a save_ends re-save to fire");
    const saves = result.steps.filter((st): st is SaveStep => st.op === "save");
    expect(saves).toHaveLength(2);

    // The first re-save carries both the count's effect and its provenance.
    expect(saves[0]!.accuracy).toBe(6);
    expect(saves[0]!.accuracyContributions).toEqual([{ name: "Bolster", carrier: "m1", value: 2 }]);

    // The second gets neither — total and named parts moved together.
    expect(saves[1]!.accuracy).toBe(0);
    expect(saves[1]!.accuracyContributions).toBeUndefined();
  });
});

/**
 * Non-circularity check — ACTUALLY RUN, not asserted. The per-source list and the aggregate are
 * pushed together under one truthy
 * guard in `effects/modifiers.ts`, which is the design's whole point — but co-location is an
 * implementation choice, not a proof, so a green run here says nothing on its own about whether
 * the list is independently observable.
 *
 * With `modifiers.ts`'s save-side push temporarily mutated to `value: -c.saveCheckBonus`
 * (flipping ONLY the pushed entry's sign; `out.saveCheckBonus += c.saveCheckBonus` left
 * untouched), the multi-source test above went RED on both `toContainEqual` assertions and on
 * the summed-count cross-check, and the save_ends test went RED on its `toEqual` — while every
 * `accuracy`/`total` assertion in this file STAYED GREEN throughout, since those are computed
 * from the separate, untouched aggregate `+=`. That is the proof the list is a genuinely
 * independent assertion surface rather than a restatement of a number that already agreed with
 * itself.
 */
