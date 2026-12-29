/**
 * `sitrepStatus` — fixture-board pins for the deathmatch verdict (unset `sitrep`) and the
 * four zone-scoring predicates (Control/Holdout/Gauntlet/Recon). Pure, no server, no dice.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { unwrap } from "@lancer-vtt/shared";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  squareCell,
  emptyEncounter,
  applyEncounter,
  freshActivation,
  isActor,
  type ActivationState,
  type Cell,
  type Combatant,
  type EncounterState,
  type SitrepConfig,
  type SitrepZone,
  type StatusInstance,
  customTerrainCell,
} from "@lancer-vtt/domain";
import { spawnNpc, type NpcClassBlock } from "../spawn";
import { sitrepStatus } from "./status";

type UnitArgs = {
  id: string;
  kind?: Combatant["kind"];
  allegiance?: "pc" | "npc";
  pos: Cell | null;
  hp?: number;
  statuses?: StatusInstance[];
};
function unit(args: UnitArgs): Combatant {
  const { id, kind = "mech", allegiance = kind === "mech" || kind === "pilot" ? "pc" : "npc", pos, hp = 10, statuses = [] } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      allegiance,
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
    },
    current: { hp, heat: 0 },
    statuses,
    pos,
  };
}

/** Build an `EncounterState` from combatants, an optional sitrep, and an activation override. */
function arena(args: {
  combatants: Combatant[];
  sitrep?: SitrepConfig;
  scores?: { pc: number; npc: number };
  activation?: ActivationState;
}): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of args.combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  if (args.activation) s = { ...s, activation: args.activation };
  if (args.sitrep) s = { ...s, sitrep: args.sitrep };
  if (args.scores) s = { ...s, sitrepProgress: { scores: args.scores } };
  return s;
}

/** Activation with every combatant's turn already spent this round — `roundComplete` reads true. */
function completedRound(round: number, combatants: Combatant[]): ActivationState {
  return { ...freshActivation("pc", round), activated: combatants.filter(isActor).map((c) => c.id) };
}

const CZ: SitrepZone = { id: "cz", kind: "control", rects: [{ x: 0, y: 0, w: 4, h: 4 }] };

describe("sitrepStatus — deathmatch (unset sitrep)", () => {
  test("both sides have a living actor ⇒ active", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 1) });
    const npc = unit({ id: "n1", kind: "npc", pos: squareCell(2, 2) });
    const s = arena({ combatants: [pc, npc] });
    expect(sitrepStatus(s)).toEqual({ phase: "active" });
  });

  test("npc side wiped (zero npc combatants at all) ⇒ decided, pc wins", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 1) });
    const s = arena({ combatants: [pc] });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "pc" });
  });

  test("pc side wiped (its only mech destroyed) ⇒ decided, npc wins", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 1), statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] });
    const npc = unit({ id: "n1", kind: "npc", pos: squareCell(2, 2) });
    const s = arena({ combatants: [pc, npc] });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("a Destroyed mech at hp > 0 does not count as a living actor (isAble, not just hp>0)", () => {
    // hp stays 10 (Structure damage overflows HP back to full) — only the Destroyed status
    // marker drops it out of the able pool, matching `isAble`'s own documented contract.
    const pc = unit({ id: "p1", pos: squareCell(1, 1), hp: 10, statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] });
    const npc = unit({ id: "n1", kind: "npc", pos: squareCell(2, 2) });
    const s = arena({ combatants: [pc, npc] });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("ejected-pilot-still-alive keeps the side alive: mech destroyed, its ejected pilot is a separate living combatant ⇒ still active", () => {
    const wreckedMech = unit({ id: "m1", kind: "mech", pos: squareCell(1, 1), statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] });
    const ejectedPilot = unit({ id: "m1-pilot", kind: "pilot", allegiance: "pc", pos: squareCell(1, 2) });
    const npc = unit({ id: "n1", kind: "npc", pos: squareCell(2, 2) });
    const s = arena({ combatants: [wreckedMech, ejectedPilot, npc] });
    expect(sitrepStatus(s)).toEqual({ phase: "active" });
  });

  test("both sides wiped at once ⇒ decided, draw", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 1), statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] });
    const npc = unit({ id: "n1", kind: "npc", pos: squareCell(2, 2), statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] });
    const s = arena({ combatants: [pc, npc] });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "draw" });
  });

  test("a drone alone on a side does not count as a living actor (isActor excludes drone)", () => {
    const pcDrone = unit({ id: "d1", kind: "drone", allegiance: "pc", pos: squareCell(1, 1) });
    const npc = unit({ id: "n1", kind: "npc", pos: squareCell(2, 2) });
    const s = arena({ combatants: [pcDrone, npc] });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });
});

