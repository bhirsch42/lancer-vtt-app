/**
 * The REAL-CARRIER reachability half of the
 * `optInActionRiders` projection proof. `optInActionRidersProjection.integration.test.ts` proves
 * the projection MECHANISM (a synthetic overlay talent, decoded off the wire the same way this
 * file does) but never proves that either of the two REAL shipped Boost-Flying carriers —
 * `ms_rapid_burst_jump_jet_system` (a mech SYSTEM) and `pg_mobility_hardsuit` (PILOT GEAR) — ever
 * reach it. That gap is the "mechanized but not reachable" trap: the
 * synthetic-fixture suite, the pure `previewOptInActionRiders` unit tests, AND
 * `pilotGearVectorMove.test.ts`'s engine-tier proof can all stay green while the checkbox never
 * appears for a real unit at the table, because none of them drive a REAL `spawnMech`/`spawnPilot`
 * through a REAL `EncounterRoom`'s broadcast.
 *
 * Real content, real spawn, real room — the same discipline `pilotGearVectorMove.test.ts` and
 * `tgAccurateRealSpawn.test.ts`'s END-TO-END suite use: `loadCoreCompendium()` for the real compendium, the real shipped
 * `packs/core-rulebook/sidecar` merged into `SEED_OVERLAY` the exact way `WorldRooms.boot` merges
 * it (`parseSidecar` → `requireSidecarContent` → `loadSidecarChain` → `mergeOverlays`), a real
 * `spawnMech`/`spawnPilot` carrying the real entry id, added to a real `EncounterRoom` via
 * `add_combatant`, read off the DECODED `encounter_change` wire payload a viewer's socket actually
 * receives (mirrors `optInActionRidersProjection.integration.test.ts`'s own `FakeSocket` shape —
 * never internal server state).
 *
 * Every positive assertion is paired with a same-projection negative control, because a bare
 * "the list is empty" assertion proves nothing without something
 * establishing the list would otherwise be populated: each carrier's combatant id is confirmed
 * PRESENT in the projection at all (rules out "never spawned"/"filtered out"), and the unrelated
 * `"overcharge"` action id is confirmed to carry no riders for that SAME combatant (rules out "the
 * probe dumps every rider under every key").
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { emptyEncounter, type PilotData, type ProjectedEncounterState } from "@lancer-vtt/domain";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  loadSidecarChain,
  mergeOverlays,
  parseSidecar,
  requireSidecarContent,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMech,
  spawnPilot,
  type SidecarFiles,
} from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

const EVEREST = "mf_standard_pattern_i_everest";
const RBJJ = "ms_rapid_burst_jump_jet_system";
const MOBILITY_HARDSUIT = "pg_mobility_hardsuit";

// `npc-features-fielded-roster` Phase 3.5+ folded `npcf_*`-keyed entries into
// `packs/core-rulebook/sidecar`, so the WHOLE-pack `requireSidecarContent` check below needs the
// purchased NPC `.lcp` merged in too, unrelated to this file's own facets — see
// `packs/core-rulebook/entries/pilot-gear/stealth-hardsuit.test.ts`'s identical fix. (No count named on purpose: the roster
// lane keeps landing entries. `requireSidecarContent` is the AUTHORING gate and still throws
// whole-pack — `decisions/0135`'s 2026-09-03 amendment made only the BOOT loader per-entry.)
const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);

// ── the real shipped sidecar, merged the way WorldRooms.boot merges it (mirrors
// pilotGearVectorMove.test.ts / tgAccurateRealSpawn.test.ts's own END-TO-END suite) ──
const SIDECAR_DIR = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  const overlayNames = readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"));
  for (const name of overlayNames) files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, compendium);
const MERGED = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

/** A level-2 GMS Everest whose active loadout equips `systems` directly (mirrors `pilotGearVectorMove.test.ts`'s `gearPilot` shape). */
function mechPilotWithSystems(id: string, systems: string[]): PilotData {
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

/** A level-2 pilot carrying `gear` (mirrors `pilotGearVectorMove.test.ts`'s `gearPilot`). */
function pilotWithGear(id: string, gear: string[]): PilotData {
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
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "actor-1",
  };
}

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

