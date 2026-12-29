/**
 * Per-source accuracy provenance, proven over a real spawn.
 *
 * `ToHitStep.statusAccuracy` records only aggregate buckets (`attacker`/`target`) —
 * a player can see "+1 acc" but never *which* modifier produced it. This suite
 * proves `ToHitStep.accuracyContributions` (`packages/domain/src/encounter/steps.ts`)
 * records the per-source breakdown behind those buckets, following the exact
 * real-spawn/real-compendium/real-merged-overlay shape `tgAccurateRealSpawn.test.ts`
 * establishes (see that file's header comment for why the proof must run a real
 * `spawnMech` over the real compendium through the real shipped sidecar — a hand-built
 * `WeaponProfile`/overlay bypasses `freezeTagRefs` and would pass by construction).
 *
 * Three things a single-contribution test cannot distinguish, each proven here:
 *   1. **Multi-source, both sides**: a real attacker-side weapon-tag contribution
 *      (tg_accurate), a real attacker-side status contribution (Impaired), and a
 *      real target-side status contribution (Lock On) all appear as SEPARATE
 *      entries with their own source/carrier/side/value, and sum to the recorded
 *      aggregate — not a one-element list standing in for the aggregate.
 *   2. **The discriminating negative**: Engaged's RAW gate ("ranged attacks by an
 *      Engaged attacker take −1") is a `match: { ranged: true }` condition on the
 *      SAME modifier — fired through a melee weapon, it contributes NOTHING and
 *      produces NO entry; fired through a ranged weapon (contrast test), it DOES.
 *      A list that recorded every *gathered* modifier rather than every *applied*
 *      one would pass a positive-only test but fail this one.
 *   3. **Non-circularity** (see the bottom of this file): the per-source list and
 *      the aggregate are pushed together, guarded by the same truthy check, so a
 *      green-only run here is not on its own evidence the list is real.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type Combatant, type PilotData, type ToHitStep } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY } from "./effects";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { diceInputSource, resolve } from "./resolve";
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
const AMR = "mw_anti_materiel_rifle";
const TACTICAL_MELEE = "mw_tactical_melee_weapon";

// The real SHIPPED sidecar, merged the way `WorldRooms.boot` merges it — same
// pipeline `tgAccurateRealSpawn.test.ts`'s END-TO-END suite proves, so the AMR's
// tg_accurate genuinely contributes +1 here (a bare SEED_OVERLAY contributes 0).
const SIDECAR_DIR = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  const overlayNames = readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"));
  for (const name of overlayNames) files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, compendium); // throws if the shipped pack can't resolve — fail loud, not silently unmerged.
const MERGED = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

/** A level-2 GMS Everest carrying `weaponId` in its Heavy mount (Heavy accepts Main-sized weapons too — `MOUNT_SLOT_SIZES`). */
function pilotWith(id: string, weaponId: string): PilotData {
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
        name: "carrier",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Heavy", slots: [{ weaponId }] }] }],
      },
    ],
    owner: "actor-1",
  };
}

function arenaOf(...cs: Combatant[]) {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

/** Real `spawnMech`, then splice statuses onto the frozen output — the field spawnMech leaves `[]` absent an eject. */
function withStatuses(c: Combatant, names: string[]): Combatant {
  return { ...c, statuses: [...c.statuses, ...names.map((name) => ({ name, expiry: { kind: "until_removed" as const } }))] };
}

/** Spawn A (weaponA, attacker statuses) and B (weaponB, target statuses), fire A's weapon at B through the real merged overlay. */
function fire(args: { weaponA: string; attackerStatuses?: string[]; weaponB?: string; targetStatuses?: string[] }): ToHitStep {
  let a = unwrap(spawnMech({ combatantId: "A", pilotData: pilotWith("A", args.weaponA), mechIdx: 0, compendium }));
  if (args.attackerStatuses) a = withStatuses(a, args.attackerStatuses);
  let b = unwrap(spawnMech({ combatantId: "B", pilotData: pilotWith("B", args.weaponB ?? args.weaponA), mechIdx: 0, compendium }));
  if (args.targetStatuses) b = withStatuses(b, args.targetStatuses);
  const state = arenaOf(a, b);
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
  // Same script `tgAccurateRealSpawn.test.ts` uses: d20=10, then up to 4 more draws —
  // enough for one accuracy d6 (net accuracy magnitude 0 or 1 across every case below)
  // plus the AMR's damage pool (2d6, budgeted to 4 on a crit) or the melee weapon's
  // smaller 1d6+2 pool. Excess scripted values are simply unconsumed.
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 3, 3, 3, 3])), actorId: "authority", effects: { overlay: MERGED } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step in resolved steps");
  return step;
}

