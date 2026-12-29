/**
 * The pilot-effect gather vector reaches the damage family — proven over a real spawn.
 *
 * `compileAutomaticOutcome` (`reactionRegistry.ts`) gathered **status handlers only** until
 * `decisions/0166`. So an `on: "damage"` clause authored onto ANY pilot-gear item, frame trait,
 * talent, or core bonus parsed, linted, and shipped a green entry test **while never firing** — the
 * fielded instance being `pg_stealth_hardsuit`, whose RAW dispersal ("they cease to be Invisible
 * if they take any damage", Core p.106) had nowhere to live. Phase 1 of
 * `projects/fielded-hardsuit-raw-gaps.md` adds `gatherPilotHandlers({ family: "damage" })` after
 * the status gather at that one site; this file is that change's proof.
 *
 * **It proves the ENGINE SEAM, not an item.** The `on: "damage"` clause here is **test-authored**
 * and hung on `pg_light_hardsuit` — deliberately NOT the shipped `pg_stealth_hardsuit` content,
 * and deliberately not a shipped clause at all, because the claim under test is general: *any*
 * pilot-vector carrier can now hold a damage-family clause and have it fire. Authoring the real
 * dispersal onto the real entry, and proving it through the real shipped sidecar, is Phase 2's
 * job and is not done here. What IS real: the compendium, `spawnPilot`'s freeze of
 * `pilotGearEffectIds`, the merged shipped sidecar the test clause is layered onto, and the full
 * `resolve()` attack path down through the damage-interception window. A hand-built
 * `CombatantBase` would bypass the freeze and pass by construction — the same reason
 * `tgAccurateRealSpawn.test.ts` / `accuracyContributionsRealSpawn.test.ts` spawn for real.
 *
 * ## What this does NOT cover — the coverage envelope, in plain words
 *
 * `compileAutomaticOutcome` is reached from exactly one place: `gatherReaction`
 * (`reactionRegistry.ts`), the post-roll **attack-damage interception window**, which returns
 * `NO_REACTION` unless `activation.turn.phase === "acting"` (the *idle economy bypass*,
 * `GLOSSARY.md`).
 *
 * So a pilot-vector `on: "damage"` clause fires on **attack damage taken during sequenced
 * combat**, and on nothing else. It does **not** fire on burn ticks, on hazard or dangerous-
 * terrain damage, on save-based damage, or on any damage taken while no turn is in progress. RAW
 * says "any damage". This is a property of the fire SITE, not of the clause or of the choice of
 * fix — Personal Shield's shipped self-clear already lives with the identical envelope.
 *
 * The envelope is asserted here, not just described: the third arm below spawns the same attack
 * with no turn in progress and pins that the clause does not fire. Full "any damage" coverage
 * needs a damage-family fire site outside the reaction window; that is a separate future project
 * and is deliberately out of scope for `fielded-hardsuit-raw-gaps`.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type PilotData,
  type ResolvedStep,
  type StatusRemoveStep,
  type ToHitStep,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "./effects";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { diceInputSource, resolve } from "./resolve";
import { spawnMech, spawnPilot } from "./spawn";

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
/** A real pilot-gear item, deliberately NOT `pg_stealth_hardsuit` — see this file's header. */
const GEAR = "pg_light_hardsuit";
/** A test-authored status the test-authored clause disperses. Not a shipped status name. */
const WITNESS_STATUS = "Test-Cloak";

// ── the real shipped sidecar, merged the way `WorldRooms.boot` merges it (mirrors `tgAccurateRealSpawn.test.ts`) ──
const SIDECAR_DIR = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"))) {
    files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  }
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, compendium); // throws if the shipped pack can't resolve — fail loud, not silently unmerged.
const MERGED = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

/**
 * The shipped gear entry with ONE test-authored `on: "damage"` clause appended — additive, so the
 * item's real authored content is still present and the clause under test is unambiguously the
 * new one. This is exactly the shape a pack author would write, and before `decisions/0166` it
 * would have loaded, linted, and never run.
 */
const DISPERSE_ON_DAMAGE: OverlayEntry["effects"][number] = {
  kind: "triggered",
  on: "damage",
  effect: [{ op: "remove_status", status: WITNESS_STATUS, target: "self" }],
};
const shippedGearEntry = MERGED[GEAR];
const AUTHORED: LoadedOverlay = {
  ...MERGED,
  [GEAR]: { ...(shippedGearEntry ?? { id: GEAR, effects: [] }), id: GEAR, effects: [...(shippedGearEntry?.effects ?? []), DISPERSE_ON_DAMAGE] },
};

function gearPilot(id: string, gear: string[]): PilotData {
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
    gear,
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "M1",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Heavy", slots: [{ weaponId: AMR }] }] }],
      },
    ],
    owner: "actor-1",
  };
}

function placed(c: Combatant, x: number, y: number): Combatant {
  return { ...c, pos: squareCell(x, y) };
}

