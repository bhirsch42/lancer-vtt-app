/**
 * `ll1-invade-options` 2.3: a compendium "Invade"-activation action (`ms_neurospike:0`, `:1`) is an
 * unauthored advisory row on the bar until its item's overlay entry authors `invade_option`s; from
 * then on the tech cards' "Invade ›" rows offer it and the bar drops the row. A real `spawnMech`
 * over the real core compendium carries the system; only the overlay entry is synthetic (the real
 * one lands in Phase 4).
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { PilotData } from "@lancer-vtt/domain";
import { enumerateActions } from "./actionRegistry";
import { SEED_OVERLAY, type LoadedOverlay } from "./effects";
import { spawnMech } from "./spawn";

const compendium = loadCoreCompendium();
const NEUROSPIKE = "ms_neurospike";

function pilot(systems: string[]): PilotData {
  return {
    id: "p1",
    callsign: "p1",
    name: "p1",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "M1", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    owner: "actor-1",
  };
}

function barIds(overlay: LoadedOverlay): string[] {
  const r = spawnMech({ combatantId: "m1", pilotData: pilot([NEUROSPIKE]), mechIdx: 0, compendium });
  if (!r.ok) throw new Error("spawn failed");
  return enumerateActions({ combatant: r.value, compendium, overlay }).map((row) => row.id);
}

describe("compendium Invade-activation rows on the bar", () => {
  test("unauthored, neurospike's two Invade actions show as bar rows", () => {
    expect(barIds(SEED_OVERLAY)).toEqual(expect.arrayContaining([`${NEUROSPIKE}:0`, `${NEUROSPIKE}:1`]));
  });

  test("once the entry authors invade options, the bar drops them", () => {
    const overlay: LoadedOverlay = {
      ...SEED_OVERLAY,
      [NEUROSPIKE]: { id: NEUROSPIKE, effects: [{ kind: "invade_option", key: "shrike_code", label: "Shrike Code", effect: [] }] },
    };
    expect(barIds(overlay).filter((id) => id.startsWith(`${NEUROSPIKE}:`))).toEqual([]);
  });
});