describe("optInActionRiders — REAL shipped carriers reach the projection (optional-effect-prompts Phase 4 Slice 3)", () => {
  test("a real spawnMech carrying ms_rapid_burst_jump_jet_system projects the EXACT Boost rider — key/name/label/default pinned, with paired negative controls", () => {
    const rbjjMech = unwrap(spawnMech({ combatantId: "A", pilotData: mechPilotWithSystems("p-a", [RBJJ]), mechIdx: 0, compendium }));
    // negative-space carrier: a real spawnMech with NO systems at all — rules out a projection
    // bug that dumps every rider onto every combatant regardless of what it actually carries.
    const plainMech = unwrap(spawnMech({ combatantId: "B", pilotData: mechPilotWithSystems("p-b", []), mechIdx: 0, compendium }));

    const room = new EncounterRoom({
      encounterId: "real-carriers-rbjj",
      initial: emptyEncounter("real-carriers-rbjj", "real-carriers-rbjj"),
      dice: scriptedDiceSource([]),
      overlay: MERGED,
      roleOf: (id) => (id === "gm" ? "gm" : "player"),
    });
    const gm = new FakeSocket();
    const alice = new FakeSocket();
    const gmId = room.join(gm, "gm");
    room.join(alice, "alice");

    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: rbjjMech } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: plainMech } });

    const aliceState = alice.last("encounter_change")!.state as ProjectedEncounterState;

    // PAIRED POSITIVE CONTROL 1: the carrier is genuinely present in the projection at all — a
    // bug that filtered it out entirely (never spawned, never broadcast) would produce the same
    // "no riders" shape the real assertion below is checking for, for the wrong reason.
    expect(aliceState.combatants["A"]).toBeDefined();

    // THE assertion: the exact shipped rider, keyed under "boost" — the real answer key a
    // client's `choices` map must carry for the engine gate to accept it.
    const boostRiders = aliceState.optInActionRiders?.["A"]?.["boost"];
    expect(boostRiders).toEqual([{ key: "optIn:rapid_burst_jump_jet_fly", name: "rapid_burst_jump_jet_fly", label: "Rapid Burst Jump Jet Fly", default: false }]);

    // PAIRED POSITIVE CONTROL 2: the SAME carrier's unrelated "overcharge" action id carries no
    // riders — rules out a probe that dumps every discovered rider under every action key.
    expect(aliceState.optInActionRiders?.["A"]?.["overcharge"]).toBeUndefined();

    // Negative-space carrier: a real mech with no systems at all gets no entry whatsoever.
    expect(aliceState.optInActionRiders?.["B"]).toBeUndefined();

    // GM sees the identical projection (GM visibility is a superset, never less).
    const gmState = gm.last("encounter_change")!.state as ProjectedEncounterState;
    expect(gmState.optInActionRiders?.["A"]?.["boost"]).toEqual(boostRiders);
  });

  test("a real spawnPilot carrying pg_mobility_hardsuit projects the EXACT Boost rider — key/name/label/default pinned, with paired negative controls", () => {
    const hardsuitPilot = unwrap(spawnPilot({ combatantId: "P", pilotData: pilotWithGear("p-p", [MOBILITY_HARDSUIT]), compendium }));
    // negative-space carrier: a real spawnPilot with no gear at all.
    const plainPilot = unwrap(spawnPilot({ combatantId: "Q", pilotData: pilotWithGear("p-q", []), compendium }));

    const room = new EncounterRoom({
      encounterId: "real-carriers-hardsuit",
      initial: emptyEncounter("real-carriers-hardsuit", "real-carriers-hardsuit"),
      dice: scriptedDiceSource([]),
      overlay: MERGED,
      roleOf: (id) => (id === "gm" ? "gm" : "player"),
    });
    const gm = new FakeSocket();
    const alice = new FakeSocket();
    const gmId = room.join(gm, "gm");
    room.join(alice, "alice");

    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: hardsuitPilot } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: plainPilot } });

    const aliceState = alice.last("encounter_change")!.state as ProjectedEncounterState;

    // PAIRED POSITIVE CONTROL 1: the carrier is genuinely present in the projection at all.
    expect(aliceState.combatants["P"]).toBeDefined();

    // THE assertion: the exact shipped rider, keyed under "boost".
    const boostRiders = aliceState.optInActionRiders?.["P"]?.["boost"];
    expect(boostRiders).toEqual([{ key: "optIn:mobility_hardsuit_fly", name: "mobility_hardsuit_fly", label: "Mobility Hardsuit Fly", default: false }]);

    // PAIRED POSITIVE CONTROL 2: the SAME carrier's unrelated "overcharge" action id carries no riders.
    expect(aliceState.optInActionRiders?.["P"]?.["overcharge"]).toBeUndefined();

    // Negative-space carrier: a real pilot with no gear at all gets no entry whatsoever.
    expect(aliceState.optInActionRiders?.["Q"]).toBeUndefined();

    const gmState = gm.last("encounter_change")!.state as ProjectedEncounterState;
    expect(gmState.optInActionRiders?.["P"]?.["boost"]).toEqual(boostRiders);
  });
});
