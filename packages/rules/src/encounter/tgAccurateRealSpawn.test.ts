/**
 * `tg_accurate` real-spawn accuracy proof.
 *
 * The engine-tier half of the proof, split from the pack's own entry test
 * (`packs/core-rulebook/entries/tags/accurate.test.ts`) for the same reason
 * `pg_mobility_hardsuit`'s entry test splits its own proof (see that file's header comment):
 * `packs/core-rulebook` deliberately carries **no dependency on `@lancer-vtt/compendium`**
 * (rehearsing the future standalone pack repo, `packs/core-rulebook/README.md`), so a real
 * `spawnMech` call — which needs a real `Compendium` to resolve the frame/mounts/weapon —
 * can't live there. This file is that missing half: it spawns a REAL mech carrying the REAL
 * compendium Anti-Materiel Rifle (`mw_anti_materiel_rifle`, verified against
 * `reference/lancer-data/lib/weapons.json`: GMS, Heavy mount, `tags: [tg_accurate, tg_ap,
 * tg_loading, tg_ordnance]`, all four val-less) and fires it through `resolve()`, proving the
 * fix reaches `freezeTagRefs` (`weaponProfile.ts:198-206`) — the freeze path a hand-built
 * `WeaponProfile` fixture bypasses entirely and would pass by construction. The pack's own
 * entry test picks up from here (given the shipped entry, does the CLAUSE fire) exactly the way
 * `pg_mobility_hardsuit`'s entry test picks up from `spawn.test.ts`'s freeze proof.
 *
 * **Which overlay this resolves against, and why:** sidecar overlay entries win
 * on an id clash over the engine's intrinsic `SEED_OVERLAY` (`backend/src/world/rooms.ts` —
 * "sidecar entries winning on an id clash"), so `{ ...SEED_OVERLAY,
 * tg_accurate: FIXED_ENTRY }` is the exact shape a booted world's merged overlay takes when the
 * pack ships the literal fix — this is the path a real player's attack goes through.
 * `resolve()` against a bare `SEED_OVERLAY` (no override) is the control case: the
 * seeded `TAG_ACCURATE` template (`effects/seedEntries.ts:788-792`) still reads
 * `attackerAccuracy: "{VAL}"`, which `bindValue` (`effects/loader.ts:59-65`) binds to
 * `bindings["VAL"] ?? 0` — 0, because `freezeTagRefs` never populates `val` for any of
 * lancer-data's 11 val-less `tg_accurate` occurrences.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type Combatant, type PilotData, type ToHitStep } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { diceInputSource, resolve } from "./resolve";
import { spawnMech } from "./spawn";

// `npc-features-fielded-roster` Phase 3.5+ folded `npcf_*`-keyed entries into
// `packs/core-rulebook/sidecar`, so the WHOLE-pack `requireSidecarContent` check below needs the
// purchased NPC `.lcp` merged in too, unrelated to tg_accurate's own facets — see
// `pilot-gear/stealth-hardsuit.test.ts`'s identical fix for the full reasoning. (No count named on purpose: the roster
// lane keeps landing entries. `requireSidecarContent` is the AUTHORING gate and still throws
// whole-pack — `decisions/0135`'s 2026-09-03 amendment made only the BOOT loader per-entry.)
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const EVEREST = "mf_standard_pattern_i_everest";
const AMR = "mw_anti_materiel_rifle";

/** A level-2 GMS Everest carrying the real compendium AMR in its Heavy mount. */
function amrPilot(id: string): PilotData {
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
        name: "AMR carrier",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Heavy", slots: [{ weaponId: AMR }] }] }],
      },
    ],
    owner: "actor-1",
  };
}

