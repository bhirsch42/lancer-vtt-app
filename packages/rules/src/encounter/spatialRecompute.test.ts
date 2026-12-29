/**
 * Unit tests for the **post-move spatial-relation recomputers** — the pure
 * `(state, event) → steps` half of the `applyMove` observer seam. These pin the recomputer's purity + determinism in isolation (no room, no
 * sockets); the backend `encounterRoom.test.ts` exercises the full hook chain + undo/redo.
 */
import { describe, expect, test } from "bun:test";
import {
  customTerrainCell,
  emptyEncounter,
  squareCell,
  setCellTerrain,
  worldFor,
  HIDDEN_STATUS,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import {
  MOVE_LISTENER_RECOMPUTERS,
  SETTLE_RECOMPUTERS,
  engagementRecomputer,
  grappleRecomputer,
  argonautShieldRecomputer,
  jockeyRecomputer,
  hiddenRevealRecomputer,
  ENGAGED_STATUS,
  ARGONAUT_SHIELD_STATUS,
  isEngagedWith,
} from "./spatialRecompute";
import { GRAPPLED_STATUS } from "./grapple";
import { JOCKEYING_STATUS, JOCKEYED_STATUS, RIDING_STATUS, RIDDEN_STATUS } from "./jockey";
import { dragRecomputer } from "./dragRecompute";

/** A placed combatant carrying an `Argonaut Shield` marker partner-stamped at `partner`. */
function shielded(args: { id: string; x: number; y: number; partner?: string }): Combatant {
  const { id, x, y, partner } = args;
  const base = unit({ id, x, y });
  return {
    ...base,
    statuses: partner !== undefined ? [{ name: ARGONAUT_SHIELD_STATUS, expiry: { kind: "until_removed" }, partner }] : [],
  };
}

/** A placed combatant of a chosen kind/size at `(x,y)`, optionally already carrying Engaged. */
function unit(args: {
  id: string;
  kind?: Combatant["kind"];
  size?: number;
  x: number;
  y: number;
  engaged?: boolean;
  /** A `Grappled` marker partner-stamped at `grappledWith`. */
  grappledWith?: string;
  /** A `Jockeying` marker partner-stamped at `jockeyingWith`. */
  jockeyingWith?: string;
  /** A `Jockeyed` marker partner-stamped at `jockeyedWith`. */
  jockeyedWith?: string;
  /** A `Riding` marker partner-stamped at `ridingWith`. */
  ridingWith?: string;
  /** A `Ridden` marker partner-stamped at `riddenWith`. */
  riddenWith?: string;
  /** Carries the `Hidden` status. */
  hidden?: boolean;
  /** Unplaced (no `pos`) — overrides `x`/`y`. */
  unplaced?: boolean;
}): Combatant {
  const {
    id,
    kind = "mech",
    size = 1,
    x,
    y,
    engaged = false,
    grappledWith,
    jockeyingWith,
    jockeyedWith,
    ridingWith,
    riddenWith,
    hidden = false,
    unplaced = false,
  } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size,
      // This helper never sets `controllerSlotId`
      // (undefined), so a `kind: "drone"` call defaults to the same "npc" a bare
      // undefined `controllerSlotId` always produced — callers that need a
      // player-owned drone override BOTH `controllerSlotId` AND this field below.
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
    },
    current: { hp: 10, heat: 0 },
    statuses: [
      ...(engaged ? [{ name: ENGAGED_STATUS, expiry: { kind: "until_removed" } as const }] : []),
      ...(grappledWith !== undefined
        ? [{ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" } as const, partner: grappledWith }]
        : []),
      ...(jockeyingWith !== undefined
        ? [{ name: JOCKEYING_STATUS, expiry: { kind: "until_removed" } as const, partner: jockeyingWith }]
        : []),
      ...(jockeyedWith !== undefined
        ? [{ name: JOCKEYED_STATUS, expiry: { kind: "until_removed" } as const, partner: jockeyedWith }]
        : []),
      ...(ridingWith !== undefined
        ? [{ name: RIDING_STATUS, expiry: { kind: "until_removed" } as const, partner: ridingWith }]
        : []),
      ...(riddenWith !== undefined
        ? [{ name: RIDDEN_STATUS, expiry: { kind: "until_removed" } as const, partner: riddenWith }]
        : []),
      ...(hidden ? [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } as const }] : []),
    ],
    pos: unplaced ? null : squareCell(x, y),
  };
}

/** `arena(...)`, but with `terrain` cells set directly (bypassing the reducer — a plain object
 * patch, mirroring the room's own frozen-state shape). Used by the {@link hiddenRevealRecomputer}
 * tests to place cover (and, for the full-sweep test, a sight-blocking partition) on a hider's
 * sightline the same way `hide.test.ts`'s own `arena` does. */
