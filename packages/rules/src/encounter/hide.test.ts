/**
 * Hide rules-core tests — the pure, deterministic floor for
 * the stealth action: the cover auto-check both ways, the Hide step builder, and the two reveal
 * triggers (post-attack + turn-end-if-exposed) as pure observers. No server, no dice — these
 * assert the status flip / verdict directly off `checkHideCover` / `hideSteps` / the observers.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  squareCell,
  emptyEncounter,
  applyEncounter,
  applyResolved,
  invertSteps,
  HIDDEN_STATUS,
  INVISIBLE_STATUS,
  PROWLING_STATUS,
  type AreaEffect,
  type Cell,
  type Combatant,
  type EncounterState,
  customTerrainCell,
} from "@lancer-vtt/domain";
import { checkHideCover, hideSteps, clearHiddenSteps, revealExposedAtTurnEndSteps, revealExposedHiddenSteps } from "./hide";
import { revealOnAttackObserver, coverDestroyedObserver } from "./attackObservers";

type UnitArgs = { id: string; kind?: Combatant["kind"]; pos: Cell | null; hidden?: boolean; invisible?: boolean };
function unit(args: UnitArgs): Combatant {
  const { id, kind = "mech", pos, hidden = false, invisible = false } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
    },
    current: { hp: 10, heat: 0 },
    statuses: [
      ...(hidden ? [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } as const }] : []),
      ...(invisible ? [{ name: INVISIBLE_STATUS, expiry: { kind: "until_removed" } as const }] : []),
    ],
    pos,
  };
}

function arena(cs: Combatant[], terrain: Array<{ cell: Cell; cover: "soft" | "hard"; block?: boolean }> = []): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  for (const t of terrain) {
    s = unwrap(applyEncounter(s, {
      type: "set_terrain",
      actorId: "gm",
      cell: t.cell,
      terrain: customTerrainCell({ cover: t.cover, ...(t.block ? { blocksSight: true } : {}) }),
    })).state;
  }
  return s;
}

describe("checkHideCover (Phase 2.1 — the cover auto-check)", () => {
  test("REJECTS when a hostile has a fully clear line with no cover (in the open)", () => {
    // Mech hider at (0,0); a hostile NPC at (3,0) with a clean sightline, no terrain.
    const s = arena([unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })]);
    const v = checkHideCover(s, "H");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("in the open");
  });

  test("ALLOWS when soft cover sits on the line from every hostile (behind cover)", () => {
    // A soft-cover cell at (1,0) on the spine between the hostile and the hider ⇒ cover !== "none".
    const s = arena(
      [unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })],
      [{ cell: squareCell(1, 0), cover: "soft" }],
    );
    expect(checkHideCover(s, "H").ok).toBe(true);
  });

  test("ALLOWS when concealed (sightline blocked) and when there are no hostiles", () => {
    const blocked = arena(
      [unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })],
      [{ cell: squareCell(1, 0), cover: "soft", block: true }],
    );
    expect(checkHideCover(blocked, "H").ok).toBe(true);
    // A friendly mech with a clear line is NOT a hostile — Hide still allowed.
    const allies = arena([unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "A", pos: squareCell(3, 0) })]);
    expect(checkHideCover(allies, "H").ok).toBe(true);
  });

  test("REJECTS an unplaced hider (can't measure cover)", () => {
    const s = arena([unit({ id: "H", pos: null }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })]);
    expect(checkHideCover(s, "H").ok).toBe(false);
  });

  // ── Invisible relaxation (RAW Core p.77) ────────────────────────────────────────────
  test("Invisible: ALLOWS Hide with NO cover at all — a hostile with a fully clear line no longer rejects", () => {
    // The exact fixture the first test in this block REJECTS (a hostile with a clean sightline,
    // no terrain) — the only variable changed is the hider carrying Invisible.
    const s = arena([unit({ id: "H", pos: squareCell(0, 0), invisible: true }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })]);
    expect(checkHideCover(s, "H")).toEqual({ ok: true, value: undefined });
  });

  test("Invisible still REJECTS an unplaced hider — it excuses cover, not being off the map", () => {
    const s = arena([unit({ id: "H", pos: null, invisible: true }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })]);
    expect(checkHideCover(s, "H").ok).toBe(false);
  });

  test("a non-Invisible hider in the identical exposed fixture still REJECTS (the legal set stays intact)", () => {
    const s = arena([unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })]);
    expect(checkHideCover(s, "H").ok).toBe(false);
  });

  // ── occupancy floor widening ──────────────────────────────────────────────────────────
  // `checkHideCover` routes through `terrainVisibility`, so it inherits the occupancy
  // floor for free: a hider standing ON a cover cell gets soft cover even against a
  // hostile with an otherwise fully clear line (the exact fixture the first test in this
  // block REJECTS — the only variable changed is where the cover cell sits).
  test("ALLOWS a hider standing ON a soft-cover cell, otherwise in the open — the Hide gate widening (D9, intended)", () => {
    const s = arena(
      [unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })],
      [{ cell: squareCell(0, 0), cover: "soft" }],
    );
    expect(checkHideCover(s, "H").ok).toBe(true);
  });

  // ── `checkHideCover` reads `.cover`, not just `.visible` — the ONLY `terrainVisibility` call in
  // this file, so it's the occupancy-floor widening's gate-side twin for AREA effects
  // (`checkHideCover` is the single function every Hide gate-side site routes through). This test
  // fails without `areaEffects: state.areaEffects` threaded into the call above.
  test("ALLOWS a hider standing INSIDE a live area effect (built via `area_add` through the reducer), otherwise in the open", () => {
    const s0 = arena([unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })]);
    const cloud: AreaEffect = { id: "cloud-1", origin: squareCell(0, 0), shape: "disk", size: 1, grants: "soft_cover", source: "H", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 0 };
    const s = unwrap(applyEncounter(s0, { type: "apply_resolved", actorId: "gm", steps: [{ op: "area_add", area: cloud }] })).state;
    expect(checkHideCover(s, "H").ok).toBe(true);
    // Sanity: the SAME fixture without the area (the first test in this block) REJECTS.
    expect(checkHideCover(s0, "H").ok).toBe(false);
  });
});

describe("hideSteps (Phase 2.1 — the Hide resolution)", () => {
  test("lands Hidden (until_removed) and round-trips through applyResolved + inverse", () => {
    const s = arena([unit({ id: "H", pos: squareCell(0, 0) })]);
    const steps = hideSteps(s, "H");
    expect(steps).toEqual([{ op: "status_add", target: "H", status: HIDDEN_STATUS, expiry: { kind: "until_removed" } }]);
    const fwd = applyResolved(s, steps);
    expect(fwd.combatants["H"]!.statuses.some((x) => x.name === HIDDEN_STATUS)).toBe(true);
    const back = applyResolved(fwd, invertSteps(steps));
    expect(back).toEqual(s);
  });

  test("is idempotent — already-Hidden yields no step", () => {
    const s = arena([unit({ id: "H", pos: squareCell(0, 0), hidden: true })]);
    expect(hideSteps(s, "H")).toEqual([]);
  });
});

describe("reveal triggers (Phase 2.2 — pure observers)", () => {
  test("clearHiddenSteps emits a remove only for a Hidden combatant", () => {
    const s = arena([unit({ id: "H", pos: squareCell(0, 0), hidden: true }), unit({ id: "P", pos: squareCell(1, 0) })]);
    expect(clearHiddenSteps(s.combatants["H"])).toEqual([
      { op: "status_remove", target: "H", status: HIDDEN_STATUS },
    ]);
    expect(clearHiddenSteps(s.combatants["P"])).toEqual([]);
  });

  test("reveal-on-attack clears Hidden on the attacker (and is a no-op when not Hidden)", () => {
    const s = arena([unit({ id: "H", pos: squareCell(0, 0), hidden: true }), unit({ id: "P", pos: squareCell(1, 0) })]);
    expect(revealOnAttackObserver.observe({ state: s, attacker: "H" })).toEqual([
      { op: "status_remove", target: "H", status: HIDDEN_STATUS },
    ]);
    expect(revealOnAttackObserver.observe({ state: s, attacker: "P" })).toEqual([]);
  });

  test("reveal-at-turn-end clears Hidden when exposed, but NOT while still covered", () => {
    // Exposed: a Hidden hider with a hostile on a clean line ⇒ turn-end reveal fires.
    const exposed = arena([unit({ id: "H", pos: squareCell(0, 0), hidden: true }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })]);
    expect(revealExposedAtTurnEndSteps(exposed, "H")).toEqual([
      { op: "status_remove", target: "H", status: HIDDEN_STATUS },
    ]);
    // Still covered: same board with soft cover on the line ⇒ stays Hidden (no step).
    const covered = arena(
      [unit({ id: "H", pos: squareCell(0, 0), hidden: true }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })],
      [{ cell: squareCell(1, 0), cover: "soft" }],
    );
    expect(revealExposedAtTurnEndSteps(covered, "H")).toEqual([]);
    // A non-Hidden unit's turn end is always a no-op.
    expect(revealExposedAtTurnEndSteps(exposed, "E")).toEqual([]);
  });

  // The turn-end twin of the occupancy-floor widening above: a Hidden unit standing ON a
  // soft-cover cell — otherwise the fixture the FIRST case in this test reveals — now stays
  // covered through `checkHideCover`'s own widening, so `revealExposedAtTurnEndSteps` leaves it alone.
  test("occupancy floor widening (D9): a Hidden unit standing ON a soft-cover cell is NOT revealed at its own turn-end", () => {
    const onCoverCell = arena(
      [unit({ id: "H", pos: squareCell(0, 0), hidden: true }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })],
      [{ cell: squareCell(0, 0), cover: "soft" }],
    );
    expect(revealExposedAtTurnEndSteps(onCoverCell, "H")).toEqual([]);
  });
});

describe("Prowling suppresses the MID-TURN reveal sweep (`ll0-dsl-primitives-7`, Infiltrator's Prowl)", () => {
  /** Exposed board: Hidden H at (0,0), hostile NPC E at (3,0) on a clean line ⇒ ordinarily revealed. */
  function exposedBoard(prowling: boolean): EncounterState {
    const h = unit({ id: "H", pos: squareCell(0, 0), hidden: true });
    if (prowling) h.statuses = [...h.statuses, { name: PROWLING_STATUS, expiry: { kind: "until_removed" } }];
    return arena([h, unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })]);
  }

  test("control: an exposed Hidden carrier WITHOUT Prowling is revealed by the mid-turn sweep", () => {
    expect(revealExposedHiddenSteps(exposedBoard(false))).toEqual([
      { op: "status_remove", target: "H", status: HIDDEN_STATUS },
    ]);
  });

  test("an exposed Hidden carrier WITH Prowling is NOT revealed by the mid-turn sweep (no step)", () => {
    expect(revealExposedHiddenSteps(exposedBoard(true))).toEqual([]);
  });

  test("the carrier's OWN turn-end observer STILL reveals it when exposed — Prowling is 'during your turn' only, not permanent stealth", () => {
    // revealExposedAtTurnEndSteps reads checkHideCover directly (not the Prowling-gated sweep), so an
    // exposed infiltrator is revealed at its turn-end even while carrying Prowling.
    expect(revealExposedAtTurnEndSteps(exposedBoard(true), "H")).toEqual([
      { op: "status_remove", target: "H", status: HIDDEN_STATUS },
    ]);
  });
});

