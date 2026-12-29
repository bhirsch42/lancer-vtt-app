/**
 * The real-spawn/real-command half of `ms_eva_module`'s authored turn_start Flying grant.
 * `packs/core-rulebook` has no dependency on `@lancer-vtt/compendium`, so the pack's own colocated
 * `eva-module.test.ts` cannot call `spawnMech` — this is the missing half, mirroring
 * `ms_type_i_flight_system`'s own engine/pack split (`typeIFlightElection.test.ts` /
 * `actionRegistryOverlayMint.test.ts`).
 *
 * ALL real: `spawnMech` over the real core compendium AND the real shipped
 * `packs/core-rulebook` sidecar, merged the way `WorldRooms.boot` merges it, with the encounter's
 * environment set through the REAL `set_environment` command via `applyEncounter` — never a
 * hand-stamped `EncounterState.environment` field, never a `pilotEffectIds`/`equippedSystems`
 * injection bypassing the freeze.
 *
 * **The browser-tier reach proof (the real TERRAIN picker driving this) is still owed.** This file
 * proves the engine reach only: a real spawned mech, in a real GM-set environment, gains Flying
 * through the real `resolveLifecycleTrigger`/`gatherSystemHandlers` path — never that a browser
 * player can reach the picker itself.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type PilotData } from "@lancer-vtt/domain";
import { SEED_OVERLAY } from "./effects";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { diceInputSource, resolveLifecycleTrigger } from "./resolve";
import { spawnMech } from "./spawn";
import { scriptedDiceSource } from "../dice";
import { unwrap } from "@lancer-vtt/shared";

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
const EVA = "ms_eva_module";

// ── the real shipped sidecar, merged the way WorldRooms.boot merges it (mirrors actionRegistryOverlayMint.test.ts) ──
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

function mechPilot(id: string, systems: string[]): PilotData {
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
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems }],
      },
    ],
    owner: "actor-1",
  };
}

const statusAdds = (steps: readonly { op: string }[]) =>
  steps.filter((s) => s.op === "status_add").map((s) => (s as unknown as { status: string }).status);

describe("Phase 6.2 — a real EVA-Module-carrying mech gains Flying in a real GM-set environment", () => {
  test("POSITIVE: real spawnMech + real set_environment(zero_g) + turn_start ⇒ Flying, through the real pipeline", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [EVA]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    // Confirm the real freeze actually carries the system where it lives — not injected for the test.
    expect(r.value.base.equippedSystems?.some((s) => s.id === EVA)).toBe(true);

    let state = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: r.value })).state;
    // The REAL wire command — the same one the TERRAIN window's Environment picker sends.
    state = unwrap(applyEncounter(state, { type: "set_environment", actorId: "gm", environment: "zero_g" })).state;

    const fired = resolveLifecycleTrigger({
      state,
      point: "turn_start",
      carriers: ["m1"],
      input: diceInputSource(scriptedDiceSource([])),
      overlay: MERGED,
    });
    if (!fired) throw new Error("expected turn_start to fire");
    expect(statusAdds(fired.steps)).toContain("Flying");
    const applied = unwrap(applyEncounter(state, fired.command));
    expect(applied.state.combatants.m1!.statuses.some((s) => s.name === "Flying")).toBe(true);
  });

  test("DISCRIMINATING NEGATIVE: the SAME real carrier, no environment ever set ⇒ turn_start grants nothing", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [EVA]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: r.value })).state;
    const fired = resolveLifecycleTrigger({
      state,
      point: "turn_start",
      carriers: ["m1"],
      input: diceInputSource(scriptedDiceSource([])),
      overlay: MERGED,
    });
    expect(fired === null || !statusAdds(fired.steps).includes("Flying")).toBe(true);
  });

  test("DISCRIMINATING NEGATIVE: a real mech WITHOUT the EVA Module, in the SAME real zero_g environment, gains nothing automatically", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", []), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    let state = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: r.value })).state;
    state = unwrap(applyEncounter(state, { type: "set_environment", actorId: "gm", environment: "zero_g" })).state;
    const fired = resolveLifecycleTrigger({
      state,
      point: "turn_start",
      carriers: ["m1"],
      input: diceInputSource(scriptedDiceSource([])),
      overlay: MERGED,
    });
    expect(fired === null || !statusAdds(fired.steps).includes("Flying")).toBe(true);
  });
});
