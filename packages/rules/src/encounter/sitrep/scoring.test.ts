/**
 * `controlScoreDelta` — pure per-round Control (Core p.268) scoring on small fixture boards.
 * Mirrors `zones.test.ts`/`status.test.ts`'s fixture-board pattern. No server, no dice.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  squareCell,
  emptyEncounter,
  applyEncounter,
  type Cell,
  type Combatant,
  type EncounterState,
  type SitrepConfig,
  type SitrepZone,
} from "@lancer-vtt/domain";
import { controlScoreDelta } from "./scoring";

type UnitArgs = { id: string; allegiance?: "pc" | "npc"; pos: Cell | null };
function unit(args: UnitArgs): Combatant {
  const { id, allegiance = "pc", pos } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance,
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(combatants: Combatant[], sitrep?: SitrepConfig): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  if (sitrep) s = { ...s, sitrep };
  return s;
}

// Four non-overlapping quadrant CZs, mirroring `seedSitrep`'s Control layout shape.
const NW: SitrepZone = { id: "cz-nw", kind: "control", rects: [{ x: 0, y: 0, w: 4, h: 4 }] };
const NE: SitrepZone = { id: "cz-ne", kind: "control", rects: [{ x: 10, y: 0, w: 4, h: 4 }] };
const SW: SitrepZone = { id: "cz-sw", kind: "control", rects: [{ x: 0, y: 10, w: 4, h: 4 }] };
const SE: SitrepZone = { id: "cz-se", kind: "control", rects: [{ x: 10, y: 10, w: 4, h: 4 }] };
const FOUR_CZS = [NW, NE, SW, SE];

function controlSitrep(zones: SitrepZone[]): SitrepConfig {
  return { type: "control", zones, roundLimit: 6 };
}

describe("controlScoreDelta", () => {
  test("no sitrep set ⇒ {pc:0, npc:0}", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 1) });
    const s = arena([pc]);
    expect(controlScoreDelta(s)).toEqual({ pc: 0, npc: 0 });
  });

  test("a non-Control sitrep (e.g. Holdout) ⇒ {pc:0, npc:0} — this fn is Control-only", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 1) });
    const sitrep: SitrepConfig = { type: "holdout", zones: [NW], roundLimit: 6 };
    const s = arena([pc], sitrep);
    expect(controlScoreDelta(s)).toEqual({ pc: 0, npc: 0 });
  });

  test("all four CZs empty/contested ⇒ {pc:0, npc:0}", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 1) });
    const npc = unit({ id: "n1", allegiance: "npc", pos: squareCell(1, 1) }); // contests NW with pc
    const s = arena([pc, npc], controlSitrep(FOUR_CZS));
    expect(controlScoreDelta(s)).toEqual({ pc: 0, npc: 0 });
  });

  test("pc controls exactly one CZ ⇒ +1 pc, 0 npc (no bonus)", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 1) }); // in NW only
    const s = arena([pc], controlSitrep(FOUR_CZS));
    expect(controlScoreDelta(s)).toEqual({ pc: 1, npc: 0 });
  });

  test("asymmetric split — pc controls two CZs, npc controls one ⇒ {pc:2, npc:1}", () => {
    const p1 = unit({ id: "p1", pos: squareCell(1, 1) }); // NW
    const p2 = unit({ id: "p2", pos: squareCell(11, 1) }); // NE
    const n1 = unit({ id: "n1", allegiance: "npc", pos: squareCell(1, 11) }); // SW
    const s = arena([p1, p2, n1], controlSitrep(FOUR_CZS));
    expect(controlScoreDelta(s)).toEqual({ pc: 2, npc: 1 });
  });

  test("pc controls all four CZs ⇒ 4 + 1 bonus = {pc:5, npc:0}", () => {
    const p1 = unit({ id: "p1", pos: squareCell(1, 1) }); // NW
    const p2 = unit({ id: "p2", pos: squareCell(11, 1) }); // NE
    const p3 = unit({ id: "p3", pos: squareCell(1, 11) }); // SW
    const p4 = unit({ id: "p4", pos: squareCell(11, 11) }); // SE
    const s = arena([p1, p2, p3, p4], controlSitrep(FOUR_CZS));
    expect(controlScoreDelta(s)).toEqual({ pc: 5, npc: 0 });
  });

  test("npc controls all four CZs ⇒ {pc:0, npc:5}", () => {
    const n1 = unit({ id: "n1", allegiance: "npc", pos: squareCell(1, 1) });
    const n2 = unit({ id: "n2", allegiance: "npc", pos: squareCell(11, 1) });
    const n3 = unit({ id: "n3", allegiance: "npc", pos: squareCell(1, 11) });
    const n4 = unit({ id: "n4", allegiance: "npc", pos: squareCell(11, 11) });
    const s = arena([n1, n2, n3, n4], controlSitrep(FOUR_CZS));
    expect(controlScoreDelta(s)).toEqual({ pc: 0, npc: 5 });
  });

  test("three-for-pc-one-contested ⇒ {pc:3, npc:0}, no all-four bonus (one CZ isn't pc's)", () => {
    const p1 = unit({ id: "p1", pos: squareCell(1, 1) }); // NW
    const p2 = unit({ id: "p2", pos: squareCell(11, 1) }); // NE
    const p3 = unit({ id: "p3", pos: squareCell(1, 11) }); // SW
    const pSE = unit({ id: "pSE", pos: squareCell(11, 11) }); // SE, contested by an npc
    const nSE = unit({ id: "nSE", allegiance: "npc", pos: squareCell(11, 11) });
    const s = arena([p1, p2, p3, pSE, nSE], controlSitrep(FOUR_CZS));
    expect(controlScoreDelta(s)).toEqual({ pc: 3, npc: 0 });
  });

  test("a single-CZ Control sitrep — controlling the one CZ also earns the all-of-them bonus", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 1) });
    const s = arena([pc], controlSitrep([NW]));
    expect(controlScoreDelta(s)).toEqual({ pc: 2, npc: 0 });
  });
});
