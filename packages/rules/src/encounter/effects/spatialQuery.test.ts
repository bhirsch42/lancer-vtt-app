/**
 * The **spatial-query seam** — the set-returning `enumerateArea`.
 *
 * Proves: (1) a `disk` selector intersects the template region against placed footprints;
 * (2) the `select` faction/class filter (ally/enemy/character) keys off `kind` via `sideOf`;
 * (3) the optional `where` predicate filters set members (candidate bound as `target`);
 * (4) `exclude_origin` drops the origin combatant (Burst); (5) `line`/`cone` reject-with-
 * warning (disk-only v1); (6) an objects selector returns the board's objects; (7) the
 * result is sorted by `id`; (8) grid-agnostic — the SAME selector runs on hex + square.
 */

import { describe, expect, test } from "bun:test";
import {
  hexCell,
  squareCell,
  emptyEncounter,
  type Cell,
  type Combatant,
  type CombatantKind,
  type EncounterState,
} from "@lancer-vtt/domain";
import { enumerateArea } from "./spatialQuery";
import type { AreaSelector } from "./atoms";

function actor(id: string, pos: Cell | null, kind: CombatantKind = "mech"): Combatant {
  return {
    id,
    kind,
    name: id,
    base: {
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

/** A hex arena with the given combatants (no reducer — the query reads state directly). */
function arena(grid: "2d-hex" | "2d-square", ...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena", grid);
  return { ...s, combatants: Object.fromEntries(cs.map((c) => [c.id, c])), order: cs.map((c) => c.id) };
}

const SELF = { self: "A", attacker: "A", target: undefined as string | undefined };

describe("enumerateArea — disk intersection + select filter", () => {
  test("Blast 1 at a site covers the combatants within distance 1, excludes those outside", () => {
    // A = self (mech). E1 at dist 1 (covered), E2 at dist 2 (outside a Blast 1).
    const s = arena("2d-hex", actor("A", hexCell(0, 0, 0)), actor("E1", hexCell(1, 0, -1), "npc"), actor("E2", hexCell(2, 0, -2), "npc"));
    const sel: AreaSelector = { shape: "disk", size: 1, origin: "site", select: "enemy" };
    const r = enumerateArea({ state: s, selector: sel, actors: SELF, site: hexCell(0, 0, 0) });
    expect(r.combatants.map((c) => c.id)).toEqual(["E1"]);
    expect(r.warnings).toEqual([]);
  });

  test("select enemy vs ally keys off kind/side (mech=pc, npc=npc)", () => {
    const s = arena("2d-hex", actor("A", hexCell(0, 0, 0)), actor("ALLY", hexCell(1, 0, -1), "mech"), actor("FOE", hexCell(0, 1, -1), "npc"));
    const site = hexCell(0, 0, 0);
    const enemies = enumerateArea({ state: s, selector: { shape: "disk", size: 1, origin: "site", select: "enemy" }, actors: SELF, site });
    const allies = enumerateArea({ state: s, selector: { shape: "disk", size: 1, origin: "site", select: "ally" }, actors: SELF, site });
    expect(enemies.combatants.map((c) => c.id)).toEqual(["FOE"]);
    // self (A) is a mech (ally side) and is within the disk, so ALLY + A both match.
    expect(allies.combatants.map((c) => c.id)).toEqual(["A", "ALLY"]);
  });

  test("select character returns every character regardless of side", () => {
    const s = arena("2d-hex", actor("A", hexCell(0, 0, 0)), actor("B", hexCell(1, 0, -1), "npc"), actor("C", hexCell(0, 1, -1), "mech"));
    const r = enumerateArea({ state: s, selector: { shape: "disk", size: 1, origin: "site", select: "character" }, actors: SELF, site: hexCell(0, 0, 0) });
    expect(r.combatants.map((c) => c.id)).toEqual(["A", "B", "C"]); // id-sorted
  });

  // A drone is folded into the canonical `isCharacter`: a blast/burst SHOULD hit a drone,
  // unlike an object/deployable.
  test("select character includes a drone (folded into the canonical isCharacter, D2) — a blast hits a drone", () => {
    const s = arena("2d-hex", actor("A", hexCell(0, 0, 0)), actor("D", hexCell(1, 0, -1), "drone"), actor("OBJ", hexCell(0, 1, -1), "object"));
    const r = enumerateArea({ state: s, selector: { shape: "disk", size: 1, origin: "site", select: "character" }, actors: SELF, site: hexCell(0, 0, 0) });
    expect(r.combatants.map((c) => c.id)).toEqual(["A", "D"]); // the drone is enumerated; the object is not.
  });

  test("origin self resolves to the self combatant's position", () => {
    const s = arena("2d-hex", actor("A", hexCell(5, 0, -5)), actor("E", hexCell(5, 1, -6), "npc"));
    const r = enumerateArea({ state: s, selector: { shape: "disk", size: 1, origin: "self", select: "enemy" }, actors: SELF });
    expect(r.combatants.map((c) => c.id)).toEqual(["E"]);
  });
});

describe("enumerateArea — where, exclude_origin, sorting", () => {
  test("the `where` predicate filters set members (candidate bound as target)", () => {
    const lockedOn: Combatant["statuses"] = [{ name: "Lock On", expiry: { kind: "until_removed" } }];
    const s = arena(
      "2d-hex",
      actor("A", hexCell(0, 0, 0)),
      { ...actor("E1", hexCell(1, 0, -1), "npc"), statuses: lockedOn },
      actor("E2", hexCell(0, 1, -1), "npc"),
    );
    const sel: AreaSelector = {
      shape: "disk",
      size: 1,
      origin: "site",
      select: "enemy",
      where: { op: "has_status", who: "target", status: "Lock On" },
    };
    const r = enumerateArea({ state: s, selector: sel, actors: SELF, site: hexCell(0, 0, 0) });
    expect(r.combatants.map((c) => c.id)).toEqual(["E1"]); // only the Locked-On enemy
  });

  test("exclude_origin drops the origin combatant (Burst), origin self", () => {
    const s = arena("2d-hex", actor("A", hexCell(0, 0, 0)), actor("B", hexCell(1, 0, -1), "mech"));
    const sel: AreaSelector = { shape: "disk", size: 1, origin: "self", select: "character", exclude_origin: true };
    const r = enumerateArea({ state: s, selector: sel, actors: SELF });
    expect(r.combatants.map((c) => c.id)).toEqual(["B"]); // A (the origin) excluded
  });

  test("exclude_target drops the resolution's own target from a self-origin disk, and only it", () => {
    const s = arena("2d-hex", actor("A", hexCell(0, 0, 0)), actor("HIT", hexCell(1, 0, -1), "npc"), actor("NEXT", hexCell(0, 1, -1), "npc"));
    const sel: AreaSelector = { shape: "disk", size: 1, origin: "self", select: "enemy", exclude_target: true };
    expect(enumerateArea({ state: s, selector: sel, actors: { ...SELF, target: "HIT" } }).combatants.map((c) => c.id)).toEqual(["NEXT"]);
    // The control: without the flag the just-hit target is in the set.
    expect(enumerateArea({ state: s, selector: { ...sel, exclude_target: false }, actors: { ...SELF, target: "HIT" } }).combatants.map((c) => c.id)).toEqual(["HIT", "NEXT"]);
  });

  test("result is sorted by id, not by insertion/order", () => {
    const s = arena("2d-hex", actor("zeta", hexCell(0, 0, 0), "npc"), actor("alpha", hexCell(1, 0, -1), "npc"));
    const r = enumerateArea({ state: s, selector: { shape: "disk", size: 1, origin: "site", select: "character" }, actors: { self: "alpha", attacker: "alpha" }, site: hexCell(0, 0, 0) });
    expect(r.combatants.map((c) => c.id)).toEqual(["alpha", "zeta"]);
  });
});

describe("enumerateArea — v1 cuts (warnings, never silent)", () => {
  test("line / cone reject-with-warning, return no targets", () => {
    const s = arena("2d-hex", actor("A", hexCell(0, 0, 0)), actor("E", hexCell(1, 0, -1), "npc"));
    for (const shape of ["line", "cone"] as const) {
      const r = enumerateArea({ state: s, selector: { shape, size: 3, origin: "site", select: "enemy" }, actors: SELF, site: hexCell(0, 0, 0) });
      expect(r.combatants).toEqual([]);
      expect(r.warnings.some((w) => w.includes(shape))).toBe(true);
    }
  });

  test("an objects selector returns the objects in the area; character_or_object returns both (ll1-readiness 2.8)", () => {
    const s = arena("2d-hex", actor("A", hexCell(0, 0, 0)), actor("M", hexCell(1, 0, -1), "mech"), actor("OBJ", hexCell(0, 1, -1), "object"));
    const both = enumerateArea({ state: s, selector: { shape: "disk", size: 1, origin: "site", select: "character_or_object" }, actors: SELF, site: hexCell(0, 0, 0) });
    expect(both.combatants.map((c) => c.id)).toEqual(["A", "M", "OBJ"]);
    expect(both.warnings).toEqual([]);
    const objects = enumerateArea({ state: s, selector: { shape: "disk", size: 1, origin: "site", select: "object" }, actors: SELF, site: hexCell(0, 0, 0) });
    expect(objects.combatants.map((c) => c.id)).toEqual(["OBJ"]);
  });

  test("an unresolvable origin (no site, unplaced) warns + returns nothing", () => {
    const s = arena("2d-hex", actor("A", null), actor("E", hexCell(1, 0, -1), "npc"));
    const r = enumerateArea({ state: s, selector: { shape: "disk", size: 1, origin: "site", select: "enemy" }, actors: SELF, site: undefined });
    expect(r.combatants).toEqual([]);
    expect(r.warnings.some((w) => w.includes("origin"))).toBe(true);
  });
});

describe("enumerateArea — grid-agnostic (the tagged-Position payoff)", () => {
  test("the SAME disk selector runs on a hex AND a square encounter", () => {
    // Hex: Blast 1 at origin covers the dist-1 neighbour.
    const hex = arena("2d-hex", actor("A", hexCell(0, 0, 0)), actor("E", hexCell(1, 0, -1), "npc"));
    const rHex = enumerateArea({ state: hex, selector: { shape: "disk", size: 1, origin: "site", select: "enemy" }, actors: SELF, site: hexCell(0, 0, 0) });
    expect(rHex.combatants.map((c) => c.id)).toEqual(["E"]);

    // Square: Blast 1 at origin covers the orthogonal neighbour (Chebyshev distance 1).
    const sq = arena("2d-square", actor("A", squareCell(0, 0)), actor("E", squareCell(1, 0), "npc"));
    const rSq = enumerateArea({ state: sq, selector: { shape: "disk", size: 1, origin: "site", select: "enemy" }, actors: SELF, site: squareCell(0, 0) });
    expect(rSq.combatants.map((c) => c.id)).toEqual(["E"]);
  });
});