type ObjectUnitArgs = {
  id: string;
  pos: Cell;
  profile: { cover?: "soft" | "hard"; blocksSight?: boolean };
  destroyed?: boolean;
};
/** An object-kind combatant carrying a cover profile, alive or already `Destroyed`. */
function objectUnit(args: ObjectUnitArgs): Combatant {
  const { id, pos, profile, destroyed = false } = args;
  return {
    id,
    kind: "object",
    name: id,
    base: {
      allegiance: "npc",
      maxHp: 10, armor: 0,
      evasion: 5,
      edef: 0,
      speed: 0,
      size: 1,
      maxStructure: undefined,
      maxStress: undefined,
      objectProfile: profile,
    },
    current: { hp: destroyed ? 0 : 10, heat: 0 },
    statuses: destroyed ? [{ name: "Destroyed", expiry: { kind: "until_removed" } }] : [],
    pos,
  };
}

describe("coverDestroyedObserver (Phase 2.2 — destructible-objects' hide knock-on, decisions/0057)", () => {
  test("reveals a Hidden unit whose only cover was a just-destroyed object", () => {
    // While the wall is alive it grants hard cover — the sweep is a no-op.
    const alive = arena([
      unit({ id: "H", pos: squareCell(0, 0), hidden: true }),
      unit({ id: "E", kind: "npc", pos: squareCell(3, 0) }),
      objectUnit({ id: "wall", pos: squareCell(1, 0), profile: { cover: "hard" } }),
    ]);
    expect(coverDestroyedObserver.observe({ state: alive, attacker: "E" })).toEqual([]);

    // The SAME board, but the wall is now Destroyed — the same terrainVisibility query
    // (folding non-Destroyed objects only) reports no cover, so the sweep reveals H.
    const destroyed = arena([
      unit({ id: "H", pos: squareCell(0, 0), hidden: true }),
      unit({ id: "E", kind: "npc", pos: squareCell(3, 0) }),
      objectUnit({ id: "wall", pos: squareCell(1, 0), profile: { cover: "hard" }, destroyed: true }),
    ]);
    expect(coverDestroyedObserver.observe({ state: destroyed, attacker: "E" })).toEqual([
      { op: "status_remove", target: "H", status: HIDDEN_STATUS },
    ]);
  });

  test("is a full sweep over EVERY Hidden unit, not just the attacker's target — leaves a still-covered hider alone", () => {
    let s = arena([
      unit({ id: "H1", pos: squareCell(0, 0), hidden: true }), // cover just destroyed — exposed
      unit({ id: "H2", pos: squareCell(0, 5), hidden: true }), // a DIFFERENT wall, still alive — stays covered
      unit({ id: "E1", kind: "npc", pos: squareCell(3, 0) }),
      unit({ id: "E2", kind: "npc", pos: squareCell(3, 5) }),
      objectUnit({ id: "wall1", pos: squareCell(1, 0), profile: { cover: "hard" }, destroyed: true }),
      objectUnit({ id: "wall2", pos: squareCell(1, 5), profile: { cover: "hard" } }),
    ]);
    // Partition the two corridors with a full sight-block so E1/H1's line-of-sight math
    // never crosses into E2/H2's — otherwise E1 (a hostile to EVERY pc-side unit, not just
    // its "own" corridor) would also expose H2 on the clear diagonal, which isn't what this
    // test is isolating (that's just ordinary multi-hostile Hide rejection, proven above).
    for (let x = 0; x <= 5; x++) {
      s = unwrap(
        applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(x, 2), terrain: customTerrainCell({ blocksSight: true }) }),
      ).state;
    }
    // The attacker context names whoever made the attack (E1) — the sweep still evaluates
    // every Hidden unit on the board, not just whoever E1's shot targeted.
    expect(coverDestroyedObserver.observe({ state: s, attacker: "E1" })).toEqual([
      { op: "status_remove", target: "H1", status: HIDDEN_STATUS },
    ]);
  });

  test("idempotent: a non-Hidden board, and a Hidden unit already exposed with no object involved, both settle to zero/duplicate-free steps", () => {
    const noHidden = arena([unit({ id: "P", pos: squareCell(0, 0) }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })]);
    expect(coverDestroyedObserver.observe({ state: noHidden, attacker: "E" })).toEqual([]);

    // Ordinary terrain-cover destruction knock-on is out of scope (terrain doesn't get
    // destroyed) — but the SAME sweep must still be a no-op when a Hidden unit has plain terrain
    // cover (nothing objects-related to react to).
    const terrainCovered = arena(
      [unit({ id: "H", pos: squareCell(0, 0), hidden: true }), unit({ id: "E", kind: "npc", pos: squareCell(3, 0) })],
      [{ cell: squareCell(1, 0), cover: "hard" }],
    );
    expect(coverDestroyedObserver.observe({ state: terrainCovered, attacker: "E" })).toEqual([]);
  });

  test("skips an unplaced Hidden combatant entirely — an unrelated attack destroying cover elsewhere never reveals it (weapon-addressing-ergonomics Phase 4c, decision 6)", () => {
    // "H" is Hidden but off-map (pos: null — no cover geometry to lose). A totally unrelated
    // attack destroys "wall"'s cover for the placed pair (E/other-H-like target elsewhere on the
    // board). `checkHideCover` raises a hard error for an unplaced hider ("is not placed on the
    // map"), which this observer's bare `.ok` check would read as "cover destroyed" and silently
    // reveal H — so the observer skips any Hidden combatant with no `pos` before ever calling
    // checkHideCover. H must stay Hidden: this observer emits no step for it.
    const s = arena([
      unit({ id: "H", pos: null, hidden: true }),
      unit({ id: "E", kind: "npc", pos: squareCell(3, 0) }),
      objectUnit({ id: "wall", pos: squareCell(1, 0), profile: { cover: "hard" }, destroyed: true }),
    ]);
    expect(coverDestroyedObserver.observe({ state: s, attacker: "E" })).toEqual([]);
  });

  test("attack_resolved runs it after revealOnAttackObserver", async () => {
    // `toContain` + relative-order check, not an exact-array match: other work appends to this
    // same registry, and an exact-shape assertion would be a needless conflict magnet.
    const { ATTACK_RESOLVED_RULES } = await import("./referee/refereeIntent");
    const ids = ATTACK_RESOLVED_RULES.map((r) => r.id);
    expect(ids).toContain("reveal_on_attack");
    expect(ids).toContain("cover_destroyed");
    expect(ids.indexOf("reveal_on_attack")).toBeLessThan(ids.indexOf("cover_destroyed"));
  });
});
