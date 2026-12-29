/**
 * `ll1-granted-reactions` 11.1: a compendium "Reaction" action (`ms_stasis_bolt:1`, Interdiction
 * Point) that the item's overlay answers as an offered prompt, an optional `triggered` clause of the
 * same name, has no row on the bar: it would only render as an unresolvable reaction. A real
 * `spawnMech` over the real core compendium carries the system; the overlay entry mirrors the shipped
 * one's shape.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { PilotData } from "@lancer-vtt/domain";
import { enumerateActions } from "./actionRegistry";
import { SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "./effects";
import { spawnMech } from "./spawn";

const compendium = loadCoreCompendium();
const STASIS_BOLT = "ms_stasis_bolt";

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

function boltRows(entry: OverlayEntry): string[] {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [STASIS_BOLT]: entry };
  const r = spawnMech({ combatantId: "m1", pilotData: pilot([STASIS_BOLT]), mechIdx: 0, compendium });
  if (!r.ok) throw new Error("spawn failed");
  return enumerateActions({ combatant: r.value, compendium, overlay })
    .map((row) => row.id)
    .filter((id) => id.startsWith(`${STASIS_BOLT}:`));
}

const charge = { kind: "action" as const, activation: "quick" as const, effect: [] };
const prompt = (name: string, optional: boolean) => ({ kind: "triggered" as const, on: "attack" as const, name, ...(optional ? { optional: true } : {}), effect: [] });

describe("compendium Reaction rows answered as prompts", () => {
  test("the Charge row stays; Interdiction Point, offered as a prompt, has no row", () => {
    expect(boltRows({ id: STASIS_BOLT, effects: [charge, prompt("Interdiction Point", true)] })).toEqual([`${STASIS_BOLT}:0`]);
  });

  test("without the same-named optional clause the row stays", () => {
    expect(boltRows({ id: STASIS_BOLT, effects: [charge] })).toEqual([`${STASIS_BOLT}:0`, `${STASIS_BOLT}:1`]);
    expect(boltRows({ id: STASIS_BOLT, effects: [charge, prompt("Something Else", true)] })).toEqual([`${STASIS_BOLT}:0`, `${STASIS_BOLT}:1`]);
    expect(boltRows({ id: STASIS_BOLT, effects: [charge, prompt("Interdiction Point", false)] })).toEqual([`${STASIS_BOLT}:0`, `${STASIS_BOLT}:1`]);
  });

  test("a row an action clause resolves stays, prompt or not", () => {
    expect(boltRows({ id: STASIS_BOLT, effects: [charge, { kind: "action", activation: "reaction", effect: [] }, prompt("Interdiction Point", true)] })).toEqual([`${STASIS_BOLT}:0`, `${STASIS_BOLT}:1`]);
  });
});