describe("sitrepStatus — a SET sitrep is not short-circuited by deathmatch elimination", () => {
  test("Control runs to its own roundLimit even with one side wholly wiped mid-fight", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 1), statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] });
    const sitrep: SitrepConfig = { type: "control", zones: [CZ], roundLimit: 6 };
    const s = arena({ combatants: [pc], sitrep, scores: { pc: 0, npc: 0 }, activation: freshActivation("pc", 3) });
    // Round 3 of 6 — Control doesn't consult liveness at all, only sitrepProgress + the round cap.
    expect(sitrepStatus(s)).toEqual({ phase: "active", scores: { pc: 0, npc: 0 }, roundsRemaining: 3 });
  });
});

describe("sitrepStatus — Control (Core p.268)", () => {
  const sitrep: SitrepConfig = { type: "control", zones: [CZ], roundLimit: 6 };

  test("before the round-6 boundary ⇒ active, scores + roundsRemaining populated", () => {
    const s = arena({ combatants: [], sitrep, scores: { pc: 2, npc: 1 }, activation: freshActivation("pc", 4) });
    expect(sitrepStatus(s)).toEqual({ phase: "active", scores: { pc: 2, npc: 1 }, roundsRemaining: 2 });
  });

  test("at round 6, still mid-round (not roundComplete) ⇒ active", () => {
    const stillUnacted = unit({ id: "p1", pos: squareCell(1, 1) });
    const s = arena({
      combatants: [stillUnacted],
      sitrep,
      scores: { pc: 3, npc: 2 },
      activation: freshActivation("pc", 6),
    });
    expect(sitrepStatus(s)).toEqual({ phase: "active", scores: { pc: 3, npc: 2 }, roundsRemaining: 0 });
  });

  test("at round 6, fully complete, pc > npc ⇒ decided, pc wins", () => {
    const done = unit({ id: "p1", pos: squareCell(1, 1) });
    const s = arena({ combatants: [done], sitrep, scores: { pc: 4, npc: 2 }, activation: completedRound(6, [done]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "pc", scores: { pc: 4, npc: 2 } });
  });

  test("at round 6, fully complete, npc > pc ⇒ decided, npc wins", () => {
    const done = unit({ id: "p1", pos: squareCell(1, 1) });
    const s = arena({ combatants: [done], sitrep, scores: { pc: 1, npc: 5 }, activation: completedRound(6, [done]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc", scores: { pc: 1, npc: 5 } });
  });

  test("at round 6, fully complete, tied score ⇒ decided, draw", () => {
    const done = unit({ id: "p1", pos: squareCell(1, 1) });
    const s = arena({ combatants: [done], sitrep, scores: { pc: 3, npc: 3 }, activation: completedRound(6, [done]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "draw", scores: { pc: 3, npc: 3 } });
  });

  test("round already advanced past the cap (round 7) ⇒ decided regardless of roundComplete", () => {
    const stillUnacted = unit({ id: "p1", pos: squareCell(1, 1) });
    const s = arena({ combatants: [stillUnacted], sitrep, scores: { pc: 4, npc: 1 }, activation: freshActivation("pc", 7) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "pc", scores: { pc: 4, npc: 1 } });
  });
});

describe("sitrepStatus — Holdout (Core p.272)", () => {
  const sitrep: SitrepConfig = { type: "holdout", zones: [{ id: "cz-holdout", kind: "control", rects: [{ x: 0, y: 0, w: 5, h: 5 }] }], roundLimit: 6 };

  test("2 enemies in the CZ ⇒ score 4-2=2 ≥ 1 ⇒ decided, pc wins", () => {
    const e1 = unit({ id: "e1", kind: "npc", pos: squareCell(1, 1) });
    const e2 = unit({ id: "e2", kind: "npc", pos: squareCell(2, 2) });
    const s = arena({ combatants: [e1, e2], sitrep, activation: completedRound(6, [e1, e2]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "pc" });
  });

  test("4+ enemies in the CZ ⇒ score ≤ 0 < 1 ⇒ decided, enemy wins", () => {
    const enemies = [0, 1, 2, 3].map((i) => unit({ id: `e${i}`, kind: "npc", pos: squareCell(i, 0) }));
    const s = arena({ combatants: enemies, sitrep, activation: completedRound(6, enemies) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("before the boundary ⇒ active with roundsRemaining, no winner", () => {
    const s = arena({ combatants: [], sitrep, activation: freshActivation("pc", 2) });
    expect(sitrepStatus(s)).toEqual({ phase: "active", roundsRemaining: 4 });
  });
});

describe("sitrepStatus — Gauntlet (Core p.271), weighted with REAL spawned NPCs", () => {
  const FIXTURES = join(import.meta.dir, "..", "..", "..", "..", "compendium", "test", "fixtures");
  const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp"))))]);
  const aceClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_ace")!;

  function spawnedNpc(id: string, templateIds: string[], pos: Cell): Combatant {
    const r = spawnNpc({ combatantId: id, npcClass: aceClass, tier: 1, compendium: v3, templateIds });
    const c = unwrap(r);
    return { ...c, pos };
  }

  const sitrep: SitrepConfig = { type: "gauntlet", zones: [{ id: "cz-edz", kind: "control", rects: [{ x: 0, y: 0, w: 10, h: 10 }] }], roundLimit: 8 };

  test("1 PC vs. a REAL spawned ULTRA (weight 4) ⇒ 1 ≤ 4 ⇒ enemy wins", () => {
    const pc = unit({ id: "p1", pos: squareCell(0, 0) });
    const ultra = spawnedNpc("u1", ["npct_ultra"], squareCell(1, 1));
    expect(ultra.templateIds).toEqual(["npct_ultra"]);
    const s = arena({ combatants: [pc, ultra], sitrep, activation: completedRound(8, [pc, ultra]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("3 PCs vs. a REAL spawned ELITE (weight 2) ⇒ 3 > 2 ⇒ pc wins", () => {
    const pcs = [0, 1, 2].map((i) => unit({ id: `p${i}`, pos: squareCell(i, 0) }));
    const elite = spawnedNpc("e1", ["npct_elite"], squareCell(0, 1));
    expect(elite.templateIds).toEqual(["npct_elite"]);
    const s = arena({ combatants: [...pcs, elite], sitrep, activation: completedRound(8, [...pcs, elite]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "pc" });
  });

  test("1 PC vs. a REAL spawned GRUNT (weight 1/4) ⇒ 1 > 0.25 ⇒ pc wins", () => {
    const pc = unit({ id: "p1", pos: squareCell(0, 0) });
    // npct_grunt's Chaff/Weak overwrite HP to 1 but that's irrelevant here — weighting is
    // purely `templateIds`-keyed, not stat-derived.
    const grunt = spawnedNpc("g1", ["npct_grunt"], squareCell(1, 1));
    expect(grunt.templateIds).toEqual(["npct_grunt"]);
    const s = arena({ combatants: [pc, grunt], sitrep, activation: completedRound(8, [pc, grunt]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "pc" });
  });

  test("1 PC vs. a REAL standard (no template) NPC (weight 1) ⇒ 1 ≤ 1 (tie) ⇒ enemy wins (RAW: enemy ≥ PCs)", () => {
    const pc = unit({ id: "p1", pos: squareCell(0, 0) });
    const standard = spawnedNpc("s1", [], squareCell(1, 1));
    expect(standard.templateIds).toBeUndefined();
    const s = arena({ combatants: [pc, standard], sitrep, activation: completedRound(8, [pc, standard]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("before the round-8 boundary ⇒ active with roundsRemaining", () => {
    const s = arena({ combatants: [], sitrep, activation: freshActivation("pc", 5) });
    expect(sitrepStatus(s)).toEqual({ phase: "active", roundsRemaining: 3 });
  });
});

describe("sitrepStatus — Recon(-visible) (Core p.273)", () => {
  const trueCz: SitrepZone = { id: "cz-true", kind: "control", rects: [{ x: 0, y: 0, w: 4, h: 4 }], hidden: true };
  const decoyCz: SitrepZone = { id: "cz-decoy", kind: "control", rects: [{ x: 10, y: 10, w: 4, h: 4 }] };
  const sitrep: SitrepConfig = { type: "recon", zones: [trueCz, decoyCz], roundLimit: 6 };

  test("PCs control the True CZ at the boundary ⇒ decided, pc wins", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 1) });
    const s = arena({ combatants: [pc], sitrep, activation: completedRound(6, [pc]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "pc" });
  });

  test("PCs sit in the decoy CZ (not the True CZ) ⇒ decided, enemy wins", () => {
    const pc = unit({ id: "p1", pos: squareCell(11, 11) });
    const s = arena({ combatants: [pc], sitrep, activation: completedRound(6, [pc]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("enemy controls the True CZ ⇒ decided, enemy wins", () => {
    const npc = unit({ id: "n1", kind: "npc", pos: squareCell(1, 1) });
    const s = arena({ combatants: [npc], sitrep, activation: completedRound(6, [npc]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("before the boundary ⇒ active with roundsRemaining", () => {
    const s = arena({ combatants: [], sitrep, activation: freshActivation("pc", 1) });
    expect(sitrepStatus(s)).toEqual({ phase: "active", roundsRemaining: 5 });
  });
});

describe("sitrepStatus — Escort/Extraction (Core pp. 269–270, Phase 4.2)", () => {
  const EZ: SitrepZone = { id: "ez", kind: "extraction", rects: [{ x: 10, y: 10, w: 4, h: 4 }] };
  const sitrep: SitrepConfig = { type: "escort", zones: [EZ], roundLimit: 8, objectiveId: "obj" };

  function objective(pos: Cell | null, hp = 10): Combatant {
    return {
      id: "obj",
      kind: "object",
      name: "Objective",
      base: { allegiance: "npc", maxHp: 10, armor: 0, evasion: 10, edef: 10, speed: 0, size: 1},
      current: { hp },
      statuses: [],
      pos,
    };
  }

  test("objective in the EZ, adjacent to a PC, adjacent to no enemy ⇒ decided, pc wins", () => {
    const obj = objective(squareCell(11, 11));
    const pc = unit({ id: "p1", pos: squareCell(11, 12) }); // distance 1 — adjacent
    const s = arena({ combatants: [obj, pc], sitrep, activation: freshActivation("pc", 3) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "pc" });
  });

  test("objective in the EZ, adjacent to a PC, but ALSO adjacent to an enemy ⇒ not yet a pc win (active)", () => {
    const obj = objective(squareCell(11, 11));
    const pc = unit({ id: "p1", pos: squareCell(11, 12) });
    const enemy = unit({ id: "n1", kind: "npc", pos: squareCell(12, 11) });
    const s = arena({ combatants: [obj, pc, enemy], sitrep, activation: freshActivation("pc", 3) });
    expect(sitrepStatus(s)).toEqual({ phase: "active", roundsRemaining: 5 });
  });

  test("objective in the EZ, adjacent to a PC, ALSO adjacent to an enemy, AND the round cap is reached ⇒ enemy wins", () => {
    const obj = objective(squareCell(11, 11));
    const pc = unit({ id: "p1", pos: squareCell(11, 12) });
    const enemy = unit({ id: "n1", kind: "npc", pos: squareCell(12, 11) });
    const s = arena({ combatants: [obj, pc, enemy], sitrep, activation: completedRound(8, [pc, enemy]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("objective destroyed (0 HP) ⇒ decided, draw — even mid-fight, well before the round cap", () => {
    const obj = objective(squareCell(1, 1), 0);
    const pc = unit({ id: "p1", pos: squareCell(1, 2) });
    const s = arena({ combatants: [obj, pc], sitrep, activation: freshActivation("pc", 2) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "draw" });
  });

  test("objective removed from the field (objectiveId no longer in state.combatants) ⇒ decided, draw", () => {
    const pc = unit({ id: "p1", pos: squareCell(1, 2) });
    const s = arena({ combatants: [pc], sitrep, activation: freshActivation("pc", 2) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "draw" });
  });

  test("objective adjacent to a PC but NOT in the EZ ⇒ active", () => {
    const obj = objective(squareCell(1, 1));
    const pc = unit({ id: "p1", pos: squareCell(1, 2) });
    const s = arena({ combatants: [obj, pc], sitrep, activation: freshActivation("pc", 2) });
    expect(sitrepStatus(s)).toEqual({ phase: "active", roundsRemaining: 6 });
  });

  test("round cap reached, objective never extracted (still active, not in EZ) ⇒ enemy wins", () => {
    const obj = objective(squareCell(1, 1));
    const pc = unit({ id: "p1", pos: squareCell(1, 2) });
    const s = arena({ combatants: [obj, pc], sitrep, activation: completedRound(8, [pc]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("objectiveId unset (not yet spawned/linked) ⇒ active, skips the draw check", () => {
    const unlinked: SitrepConfig = { type: "escort", zones: [EZ], roundLimit: 8 };
    const s = arena({ combatants: [], sitrep: unlinked, activation: freshActivation("pc", 1) });
    expect(sitrepStatus(s)).toEqual({ phase: "active", roundsRemaining: 7 });
  });

  test("objectiveId unset AND round cap reached ⇒ enemy wins (the round cap still applies)", () => {
    const unlinked: SitrepConfig = { type: "escort", zones: [EZ], roundLimit: 8 };
    const pc = unit({ id: "p1", pos: squareCell(1, 1) });
    const s = arena({ combatants: [pc], sitrep: unlinked, activation: completedRound(8, [pc]) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("Extraction (10-round cap) — same predicate, different round limit: active at round 9, decided at round 10", () => {
    const extractionSitrep: SitrepConfig = { type: "extraction", zones: [EZ], roundLimit: 10, objectiveId: "obj" };
    const obj = objective(squareCell(1, 1));
    const pc = unit({ id: "p1", pos: squareCell(1, 2) });
    const midFight = arena({ combatants: [obj, pc], sitrep: extractionSitrep, activation: freshActivation("pc", 9) });
    expect(sitrepStatus(midFight)).toEqual({ phase: "active", roundsRemaining: 1 });
    const capped = arena({ combatants: [obj, pc], sitrep: extractionSitrep, activation: completedRound(10, [pc]) });
    expect(sitrepStatus(capped)).toEqual({ phase: "decided", winner: "npc" });
  });
});

// ── `clear` — the homebrew seventh sitrep ────────────────────────────────────────────────────────
//
// The full cell-by-cell obstruction matrix lives in `clearance.test.ts`; these pin the three
// things only the PREDICATE decides — the win arm, the rig-lost loss arm, and the deliberate
// absence of a round cap.

describe("sitrepStatus — clear (terraformer)", () => {
  const LZ: SitrepZone = { id: "lz", kind: "clear", rects: [{ x: 0, y: 0, w: 3, h: 3 }] };
  const sitrep: SitrepConfig = { type: "clear", zones: [LZ], roundLimit: 99, objectiveId: "rig" };

  /** The terraforming rig — a size-4 NPC, tough and killable. */
  function rig(overrides: Partial<Combatant> = {}): Combatant {
    const base = unit({ id: "rig", kind: "npc", allegiance: "pc", pos: squareCell(8, 8) });
    return { ...base, base: { ...base.base, size: 4, maxHp: 60 }, current: { hp: 60, heat: 0 }, ...overrides };
  }

  /** A rubble cell inside the LZ — the thing the rig has to bulldoze. */
  function rubbleAt(s: EncounterState, x: number, y: number): EncounterState {
    return { ...s, terrain: { ...s.terrain, [`${x},${y}`]: customTerrainCell({ blocksMovement: true }) } };
  }

  test("flat landing zone + live rig ⇒ pc wins", () => {
    const s = arena({ combatants: [rig()], sitrep, activation: freshActivation("pc", 1) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "pc" });
  });

  test("one obstructed cell left ⇒ still active (and NO roundsRemaining — there is no clock)", () => {
    const s = rubbleAt(arena({ combatants: [rig()], sitrep, activation: freshActivation("pc", 1) }), 1, 1);
    expect(sitrepStatus(s)).toEqual({ phase: "active" });
  });

  test("ruling 5 — the rig destroyed with ground still to clear ⇒ npc wins (a LOSS, not a draw)", () => {
    const dead = rig({ current: { hp: 0, heat: 0 } });
    const s = rubbleAt(arena({ combatants: [dead], sitrep, activation: freshActivation("pc", 1) }), 1, 1);
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("ruling 5 — the rig REMOVED from the roster reads the same as destroyed", () => {
    const s = rubbleAt(arena({ combatants: [], sitrep, activation: freshActivation("pc", 1) }), 1, 1);
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "npc" });
  });

  test("pc-win is checked BEFORE the loss arm — a rig wrecked on a finished job still wins", () => {
    const dead = rig({ current: { hp: 0, heat: 0 } });
    const s = arena({ combatants: [dead], sitrep, activation: freshActivation("pc", 1) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "pc" });
  });

  test("ruling 6 — NO round cap: round 99 with ground left is still active", () => {
    const r = rig();
    const s = rubbleAt(arena({ combatants: [r], sitrep, activation: completedRound(99, [r]) }), 1, 1);
    expect(sitrepStatus(s)).toEqual({ phase: "active" });
  });

  test("ruling 6 — an eliminated pc side does NOT decide a set sitrep (the deathmatch branch is unset-only)", () => {
    // No pc combatant at all, rig unlinked: the six printed sitreps ignore liveness and
    // so does this one. Ground still obstructed ⇒ active, not an npc win.
    const unlinked: SitrepConfig = { type: "clear", zones: [LZ], roundLimit: 99 };
    const s = rubbleAt(arena({ combatants: [], sitrep: unlinked, activation: freshActivation("pc", 1) }), 1, 1);
    expect(sitrepStatus(s)).toEqual({ phase: "active" });
  });

  test("no clear-kind zone authored yet ⇒ active, never a vacuous instant win", () => {
    const empty: SitrepConfig = { type: "clear", zones: [], roundLimit: 99, objectiveId: "rig" };
    const s = arena({ combatants: [rig()], sitrep: empty, activation: freshActivation("pc", 1) });
    expect(sitrepStatus(s)).toEqual({ phase: "active" });
  });

  test("standing hostiles in the zone do not hold the win off (ruling 6's endless waves)", () => {
    const wave = [
      unit({ id: "n1", kind: "npc", pos: squareCell(0, 0) }),
      unit({ id: "n2", kind: "npc", pos: squareCell(2, 2) }),
    ];
    const s = arena({ combatants: [rig(), ...wave], sitrep, activation: freshActivation("pc", 1) });
    expect(sitrepStatus(s)).toEqual({ phase: "decided", winner: "pc" });
  });
});