/** Real `spawnMech` attacker at (0,0) and real `spawnPilot` target at (5,0), the target wearing {@link WITNESS_STATUS}. */
function arena(opts: { activate: boolean }): EncounterState {
  const attacker = placed(unwrap(spawnMech({ combatantId: "A", pilotData: gearPilot("ap", []), mechIdx: 0, compendium })), 0, 0);
  const spawned = unwrap(spawnPilot({ combatantId: "P", pilotData: gearPilot("P", [GEAR]), compendium }));
  const target = placed({ ...spawned, statuses: [...spawned.statuses, { name: WITNESS_STATUS, expiry: { kind: "until_removed" } }] }, 5, 0);
  let s = emptyEncounter("enc", "Arena");
  for (const c of [attacker, target]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  // The envelope arm deliberately skips this: no `activate_unit` ⇒ `turn.phase !== "acting"`.
  return opts.activate ? unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state : s;
}

/** Fire the real AMR at the real on-foot pilot. `d20` picks hit vs. miss; the trailing 3s feed the 2d6 damage pool. */
function fire(opts: { activate: boolean; d20: number; overlay: LoadedOverlay }): { steps: readonly ResolvedStep[]; toHit: ToHitStep } {
  const state = arena({ activate: opts.activate });
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "P" }, accuracy: 0 };
  const r = resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource([opts.d20, 3, 3, 3, 3, 3])),
    actorId: "authority",
    effects: { interactive: false, overlay: opts.overlay },
  });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!toHit) throw new Error("no to_hit step in resolved steps");
  return { steps: r.steps, toHit };
}

/** The dispersal's own signature: the witness status removed off the pilot. */
function dispersals(steps: readonly ResolvedStep[]): { target: string; status: string }[] {
  return steps
    .filter((s): s is StatusRemoveStep => s.op === "status_remove" && s.status === WITNESS_STATUS)
    .map((s) => ({ target: s.target, status: s.status }));
}

describe("pilot-gear damage gather (decisions/0166) — pre-flight: the real spawn genuinely carries the vector", () => {
  test("a real spawnPilot freezes the gear id into pilotGearEffectIds, and the id resolves in the shipped overlay", () => {
    const spawned = unwrap(spawnPilot({ combatantId: "P", pilotData: gearPilot("P", [GEAR]), compendium }));
    expect(spawned.kind).toBe("pilot");
    expect(spawned.base.pilotGearEffectIds).toContain(GEAR);
    // Real content, not an invented id — a lookup miss would make every arm below pass vacuously.
    expect(MERGED[GEAR]).toBeDefined();
    expect(AUTHORED[GEAR]?.effects).toContainEqual(DISPERSE_ON_DAMAGE);
  });
});

describe("pilot-gear damage gather (decisions/0166) — a test-authored on:'damage' clause on a real pilot-gear carrier fires through a real spawn", () => {
  test("POSITIVE: the attack lands, and the clause disperses the status off the on-foot pilot", () => {
    const { steps, toHit } = fire({ activate: true, d20: 18, overlay: AUTHORED });
    expect(toHit.result).not.toBe("miss");
    expect(steps.some((s) => s.op === "hp_delta" && s.target === "P")).toBe(true); // damage really landed
    expect(dispersals(steps)).toEqual([{ target: "P", status: WITNESS_STATUS }]);
  });

  test("PRE-FIX CONTROL: the SAME hit against the SAME real spawn, with the clause absent from the overlay, disperses nothing", () => {
    // Not a restatement of the positive: this is the state of the world before `decisions/0166`
    // — the clause was gatherable only if a STATUS carried it, so a pilot-gear carrier produced
    // exactly this empty result no matter how the clause was written.
    const { steps, toHit } = fire({ activate: true, d20: 18, overlay: MERGED });
    expect(toHit.result).not.toBe("miss");
    expect(steps.some((s) => s.op === "hp_delta" && s.target === "P")).toBe(true);
    expect(dispersals(steps)).toEqual([]);
  });

  test("NEGATIVE: an undamaged turn does not disperse — the attack misses, the status stands", () => {
    const { steps, toHit } = fire({ activate: true, d20: 1, overlay: AUTHORED });
    expect(toHit.result).toBe("miss");
    expect(steps.some((s) => s.op === "hp_delta" && s.target === "P")).toBe(false); // no damage at all
    expect(dispersals(steps)).toEqual([]);
  });

  test("ENVELOPE: the identical damaging hit taken with NO turn in progress does NOT fire the clause — `gatherReaction`'s `turn.phase === \"acting\"` gate", () => {
    // Asserted, not assumed. This is the limitation the header describes, pinned: the same
    // attack, the same real spawn, the same overlay, the same damage — only the turn phase
    // differs, and the clause is unreachable. Damage still lands, so this is not a
    // no-attack-happened false negative.
    const { steps, toHit } = fire({ activate: false, d20: 18, overlay: AUTHORED });
    expect(toHit.result).not.toBe("miss");
    expect(steps.some((s) => s.op === "hp_delta" && s.target === "P")).toBe(true);
    expect(dispersals(steps)).toEqual([]);
  });
});