function arenaWithTerrain(
  cs: Combatant[],
  cells: Array<{ x: number; y: number; cover?: "soft" | "hard"; block?: boolean }>,
): EncounterState {
  let state = arena(...cs);
  const world = worldFor(state);
  for (const t of cells) {
    state = {
      ...state,
      terrain: setCellTerrain({
        space: world,
        terrain: state.terrain,
        cell: squareCell(t.x, t.y),
        entry: customTerrainCell({ ...(t.cover ? { cover: t.cover } : {}), ...(t.block ? { blocksSight: true } : {}) }),
      }),
    };
  }
  return state;
}

/** A 2d-square encounter seeded with the given combatants (ordered by argument). */
function arena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("e", "e", "2d-square");
  const combatants: Record<string, Combatant> = {};
  for (const c of cs) combatants[c.id] = c;
  return { ...s, combatants, order: cs.map((c) => c.id) };
}

describe("engagementRecomputer (RAW ENGAGED adjacency)", () => {
  test("two adjacent equal-size hostiles each become Engaged (one add per unit, sorted by id)", () => {
    // pc mech at (0,0), npc at (1,0) — Chebyshev-adjacent, equal Size 1.
    const state = arena(unit({ id: "pc", kind: "mech", x: 0, y: 0 }), unit({ id: "npc", kind: "npc", x: 1, y: 0 }));
    const steps = engagementRecomputer.recompute({ state, moved: "pc" });
    expect(steps).toEqual([
      { op: "status_add", target: "npc", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
      { op: "status_add", target: "pc", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
    ]);
  });

  test("an object adjacent to a mech engages no one — engagement is character-only (destructible-objects × movement-engagement, decisions/0057 call 4)", () => {
    // A live wall (object-kind, hostile "npc" side via `sideOf`, equal Size) Chebyshev-adjacent to
    // a mech. Without the `isActor` exclusion this would mark BOTH Engaged (the wall folds to the
    // hostile side); with it, neither the mech nor the object is ever Engaged — objects contribute
    // to occupancy, never to the character engagement web.
    const state = arena(unit({ id: "pc", kind: "mech", x: 0, y: 0 }), unit({ id: "wall", kind: "object", x: 1, y: 0 }));
    expect(engagementRecomputer.recompute({ state, moved: "pc" })).toEqual([]);
  });

  test("already-Engaged + still adjacent ⇒ no steps (idempotent)", () => {
    const state = arena(
      unit({ id: "pc", kind: "mech", x: 0, y: 0, engaged: true }),
      unit({ id: "npc", kind: "npc", x: 1, y: 0, engaged: true }),
    );
    expect(engagementRecomputer.recompute({ state, moved: "pc" })).toEqual([]);
  });

  test("was Engaged, now non-adjacent ⇒ status_remove for both", () => {
    // Both carry a stale Engaged but are 3 apart now — clear both.
    const state = arena(
      unit({ id: "pc", kind: "mech", x: 0, y: 0, engaged: true }),
      unit({ id: "npc", kind: "npc", x: 3, y: 0, engaged: true }),
    );
    expect(engagementRecomputer.recompute({ state, moved: "pc" })).toEqual([
      { op: "status_remove", target: "npc", status: ENGAGED_STATUS },
      { op: "status_remove", target: "pc", status: ENGAGED_STATUS },
    ]);
  });

  test("the ENGAGED status is Size-symmetric (resolved decision 7) — only the movement STOP stays Size-gated", () => {
    // big npc (Size 3, a 3×3 block centred on its anchor) adjacent to small pc (Size 1): BOTH
    // gain the status now (RAW's status has no Size gate — only `engagersAt`'s movement-stop
    // check does, elsewhere). Anchor the big at (2,0) so its block (1..3 × -1..1) is adjacent
    // to — not overlapping — the pc's (0,0) cell.
    const state = arena(
      unit({ id: "pc", kind: "mech", size: 1, x: 0, y: 0 }),
      unit({ id: "big", kind: "npc", size: 3, x: 2, y: 0 }),
    );
    expect(engagementRecomputer.recompute({ state, moved: "pc" })).toEqual([
      { op: "status_add", target: "big", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
      { op: "status_add", target: "pc", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
    ]);
  });

  test("un-gated correction: a Size-1 hostile ALSO engages a Size-2 mech (movement-engagement resolved decision 7)", () => {
    // The Size-2 mech's block anchored at (2,0) covers (2,0)-(3,1) (even-Size: anchor is the
    // min-corner cell); the Size-1 npc at (1,0) is Chebyshev-adjacent to (2,0)/(2,1) —
    // footprint-adjacent, smaller hostile. A Size-gated recomputer would skip
    // this case entirely; the un-gated predicate engages both.
    const state = arena(
      unit({ id: "big", kind: "mech", size: 2, x: 2, y: 0 }),
      unit({ id: "small", kind: "npc", size: 1, x: 1, y: 0 }),
    );
    expect(engagementRecomputer.recompute({ state, moved: "big" })).toEqual([
      { op: "status_add", target: "big", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
      { op: "status_add", target: "small", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
    ]);
  });

  test("same-side adjacency does NOT engage (only a hostile engages)", () => {
    const state = arena(
      unit({ id: "ally1", kind: "mech", x: 0, y: 0 }),
      unit({ id: "ally2", kind: "pilot", x: 1, y: 0 }),
    );
    expect(engagementRecomputer.recompute({ state, moved: "ally1" })).toEqual([]);
  });

  test("an unplaced unit engages no one and is engaged by no one", () => {
    const npc = unit({ id: "npc", kind: "npc", x: 1, y: 0 });
    const ghost: Combatant = { ...unit({ id: "ghost", kind: "mech", x: 0, y: 0 }), pos: null };
    const state = arena(ghost, npc);
    expect(engagementRecomputer.recompute({ state, moved: "ghost" })).toEqual([]);
  });

  test("POST_MOVE_RECOMPUTERS includes engagement and has a stable id", () => {
    expect([...MOVE_LISTENER_RECOMPUTERS, ...SETTLE_RECOMPUTERS].map((r) => r.id)).toContain("engagement");
    expect(engagementRecomputer.id).toBe("engagement");
  });
});

/** The order a move runs them in since `event-engine-lifecycle` 5.3: `moved`'s listeners, then the settle pass. */
const POST_MOVE_RECOMPUTERS = [...MOVE_LISTENER_RECOMPUTERS, ...SETTLE_RECOMPUTERS];

describe("POST_MOVE_RECOMPUTERS chain order (grapple-drag-movement Phase 3, resolved decision 6)", () => {
  test("drag runs FIRST — before engagement/grapple/dominance-sync/argonaut-shield", () => {
    const ids = POST_MOVE_RECOMPUTERS.map((r) => r.id);
    expect(ids[0]).toBe("drag");
    expect(ids.indexOf("drag")).toBeLessThan(ids.indexOf("engagement"));
    expect(ids.indexOf("drag")).toBeLessThan(ids.indexOf("grapple"));
    // grapple-dominance-sync runs after grapple (adjacency-end cleanup in the same pass): it is in
    // the settle pass, after every listener (5.3).
    expect(ids.indexOf("grapple")).toBeLessThan(ids.indexOf("grapple-dominance-sync"));
  });

  test("dragRecomputer has a stable id", () => {
    expect(dragRecomputer.id).toBe("drag");
  });
});

describe("grappleRecomputer (grapple-action Phase 2.4, decisions/0054 — broken-adjacency auto-end)", () => {
  test("still adjacent ⇒ no steps (the grapple holds)", () => {
    const state = arena(
      unit({ id: "atk", x: 0, y: 0, grappledWith: "def" }),
      unit({ id: "def", x: 1, y: 0, grappledWith: "atk" }),
    );
    expect(grappleRecomputer.recompute({ state, moved: "def" })).toEqual([]);
  });

  test("broken adjacency ⇒ status_remove Grappled for BOTH parties, sorted by id", () => {
    const state = arena(
      unit({ id: "atk", x: 0, y: 0, grappledWith: "def" }),
      unit({ id: "def", x: 3, y: 0, grappledWith: "atk" }),
    );
    expect(grappleRecomputer.recompute({ state, moved: "def" })).toMatchObject([
      { op: "status_remove", target: "atk", status: GRAPPLED_STATUS },
      { op: "status_remove", target: "def", status: GRAPPLED_STATUS },
    ]);
  });

  test("no Grappled marker on either party ⇒ no steps (idempotent)", () => {
    const state = arena(unit({ id: "atk", x: 0, y: 0 }), unit({ id: "def", x: 3, y: 0 }));
    expect(grappleRecomputer.recompute({ state, moved: "def" })).toEqual([]);
  });

  test("a third, non-Grappled unit moving triggers the same sweep (full sweep, not just the mover)", () => {
    // Neither grappled party moved — a bystander did — but the sweep still re-evaluates every
    // Grappled marker against the CURRENT (already-separated) positions.
    const state = arena(
      unit({ id: "atk", x: 0, y: 0, grappledWith: "def" }),
      unit({ id: "def", x: 5, y: 0, grappledWith: "atk" }),
      unit({ id: "bystander", x: 9, y: 9 }),
    );
    expect(grappleRecomputer.recompute({ state, moved: "bystander" })).toMatchObject([
      { op: "status_remove", target: "atk", status: GRAPPLED_STATUS },
      { op: "status_remove", target: "def", status: GRAPPLED_STATUS },
    ]);
  });

  test("POST_MOVE_RECOMPUTERS includes grapple with a stable id", () => {
    // `toContain`, not an exact array match: other work also appends
    // to this same registry — an exact-shape assertion here would be a guaranteed, needless merge
    // conflict for whichever branch integrates second.
    expect(POST_MOVE_RECOMPUTERS.map((r) => r.id)).toContain("grapple");
    expect(grappleRecomputer.id).toBe("grapple");
  });
});

describe("argonautShieldRecomputer (reactive-defenses-content P2 — Argonaut Shield's adjacency-cleared sustain)", () => {
  test("still adjacent ⇒ no steps (the shield holds)", () => {
    const state = arena(shielded({ id: "ally", x: 0, y: 0, partner: "drake" }), unit({ id: "drake", x: 1, y: 0 }));
    expect(argonautShieldRecomputer.recompute({ state, moved: "drake" })).toEqual([]);
  });

  test("broken adjacency ⇒ status_remove Argonaut Shield on the ALLY only (the Drake carries no marker of its own)", () => {
    const state = arena(shielded({ id: "ally", x: 0, y: 0, partner: "drake" }), unit({ id: "drake", x: 5, y: 0 }));
    expect(argonautShieldRecomputer.recompute({ state, moved: "drake" })).toEqual([
      { op: "status_remove", target: "ally", status: ARGONAUT_SHIELD_STATUS },
    ]);
  });

  test("no Argonaut Shield marker on anyone ⇒ no steps (idempotent)", () => {
    const state = arena(unit({ id: "ally", x: 0, y: 0 }), unit({ id: "drake", x: 5, y: 0 }));
    expect(argonautShieldRecomputer.recompute({ state, moved: "drake" })).toEqual([]);
  });

  test("a third, unrelated unit moving triggers the same sweep (full sweep, not just the mover)", () => {
    const state = arena(
      shielded({ id: "ally", x: 0, y: 0, partner: "drake" }),
      unit({ id: "drake", x: 9, y: 0 }),
      unit({ id: "bystander", x: 3, y: 3 }),
    );
    expect(argonautShieldRecomputer.recompute({ state, moved: "bystander" })).toEqual([
      { op: "status_remove", target: "ally", status: ARGONAUT_SHIELD_STATUS },
    ]);
  });

  test("POST_MOVE_RECOMPUTERS includes argonaut-shield with a stable id", () => {
    expect(POST_MOVE_RECOMPUTERS.map((r) => r.id)).toContain("argonaut-shield");
    expect(argonautShieldRecomputer.id).toBe("argonaut-shield");
  });
});

describe("jockeyRecomputer (pilots-on-foot-combat Phase 4, D7 — the rider-tracking recomputer)", () => {
  test("the CARRIER moved ⇒ the rider is reassigned onto its new cell by a plain `move` step", () => {
    const state = arena(
      unit({ id: "rider", kind: "pilot", size: 0.5, x: 0, y: 0, jockeyingWith: "carrier" }),
      unit({ id: "carrier", x: 3, y: 0, jockeyedWith: "rider" }),
    );
    expect(jockeyRecomputer.recompute({ state, moved: "carrier" })).toEqual([
      { op: "move", target: "rider", from: squareCell(0, 0), to: squareCell(3, 0) },
    ]);
  });

  test("the CARRIER moved but the rider is ALREADY co-located ⇒ no steps (idempotent)", () => {
    const state = arena(
      unit({ id: "rider", kind: "pilot", size: 0.5, x: 3, y: 0, jockeyingWith: "carrier" }),
      unit({ id: "carrier", x: 3, y: 0, jockeyedWith: "rider" }),
    );
    expect(jockeyRecomputer.recompute({ state, moved: "carrier" })).toEqual([]);
  });

  test("the RIDER moved (jumping off) and is no longer co-located ⇒ both markers clear", () => {
    const state = arena(
      unit({ id: "rider", kind: "pilot", size: 0.5, x: 5, y: 0, jockeyingWith: "carrier" }),
      unit({ id: "carrier", x: 3, y: 0, jockeyedWith: "rider" }),
    );
    expect(jockeyRecomputer.recompute({ state, moved: "rider" })).toEqual([
      { op: "status_remove", target: "rider", status: JOCKEYING_STATUS, expiry: { kind: "until_removed" }, partner: "carrier" },
      { op: "status_remove", target: "carrier", status: JOCKEYED_STATUS, expiry: { kind: "until_removed" }, partner: "rider" },
    ]);
  });

  test("the RIDER moved but is STILL co-located (a zero-distance no-op move) ⇒ no steps", () => {
    const state = arena(
      unit({ id: "rider", kind: "pilot", size: 0.5, x: 3, y: 0, jockeyingWith: "carrier" }),
      unit({ id: "carrier", x: 3, y: 0, jockeyedWith: "rider" }),
    );
    expect(jockeyRecomputer.recompute({ state, moved: "rider" })).toEqual([]);
  });

  test("neither Jockeying nor Jockeyed on the mover ⇒ no steps (idempotent, no pairing at all)", () => {
    const state = arena(unit({ id: "rider", kind: "pilot", size: 0.5, x: 0, y: 0 }), unit({ id: "carrier", x: 3, y: 0 }));
    expect(jockeyRecomputer.recompute({ state, moved: "carrier" })).toEqual([]);
  });

  test("an UNRELATED bystander moving is a no-op — Jockey pairing is purely pairwise, unlike Grapple/Engagement's N-to-N sweep", () => {
    const state = arena(
      unit({ id: "rider", kind: "pilot", size: 0.5, x: 3, y: 0, jockeyingWith: "carrier" }),
      unit({ id: "carrier", x: 3, y: 0, jockeyedWith: "rider" }),
      unit({ id: "bystander", x: 9, y: 9 }),
    );
    expect(jockeyRecomputer.recompute({ state, moved: "bystander" })).toEqual([]);
  });

  test("POST_MOVE_RECOMPUTERS includes jockey with a stable id, ordered before engagement", () => {
    const ids = POST_MOVE_RECOMPUTERS.map((r) => r.id);
    expect(ids).toContain("jockey");
    expect(jockeyRecomputer.id).toBe("jockey");
    // The rider reassignment must land before engagement re-syncs off the rider's new pos
    // It sits alongside `dragRecomputer` ahead of `engagement`; the two reposition
    // disjoint partner sets, so their relative order is immaterial — only "before engagement"
    // is load-bearing.
    expect(ids.indexOf("jockey")).toBeLessThan(ids.indexOf("engagement"));
  });
});

describe("jockeyRecomputer generalized to the co-location marker FAMILY (`allied-mech-riding` Phase 1, `decisions/0080`) — a hand-built Riding/Ridden pair, proving the widened recomputer fires identically to Jockey's own, without touching a single Jockey test above", () => {
  test("the CARRIER moved ⇒ the Riding rider is reassigned onto its new cell by a plain `move` step", () => {
    const state = arena(
      unit({ id: "rider", kind: "pilot", size: 0.5, x: 0, y: 0, ridingWith: "carrier" }),
      unit({ id: "carrier", x: 3, y: 0, riddenWith: "rider" }),
    );
    expect(jockeyRecomputer.recompute({ state, moved: "carrier" })).toEqual([
      { op: "move", target: "rider", from: squareCell(0, 0), to: squareCell(3, 0) },
    ]);
  });

  test("the CARRIER moved but the Riding rider is ALREADY co-located ⇒ no steps (idempotent)", () => {
    const state = arena(
      unit({ id: "rider", kind: "pilot", size: 0.5, x: 3, y: 0, ridingWith: "carrier" }),
      unit({ id: "carrier", x: 3, y: 0, riddenWith: "rider" }),
    );
    expect(jockeyRecomputer.recompute({ state, moved: "carrier" })).toEqual([]);
  });

  test("the Riding rider moved (dismounting under its own power) and is no longer co-located ⇒ BOTH `Riding`/`Ridden` markers clear via `rideDetachSteps` — never `jockeyDetachSteps`'s marker names", () => {
    const state = arena(
      unit({ id: "rider", kind: "pilot", size: 0.5, x: 5, y: 0, ridingWith: "carrier" }),
      unit({ id: "carrier", x: 3, y: 0, riddenWith: "rider" }),
    );
    expect(jockeyRecomputer.recompute({ state, moved: "rider" })).toEqual([
      { op: "status_remove", target: "rider", status: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: "carrier" },
      { op: "status_remove", target: "carrier", status: RIDDEN_STATUS, expiry: { kind: "until_removed" }, partner: "rider" },
    ]);
  });

  test("the Riding rider moved but is STILL co-located (a zero-distance no-op move) ⇒ no steps", () => {
    const state = arena(
      unit({ id: "rider", kind: "pilot", size: 0.5, x: 3, y: 0, ridingWith: "carrier" }),
      unit({ id: "carrier", x: 3, y: 0, riddenWith: "rider" }),
    );
    expect(jockeyRecomputer.recompute({ state, moved: "rider" })).toEqual([]);
  });

  test("a Riding/Ridden pair and an UNRELATED Jockeying/Jockeyed pair don't cross-contaminate — each mover only ever triggers its OWN pair's detach", () => {
    // A Jockeying rider elsewhere jumping off must still clear only the Jockey pair, never
    // reaching for the Riding pair's marker names (or vice versa) — proves the family loop
    // in the recomputer doesn't leak one pair's status names onto the other's steps.
    const state = arena(
      unit({ id: "rider", kind: "pilot", size: 0.5, x: 5, y: 0, ridingWith: "carrier" }),
      unit({ id: "carrier", x: 3, y: 0, riddenWith: "rider" }),
      unit({ id: "jrider", kind: "pilot", size: 0.5, x: 9, y: 0, jockeyingWith: "jcarrier" }),
      unit({ id: "jcarrier", x: 8, y: 0, jockeyedWith: "jrider" }),
    );
    expect(jockeyRecomputer.recompute({ state, moved: "rider" })).toEqual([
      { op: "status_remove", target: "rider", status: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: "carrier" },
      { op: "status_remove", target: "carrier", status: RIDDEN_STATUS, expiry: { kind: "until_removed" }, partner: "rider" },
    ]);
  });
});

describe("isEngagedWith — pairwise engagement (weapon-tag-mechanics Phase 3, decision 8)", () => {
  test("two adjacent hostiles are pairwise engaged with each other", () => {
    const state = arena(unit({ id: "pc", kind: "mech", x: 0, y: 0 }), unit({ id: "npc", kind: "npc", x: 1, y: 0 }));
    expect(isEngagedWith(state, "pc", "npc")).toBe(true);
    expect(isEngagedWith(state, "npc", "pc")).toBe(true); // symmetric
  });

  test("two hostiles NOT adjacent are not pairwise engaged", () => {
    const state = arena(unit({ id: "pc", kind: "mech", x: 0, y: 0 }), unit({ id: "npc", kind: "npc", x: 5, y: 0 }));
    expect(isEngagedWith(state, "pc", "npc")).toBe(false);
  });

  test("two adjacent units on the SAME side are never pairwise engaged (no hostility)", () => {
    const state = arena(unit({ id: "pc1", kind: "mech", x: 0, y: 0 }), unit({ id: "pc2", kind: "mech", x: 1, y: 0 }));
    expect(isEngagedWith(state, "pc1", "pc2")).toBe(false);
  });

  test("adjacent-but-hostile-elsewhere is NOT the same as pairwise engaged with a THIRD, distant unit — the pairwise fact is specific to the pair asked about, never a blanket 'is Engaged' read", () => {
    // pc is adjacent to (and pairwise engaged with) npc1, but pc and a distant npc2 are NOT
    // pairwise engaged even though pc IS Engaged in the blanket status sense (by npc1).
    const state = arena(
      unit({ id: "pc", kind: "mech", x: 0, y: 0 }),
      unit({ id: "npc1", kind: "npc", x: 1, y: 0 }),
      unit({ id: "npc2", kind: "npc", x: 9, y: 0 }),
    );
    expect(isEngagedWith(state, "pc", "npc1")).toBe(true);
    expect(isEngagedWith(state, "pc", "npc2")).toBe(false);
  });

  test("an unplaced combatant is never pairwise engaged", () => {
    const state = arena(unit({ id: "pc", kind: "mech", x: 0, y: 0 }), { ...unit({ id: "npc", kind: "npc", x: 1, y: 0 }), pos: null });
    expect(isEngagedWith(state, "pc", "npc")).toBe(false);
  });

  test("an unknown combatant id is never pairwise engaged", () => {
    const state = arena(unit({ id: "pc", kind: "mech", x: 0, y: 0 }));
    expect(isEngagedWith(state, "pc", "ghost")).toBe(false);
  });

  test("isEngaged (the blanket sweep) is consistent with isEngagedWith for every pair — the sweep is built on this pairwise primitive", () => {
    const state = arena(
      unit({ id: "pc", kind: "mech", x: 0, y: 0 }),
      unit({ id: "npc", kind: "npc", x: 1, y: 0 }),
      unit({ id: "far", kind: "npc", x: 9, y: 0 }),
    );
    // pc is Engaged (adjacent npc); far is not (nobody adjacent to it).
    expect(engagementRecomputer.recompute({ state, moved: "pc" })).toEqual([
      { op: "status_add", target: "npc", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
      { op: "status_add", target: "pc", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
    ]);
    expect(isEngagedWith(state, "pc", "npc")).toBe(true);
    expect(isEngagedWith(state, "far", "pc")).toBe(false);
    expect(isEngagedWith(state, "far", "npc")).toBe(false);
  });
});

describe("isEngaged — the D9.4 pilot-directionality exemption (`pilots-on-foot-combat` Phase 1, RAW p.74)", () => {
  test("a hostile on-foot pilot adjacent to an NPC does NOT cause Engaged on the NPC, but the NPC DOES cause Engaged on the pilot — a non-pilot enemy still engages a pilot, only the pilot->non-pilot direction is exempted", () => {
    const state = arena(unit({ id: "pilot", kind: "pilot", x: 0, y: 0 }), unit({ id: "npc", kind: "npc", x: 1, y: 0 }));
    // isEngagedWith stays the pure pairwise adjacency+hostility fact — unaffected by the
    // directional exemption (the Ordnance engaged-target gate reads positions, not this status).
    expect(isEngagedWith(state, "pilot", "npc")).toBe(true);
    // But the ENGAGED STATUS only lands on the pilot — the pilot never causes it on the NPC,
    // while the NPC (a non-pilot) still causes it on the pilot (both directions checked by
    // running the sweep with each side as `moved` — the result is order-independent).
    expect(engagementRecomputer.recompute({ state, moved: "pilot" })).toEqual([
      { op: "status_add", target: "pilot", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
    ]);
    expect(engagementRecomputer.recompute({ state, moved: "npc" })).toEqual([
      { op: "status_add", target: "pilot", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
    ]);
  });

  test("two ordinary (non-pilot) hostiles are unaffected — mutual Engaged as before, the exemption never fires when neither side is a pilot", () => {
    const state = arena(unit({ id: "pc", kind: "mech", x: 0, y: 0 }), unit({ id: "npc", kind: "npc", x: 1, y: 0 }));
    expect(engagementRecomputer.recompute({ state, moved: "pc" })).toEqual([
      { op: "status_add", target: "npc", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
      { op: "status_add", target: "pc", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
    ]);
  });

  test("Size handling is untouched — a Size-1 pilot still doesn't gate the NPC's stop-on-move rule any differently than before (engagement status only, no Size interaction added)", () => {
    const state = arena(unit({ id: "pilot", kind: "pilot", size: 1, x: 0, y: 0 }), unit({ id: "npc", kind: "npc", size: 2, x: 1, y: 0 }));
    expect(engagementRecomputer.recompute({ state, moved: "pilot" })).toEqual([
      { op: "status_add", target: "pilot", status: ENGAGED_STATUS, expiry: { kind: "until_removed" } },
    ]);
  });
});

// Engagement stays `isActor`-gated — a
// drone never imposes or holds the `Engaged` status, even adjacent + hostile + equal Size.
// Contrast `engagement.test.ts`'s `engagersAt`, which DOES admit a drone into the
// movement-STOP set (a different axis, occupancy) — "Size matters twice, differently."
describe("isEngaged/isEngagedWith stay isActor-gated — a drone never engages, even adjacent + hostile (drones-and-mines D4)", () => {
  test("isEngagedWith is false for a hostile, adjacent, equal-Size drone", () => {
    const state = arena(unit({ id: "pc", kind: "mech", x: 0, y: 0 }), unit({ id: "d1", kind: "drone", size: 0.5, x: 1, y: 0 }));
    expect(isEngagedWith(state, "pc", "d1")).toBe(false);
    expect(isEngagedWith(state, "d1", "pc")).toBe(false);
  });

  test("engagementRecomputer never lands Engaged on or via a drone", () => {
    const state = arena(unit({ id: "pc", kind: "mech", x: 0, y: 0 }), unit({ id: "d1", kind: "drone", size: 0.5, x: 1, y: 0 }));
    expect(engagementRecomputer.recompute({ state, moved: "pc" })).toEqual([]);
    expect(engagementRecomputer.recompute({ state, moved: "d1" })).toEqual([]);
  });

  test("two GENUINELY hostile drones (opposite sideOf via controllerSlotId, D3) adjacent to each other still never engage — proves the isActor gate, not incidental same-sidedness", () => {
    const d1 = unit({ id: "d1", kind: "drone", size: 0.5, x: 0, y: 0 });
    const d2 = unit({ id: "d2", kind: "drone", size: 0.5, x: 1, y: 0 });
    const state = arena(
      { ...d1, controllerSlotId: "slot-1", base: { ...d1.base, allegiance: "pc" } }, // sideOf → "pc"
      { ...d2, controllerSlotId: null, base: { ...d2.base, allegiance: "npc" } }, // sideOf → "npc"
    );
    expect(isEngagedWith(state, "d1", "d2")).toBe(false);
    expect(engagementRecomputer.recompute({ state, moved: "d1" })).toEqual([]);
  });
});

describe("hiddenRevealRecomputer (stealth-movement-reveal Phase 1.2 — post-move Hidden cover/LoS re-check)", () => {
  test("a hostile move that gains a cover-free line reveals the Hidden unit (a clear status_remove step)", () => {
    // H (hidden) at (0,0). Soft cover at (1,0) sits on the (0,0)->(3,0) spine — the SAME
    // fixture hide.test.ts's checkHideCover behind-cover case uses.
    const state = arenaWithTerrain(
      [unit({ id: "H", x: 0, y: 0, hidden: true }), unit({ id: "E", kind: "npc", x: 3, y: 3 })],
      [{ x: 1, y: 0, cover: "soft" }],
    );
    // E's Bresenham spine to H is the diagonal (3,3)-(2,2)-(1,1)-(0,0) — it never crosses
    // the (1,0) cover cell, so E now has a fully clear line: H is exposed and reveals.
    expect(hiddenRevealRecomputer.recompute({ state, moved: "E" })).toEqual([
      { op: "status_remove", target: "H", status: HIDDEN_STATUS },
    ]);
  });

  test("a move that leaves cover intact does NOT reveal (zero steps)", () => {
    // Identical board, but E sits at (3,0) instead — its straight spine to H crosses the
    // SAME (1,0) soft-cover cell, so H keeps cover and stays Hidden.
    const state = arenaWithTerrain(
      [unit({ id: "H", x: 0, y: 0, hidden: true }), unit({ id: "E", kind: "npc", x: 3, y: 0 })],
      [{ x: 1, y: 0, cover: "soft" }],
    );
    expect(hiddenRevealRecomputer.recompute({ state, moved: "E" })).toEqual([]);
  });

  test("an already-non-Hidden unit yields zero steps", () => {
    const state = arena(unit({ id: "H", x: 0, y: 0 }), unit({ id: "E", kind: "npc", x: 3, y: 3 }));
    expect(hiddenRevealRecomputer.recompute({ state, moved: "E" })).toEqual([]);
  });

  test("an unplaced Hidden unit yields zero steps — no cover geometry to lose (decision 6)", () => {
    const state = arena(
      unit({ id: "H", x: 0, y: 0, hidden: true, unplaced: true }),
      unit({ id: "E", kind: "npc", x: 3, y: 3 }),
    );
    expect(hiddenRevealRecomputer.recompute({ state, moved: "E" })).toEqual([]);
  });

  test("full sweep, sorted by id: reveals every newly-exposed Hidden unit, leaves still-covered ones alone", () => {
    // Two independent corridors, partitioned by a full sight-blocking wall along y=2 so
    // neither hostile's geometry leaks into the other corridor (mirrors hide.test.ts's
    // coverDestroyedObserver full-sweep fixture). H1's corridor has no cover on its
    // hostile's line ⇒ exposed; H2 keeps soft cover on its own hostile's line ⇒ stays Hidden.
    const partition = Array.from({ length: 6 }, (_, x) => ({ x, y: 2, block: true }));
    const state = arenaWithTerrain(
      [
        unit({ id: "H1", x: 0, y: 0, hidden: true }),
        unit({ id: "H2", x: 0, y: 5, hidden: true }),
        unit({ id: "E1", kind: "npc", x: 3, y: 0 }),
        unit({ id: "E2", kind: "npc", x: 3, y: 5 }),
      ],
      [{ x: 1, y: 5, cover: "soft" }, ...partition],
    );
    expect(hiddenRevealRecomputer.recompute({ state, moved: "bystander" })).toEqual([
      { op: "status_remove", target: "H1", status: HIDDEN_STATUS },
    ]);
  });

  test("has a stable id and sits LAST among the move listeners (reads final post-drag/jockey positions, resolved decision 5)", () => {
    expect(hiddenRevealRecomputer.id).toBe("hidden_reveal");
    const ids = MOVE_LISTENER_RECOMPUTERS.map((r) => r.id);
    expect(ids).toContain("hidden_reveal");
    expect(ids[ids.length - 1]).toBe("hidden_reveal");
  });
});