describe("accuracyContributions (Phase 2.2) — multi-source", () => {
  test("AMR's Accurate (attacker), Impaired (attacker), and Lock On (target) each appear as a SEPARATE, correctly-signed, correctly-sided contribution, and sum to the recorded aggregate", () => {
    const step = fire({ weaponA: AMR, attackerStatuses: ["Impaired"], targetStatuses: ["Lock On"] });

    // The aggregate: tg_accurate(+1) + Impaired(-1) = 0 attacker; Lock On(+1) = 1 target.
    expect(step.statusAccuracy?.attacker).toBe(0);
    expect(step.statusAccuracy?.target).toBe(1);

    // The per-source breakdown — three distinguishable sources, not one collapsed entry.
    expect(step.accuracyContributions).toBeDefined();
    const contributions = step.accuracyContributions ?? [];
    expect(contributions).toHaveLength(3);
    expect(contributions).toContainEqual({ name: "tg_accurate", carrier: "A", side: "attacker", value: 1 });
    expect(contributions).toContainEqual({ name: "Impaired", carrier: "A", side: "attacker", value: -1 });
    expect(contributions).toContainEqual({ name: "Lock On", carrier: "B", side: "target", value: 1 });

    // Non-tautological cross-check: summing the per-source list independently
    // reproduces the aggregate the OTHER code path recorded.
    const attackerSum = contributions.filter((c) => c.side === "attacker").reduce((s, c) => s + c.value, 0);
    const targetSum = contributions.filter((c) => c.side === "target").reduce((s, c) => s + c.value, 0);
    expect(step.statusAccuracy).toBeDefined();
    expect(attackerSum).toBe(step.statusAccuracy!.attacker);
    expect(targetSum).toBe(step.statusAccuracy!.target);
  });
});

describe("accuracyContributions (Phase 2.2) — the discriminating negative: a gated modifier that DIDN'T apply must not appear", () => {
  test("Engaged carried by the attacker, but fired through a MELEE weapon (match: ranged fails) — contributes nothing, produces NO entry", () => {
    const step = fire({ weaponA: TACTICAL_MELEE, attackerStatuses: ["Engaged"] });
    expect(step.statusAccuracy?.attacker).toBe(0);
    // Omitted entirely (not an empty array) — no contribution folded at all.
    expect(step.accuracyContributions).toBeUndefined();
  });

  test("CONTRAST — the SAME Engaged status, fired through the AMR (a ranged weapon: match holds) — DOES contribute, and produces its own entry alongside tg_accurate's", () => {
    const step = fire({ weaponA: AMR, attackerStatuses: ["Engaged"] });
    // tg_accurate(+1) + Engaged(-1) nets to 0 — proving the aggregate alone can't
    // tell a player anything happened at all, which is why the per-source list exists.
    expect(step.statusAccuracy?.attacker).toBe(0);
    const contributions = step.accuracyContributions ?? [];
    expect(contributions).toHaveLength(2);
    expect(contributions).toContainEqual({ name: "tg_accurate", carrier: "A", side: "attacker", value: 1 });
    expect(contributions).toContainEqual({ name: "Engaged", carrier: "A", side: "attacker", value: -1 });
  });
});

/**
 * Non-circularity check — ACTUALLY RUN, not asserted. With
 * `packages/rules/src/encounter/effects/modifiers.ts`'s attacker-side push temporarily
 * mutated to `value: -c.attackerAccuracy` (flipping ONLY the pushed entry's sign;
 * `out.attackerAccuracy += c.attackerAccuracy` left untouched), BOTH tests above went
 * RED — the "multi-source" test on the `tg_accurate` `toContainEqual({ ..., value: 1 })`
 * assertion (actual entry carried `value: -1`) and the Engaged CONTRAST test the same
 * way — while every `statusAccuracy.attacker` aggregate assertion in both tests STAYED
 * GREEN (the aggregate sum is computed by a separate, untouched `+=`). That's the proof:
 * the per-source list is a genuinely independent assertion surface, catchable on its own,
 * not a restated aggregate that happens to agree with itself.
 */