/** A real spawnMech'd combatant added to a fresh empty encounter (the `arena()` shape). */
function arenaOf(...cs: Combatant[]) {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

/** Spawn two real AMR-armed Everests (`spawnMech`, real compendium) and fire A's AMR at B. */
function fireAmr(overlay: Record<string, OverlayEntry>): ToHitStep {
  const attacker = unwrap(spawnMech({ combatantId: "A", pilotData: amrPilot("A"), mechIdx: 0, compendium }));
  const target = unwrap(spawnMech({ combatantId: "B", pilotData: amrPilot("B"), mechIdx: 0, compendium }));
  const state = arenaOf(attacker, target);
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
  // d20, one accuracy d6 (net accuracy +1 from tg_accurate alone), then AMR's 2d6 damage —
  // budgeted for a crit (doubles the 2d6 damage pool to 4 dice: d20 + accd6 + 4 = 6).
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 3, 3, 3, 3])), actorId: "authority", effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step in resolved steps");
  return step;
}

describe("tg_accurate real-spawn proof (D1) — the AMR's ACCURATE folds +1 accuracy through freezeTagRefs, not around it", () => {
  test("the real compendium AMR freezes tg_accurate as a bare (val-less) tag ref — freezeTagRefs' collapse path, verified on the actual spawn output", () => {
    const attacker = unwrap(spawnMech({ combatantId: "A", pilotData: amrPilot("A"), mechIdx: 0, compendium }));
    const amr = (attacker.base.weapons ?? []).find((w) => w.id === AMR);
    expect(amr).toBeDefined();
    expect(amr?.tags).toContainEqual({ id: "tg_accurate" });
    // Confirms it's genuinely val-less, not `{ id: "tg_accurate", val: 0 }` — freezeTagRefs
    // collapses a zero/absent val to a bare `{ id }` (weaponProfile.ts:198-206).
    const accTag = amr?.tags?.find((t) => t.id === "tg_accurate");
    expect(accTag).toEqual({ id: "tg_accurate" });
  });

  test("FIXED: firing the real AMR with the corrected literal overlay entry records +1 attacker accuracy", () => {
    const FIXED: OverlayEntry = { id: "tg_accurate", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] };
    const toHit = fireAmr({ ...SEED_OVERLAY, tg_accurate: FIXED });
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(toHit.accuracy).toBeGreaterThan(0);
  });

  test("PRE-FIX CONTROL: the bare SEED_OVERLAY (the seeded {VAL} template, unbound) records 0 — this is the defect D1 fixes", () => {
    const toHit = fireAmr({ ...SEED_OVERLAY });
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("non-circularity: an overlay entry that explicitly zeroes attackerAccuracy also records 0 (the flip-back-to-red shape)", () => {
    const ZEROED: OverlayEntry = { id: "tg_accurate", effects: [{ kind: "modifier", mod: { attackerAccuracy: 0 } }] };
    const toHit = fireAmr({ ...SEED_OVERLAY, tg_accurate: ZEROED });
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });
});

/**
 * **END-TO-END: the SHIPPED sidecar file, loaded the way `WorldRooms.boot` loads it, fires a
 * real attack.** The two suites above are deliberately narrower than this one, and both gaps
 * matter:
 *
 * - The pack's own entry test (`packs/core-rulebook/entries/tags/accurate.test.ts`) reads
 *   ONE shipped file in isolation (`loadShipped`) — it never proves that file survives being
 *   loaded alongside its 123 siblings.
 * - The suite above hand-builds the overlay entry inline (`FIXED`) and splices it into
 *   `SEED_OVERLAY` — it proves the *mechanism* (a correct entry really does fold +1 through
 *   `freezeTagRefs`), but it would pass byte-identically even if the shipped
 *   `sidecar/tg_accurate.json` file were deleted or corrupted, because it never reads that file.
 *
 * Neither proves the thing that can actually break here: `parseSidecar` drops the **entire**
 * sidecar pack on a pack-level structural failure (a manifest/overlay id mismatch, a stray
 * file, a format-version mismatch — `backend/src/world/rooms.ts` ~265-300 documents the two
 * failure granularities), and `requireSidecarContent` likewise drops the whole pack on a
 * missing-content miss. A hand-edit to `sidecar/manifest.json` is exactly the kind of edit that
 * can trip a pack-level failure. If a future entry breaks `parseSidecar`, ALL 124 entries
 * silently vanish from every booted world's merged overlay, and every test above still passes
 * green (none of them touch the manifest or the real sidecar directory at all). This suite
 * closes that gap: it reads the real `packs/core-rulebook/sidecar` dir off disk, runs it through
 * the exact `parseSidecar` → `requireSidecarContent` → `loadSidecarChain` → `mergeOverlays`
 * pipeline `WorldRooms.boot` runs, and fires a real `spawnMech` attack through the result — the
 * path a real player's attack actually goes through, on the actual shipped bytes.
 *
 * Two negative arms ride along (Inaccurate, untagged) — without them, a bug that granted +1
 * accuracy to every attack (not just Accurate ones) would also pass this test.
 */
describe("tg_accurate END-TO-END (D1) — the SHIPPED sidecar, merged into the overlay the way WorldRooms.boot merges it, reaches a real attack", () => {
  const SIDECAR_DIR = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar");

  function readSidecarFiles(dir: string): SidecarFiles {
    const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
    const overlayNames = readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"));
    for (const name of overlayNames) files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
    return files;
  }

  // Count the on-disk `overlay/*.json` files directly rather than hardcoding an expected
  // entry count (today 124) — a future entry ships as a new file, and hardcoding would make
  // that ordinary addition a spurious red here instead of the real regression this guards:
  // ANY entry landing in `rejected` instead of `entries`.
  const overlayFileCount = readdirSync(join(SIDECAR_DIR, "overlay")).filter((n) => n.endsWith(".json")).length;

  const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));

  test("the shipped pack parses with ZERO per-entry rejections, and every on-disk overlay file becomes a loaded entry", () => {
    // This is the assertion the pack-isolated entry test and the hand-built-overlay suite above
    // cannot make: it proves the WHOLE pack — all 124 files, including the hand-edited
    // manifest.json — survives parseSidecar together, not just tg_accurate.json alone.
    expect(parsed.rejected).toEqual([]);
    expect(parsed.entries).toHaveLength(overlayFileCount);
    expect(parsed.entries.some((e) => e.id === "tg_accurate")).toBe(true);
  });

  test("requireSidecarContent does not throw against the real compendium (the other whole-pack-drop gate)", () => {
    expect(() => requireSidecarContent(parsed.entries, compendium)).not.toThrow();
  });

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

  /** Spawn two real weaponId-armed Everests against the REAL merged overlay and fire A at B. */
  function fireThroughMerged(weaponId: string): ToHitStep {
    const attacker = unwrap(spawnMech({ combatantId: "A", pilotData: pilotWith("A", weaponId), mechIdx: 0, compendium }));
    const target = unwrap(spawnMech({ combatantId: "B", pilotData: pilotWith("B", weaponId), mechIdx: 0, compendium }));
    const state = arenaOf(attacker, target);
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 3, 3, 3, 3])), actorId: "authority", effects: { overlay: MERGED } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
    if (!step) throw new Error("no to_hit step in resolved steps");
    return step;
  }

  test("FIXED, end-to-end: the real AMR (Accurate) through the real merged overlay records +1 attacker accuracy", () => {
    const toHit = fireThroughMerged(AMR);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
  });

  test("NEGATIVE ARM: an Inaccurate weapon (HMG) through the SAME real merged overlay records -1, not +1 — proves the shipped fix is tag-specific, not a blanket bonus", () => {
    const toHit = fireThroughMerged("mw_heavy_machine_gun");
    expect(toHit.statusAccuracy?.attacker).toBe(-1);
  });

  test("NEGATIVE ARM: an untagged weapon (tactical melee) through the SAME real merged overlay records 0 — no accuracy bonus leaks to a weapon with neither tag", () => {
    const toHit = fireThroughMerged("mw_tactical_melee_weapon");
    expect(toHit.statusAccuracy?.attacker).toBe(0);
  });
});
