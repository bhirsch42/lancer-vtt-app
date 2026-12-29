/**
 * Unit tests for **grapple dominance + the Immobilized sync**. Covers the pure rules core in
 * `grapple.ts`
 * (`grappleDominantOf`, `grappleImmobilizedSyncSteps`, the extended `grappleClearSteps`), the
 * post-attack observer wrap (`attackObservers.ts`), the post-move recomputer wrap
 * (`spatialRecompute.ts`), and one integration proof through the shipped `voluntaryMoveBar`/
 * `stand_up` wall (`packages/domain/src/encounter/movement.ts`, `reducer.ts`) — no drag yet.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  IMMOBILIZED_STATUS,
  PRONE_STATUS,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import {
  GRAPPLED_STATUS,
  GRAPPLE_DOMINANCE_STATUS,
  grappleDominantOf,
  grappleClearSteps,
  grappleImmobilizedSyncSteps,
} from "./grapple";
import { grappleDominanceSyncRecomputer, MOVE_LISTENER_RECOMPUTERS, SETTLE_RECOMPUTERS } from "./spatialRecompute";
import { grappleDominanceObserver } from "./attackObservers";
import { ATTACK_RESOLVED_RULES } from "./referee/refereeIntent";

const ACTOR = "actor-1";

/** A placed combatant of the given Size, optionally carrying arbitrary statuses. */
function unit(args: {
  id: string;
  size?: number;
  x: number;
  y: number;
  statuses?: Combatant["statuses"];
}): Combatant {
  const { id, size = 1, x, y, statuses = [] } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size},
    current: { hp: 10, heat: 0 },
    statuses,
    pos: squareCell(x, y),
  };
}

/** A 2d-square encounter seeded with the given combatants directly (no reducer round-trip). */
function arena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("e", "e", "2d-square");
  const combatants: Record<string, Combatant> = {};
  for (const c of cs) combatants[c.id] = c;
  return { ...s, combatants, order: cs.map((c) => c.id) };
}

/** Build via the real reducer (`add_combatant`) so activation/movement machinery works. */
function withCombatants(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Test Encounter", "2d-square");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  }
  return s;
}

const grappled = (partner: string) => ({ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" } as const, partner });
const dominance = (partner: string) => ({ name: GRAPPLE_DOMINANCE_STATUS, expiry: { kind: "until_removed" } as const, partner });
const immobilized = (partner?: string) => ({ name: IMMOBILIZED_STATUS, expiry: { kind: "until_removed" } as const, partner });

describe("grappleDominantOf — the one derived owner of dominance (decisions/0054 resolved decision 5)", () => {
  test("strictly-larger by base.size wins outright — no marker needed", () => {
    const state = arena(unit({ id: "big", size: 2, x: 0, y: 0 }), unit({ id: "small", size: 1, x: 1, y: 0 }));
    expect(grappleDominantOf(state, "big", "small")).toBe("big");
    expect(grappleDominantOf(state, "small", "big")).toBe("big"); // argument-order independent
  });

  test("equal Size, no Grapple Dominance marker on either side ⇒ undefined (pre-contest: neither drags)", () => {
    const state = arena(unit({ id: "a", size: 1, x: 0, y: 0 }), unit({ id: "b", size: 1, x: 1, y: 0 }));
    expect(grappleDominantOf(state, "a", "b")).toBeUndefined();
  });

  test("equal Size, a live Grapple Dominance marker pointing at the other ⇒ the carrier is dominant", () => {
    const state = arena(
      unit({ id: "a", size: 1, x: 0, y: 0, statuses: [dominance("b")] }),
      unit({ id: "b", size: 1, x: 1, y: 0 }),
    );
    expect(grappleDominantOf(state, "a", "b")).toBe("a");
    expect(grappleDominantOf(state, "b", "a")).toBe("a");
  });

  test("a Grapple Dominance marker whose partner does NOT point at the other party is not read as dominance", () => {
    const state = arena(
      unit({ id: "a", size: 1, x: 0, y: 0, statuses: [dominance("ghost")] }),
      unit({ id: "b", size: 1, x: 1, y: 0 }),
    );
    expect(grappleDominantOf(state, "a", "b")).toBeUndefined();
  });

  test("an unresolvable combatant id ⇒ undefined", () => {
    const state = arena(unit({ id: "a", size: 1, x: 0, y: 0 }));
    expect(grappleDominantOf(state, "a", "ghost")).toBeUndefined();
  });
});

describe("grappleImmobilizedSyncSteps — the full-sweep Immobilized/Dominance sync (decisions/0054 resolved decision 5)", () => {
  test("the smaller party gets a partner-stamped Immobilized (partner = the dominant's id)", () => {
    const state = arena(
      unit({ id: "big", size: 2, x: 0, y: 0, statuses: [grappled("small")] }),
      unit({ id: "small", size: 1, x: 1, y: 0, statuses: [grappled("big")] }),
    );
    expect(grappleImmobilizedSyncSteps(state)).toEqual([
      { op: "status_add", target: "small", status: IMMOBILIZED_STATUS, expiry: { kind: "until_removed" }, partner: "big" },
    ]);
  });

  test("a same-Size pair with no dominance marker gets NO Immobilized on either side (rot-check finding 6)", () => {
    const state = arena(
      unit({ id: "a", size: 1, x: 0, y: 0, statuses: [grappled("b")] }),
      unit({ id: "b", size: 1, x: 1, y: 0, statuses: [grappled("a")] }),
    );
    expect(grappleImmobilizedSyncSteps(state)).toEqual([]);
  });

  test("idempotent: already correctly partner-stamped ⇒ no steps", () => {
    const state = arena(
      unit({ id: "big", size: 2, x: 0, y: 0, statuses: [grappled("small")] }),
      unit({ id: "small", size: 1, x: 1, y: 0, statuses: [grappled("big"), immobilized("big")] }),
    );
    expect(grappleImmobilizedSyncSteps(state)).toEqual([]);
  });

  test("the GM non-clobber pin: a pre-existing partner-less (GM-applied) Immobilized on the smaller party is left alone — no attempted stamp, no removal", () => {
    const state = arena(
      unit({ id: "big", size: 2, x: 0, y: 0, statuses: [grappled("small")] }),
      unit({ id: "small", size: 1, x: 1, y: 0, statuses: [grappled("big"), immobilized(undefined)] }),
    );
    expect(grappleImmobilizedSyncSteps(state)).toEqual([]);
  });

  test("the GM non-clobber pin, end-of-grapple case: a partner-less GM Immobilized survives once the grapple itself has already ended (no Grappled marker)", () => {
    const state = arena(unit({ id: "small", size: 1, x: 1, y: 0, statuses: [immobilized(undefined)] }));
    expect(grappleImmobilizedSyncSteps(state)).toEqual([]);
  });

  test("orphaned grapple-caused Immobilized clears once the grapple has ended (Grappled marker already gone)", () => {
    const state = arena(unit({ id: "small", size: 1, x: 1, y: 0, statuses: [immobilized("big")] }));
    expect(grappleImmobilizedSyncSteps(state)).toMatchObject([
      { op: "status_remove", target: "small", status: IMMOBILIZED_STATUS },
    ]);
  });

  test("orphaned Grapple Dominance marker clears once the grapple has ended", () => {
    const state = arena(unit({ id: "a", size: 1, x: 0, y: 0, statuses: [dominance("b")] }));
    expect(grappleImmobilizedSyncSteps(state)).toMatchObject([
      { op: "status_remove", target: "a", status: GRAPPLE_DOMINANCE_STATUS },
    ]);
  });

  test("a mis-stamped dominant party's grapple-caused Immobilized clears (dominance no longer justifies it)", () => {
    // Contrived/defensive: the dominant ("big") should never carry a grapple-caused Immobilized,
    // but if it somehow does, the sync's provenance-gated clear removes it (never the party's own
    // GM-applied one, which would have no `partner`).
    const state = arena(
      unit({ id: "big", size: 2, x: 0, y: 0, statuses: [grappled("small"), immobilized("small")] }),
      unit({ id: "small", size: 1, x: 1, y: 0, statuses: [grappled("big")] }),
    );
    const steps = grappleImmobilizedSyncSteps(state);
    expect(steps).toContainEqual(expect.objectContaining({ op: "status_remove", target: "big", status: IMMOBILIZED_STATUS }));
    expect(steps).toContainEqual({
      op: "status_add",
      target: "small",
      status: IMMOBILIZED_STATUS,
      expiry: { kind: "until_removed" },
      partner: "big",
    });
  });

  test("full sweep, sorted by id — a third bystander doesn't disturb the pair, output order is id-ascending", () => {
    const state = arena(
      unit({ id: "z-big", size: 2, x: 0, y: 0, statuses: [grappled("a-small")] }),
      unit({ id: "a-small", size: 1, x: 1, y: 0, statuses: [grappled("z-big")] }),
      unit({ id: "m-bystander", size: 1, x: 9, y: 9 }),
    );
    expect(grappleImmobilizedSyncSteps(state)).toEqual([
      { op: "status_add", target: "a-small", status: IMMOBILIZED_STATUS, expiry: { kind: "until_removed" }, partner: "z-big" },
    ]);
  });
});

describe("grappleClearSteps — extended to also clear Grapple Dominance + partner-matched Immobilized (Phase 1.3)", () => {
  test("clears Grappled + Grapple Dominance + partner-matched Immobilized on both sides, sorted by id", () => {
    const state = arena(
      unit({ id: "A", size: 1, x: 0, y: 0, statuses: [grappled("B"), dominance("B")] }),
      unit({ id: "B", size: 1, x: 1, y: 0, statuses: [grappled("A"), immobilized("A")] }),
    );
    expect(grappleClearSteps(state, "A", "B")).toMatchObject([
      { op: "status_remove", target: "A", status: GRAPPLED_STATUS },
      { op: "status_remove", target: "A", status: GRAPPLE_DOMINANCE_STATUS },
      { op: "status_remove", target: "B", status: GRAPPLED_STATUS },
      { op: "status_remove", target: "B", status: IMMOBILIZED_STATUS },
    ]);
  });

  test("the GM non-clobber pin (end-path form): a partner-less GM Immobilized on the smaller party survives grapple end", () => {
    const state = arena(
      unit({ id: "A", size: 2, x: 0, y: 0, statuses: [grappled("B")] }),
      unit({ id: "B", size: 1, x: 1, y: 0, statuses: [grappled("A"), immobilized(undefined)] }),
    );
    expect(grappleClearSteps(state, "A", "B")).toMatchObject([
      { op: "status_remove", target: "A", status: GRAPPLED_STATUS },
      { op: "status_remove", target: "B", status: GRAPPLED_STATUS },
    ]);
    // the GM's Immobilized is untouched: no status_remove targeting it above.
  });

  test("call-argument order doesn't change the (sorted) output — mirrors the pre-Phase-1 discipline", () => {
    const state = arena(
      unit({ id: "A", size: 1, x: 0, y: 0, statuses: [grappled("B")] }),
      unit({ id: "B", size: 1, x: 1, y: 0, statuses: [grappled("A")] }),
    );
    expect(grappleClearSteps(state, "B", "A")).toEqual(grappleClearSteps(state, "A", "B"));
  });

  test("neither side carries any grapple-caused marker ⇒ empty (idempotent)", () => {
    const state = arena(unit({ id: "A", size: 1, x: 0, y: 0 }), unit({ id: "B", size: 1, x: 1, y: 0 }));
    expect(grappleClearSteps(state, "A", "B")).toEqual([]);
  });
});

describe("grappleDominanceSyncRecomputer — the post-move wrap (Phase 1.4)", () => {
  test("in the settle pass, after grappleRecomputer (a move listener)", () => {
    const ids = [...MOVE_LISTENER_RECOMPUTERS, ...SETTLE_RECOMPUTERS].map((r) => r.id);
    expect(ids).toContain("grapple-dominance-sync");
    expect(ids.indexOf("grapple")).toBeLessThan(ids.indexOf("grapple-dominance-sync"));
    expect(grappleDominanceSyncRecomputer.id).toBe("grapple-dominance-sync");
  });

  test("recompute() delegates to grappleImmobilizedSyncSteps against the post-move state", () => {
    const state = arena(
      unit({ id: "big", size: 2, x: 0, y: 0, statuses: [grappled("small")] }),
      unit({ id: "small", size: 1, x: 1, y: 0, statuses: [grappled("big")] }),
    );
    expect(grappleDominanceSyncRecomputer.recompute({ state, moved: "big" })).toEqual(
      grappleImmobilizedSyncSteps(state),
    );
  });
});

describe("grappleDominanceObserver — the post-attack wrap (Phase 1.2)", () => {
  test("one of attack_resolved's rules, with kind grapple_dominance", () => {
    expect(ATTACK_RESOLVED_RULES.map((r) => r.id)).toContain("grapple_dominance");
    expect(grappleDominanceObserver.kind).toBe("grapple_dominance");
  });

  test("observe() ignores `attacker` — a full sweep, catching the act_grapple on-hit bind", () => {
    const state = arena(
      unit({ id: "big", size: 2, x: 0, y: 0, statuses: [grappled("small")] }),
      unit({ id: "small", size: 1, x: 1, y: 0, statuses: [grappled("big")] }),
    );
    expect(grappleDominanceObserver.observe({ state, attacker: "big" })).toEqual([
      { op: "status_add", target: "small", status: IMMOBILIZED_STATUS, expiry: { kind: "until_removed" }, partner: "big" },
    ]);
    // same result regardless of who's named as attacker.
    expect(grappleDominanceObserver.observe({ state, attacker: "someone-else" })).toEqual(
      grappleDominanceObserver.observe({ state, attacker: "big" }),
    );
  });
});

describe("integration through the shipped wall (status-movement-gates) — the stamped party is really barred", () => {
  test("voluntaryMoveBar rejects the stamped (non-dominant) party's move_token", () => {
    let s = withCombatants(unit({ id: "big", size: 2, x: 0, y: 0 }), unit({ id: "small", size: 1, x: 1, y: 0 }));
    s = unwrap(
      applyEncounter(s, {
        type: "apply_resolved",
        actorId: ACTOR,
        kind: "test_seed_grapple",
        steps: [
          { op: "status_add", target: "big", status: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "small" },
          { op: "status_add", target: "small", status: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "big" },
        ],
      }),
    ).state;

    // The post-attack sweep (`grappleDominanceObserver`) is what would stamp
    // this in production; apply its output directly, same as the room's `apply_resolved` path.
    const syncSteps = grappleImmobilizedSyncSteps(s);
    expect(syncSteps).toEqual([
      { op: "status_add", target: "small", status: IMMOBILIZED_STATUS, expiry: { kind: "until_removed" }, partner: "big" },
    ]);
    s = unwrap(
      applyEncounter(s, { type: "apply_resolved", actorId: ACTOR, kind: "grapple_dominance", steps: syncSteps }),
    ).state;

    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "small" })).state;
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "small", to: squareCell(2, 0) });
    expect(r.ok).toBe(false);
  });

  test("stand_up is rejected while carrying a grapple-caused Immobilized", () => {
    let s = withCombatants(unit({ id: "big", size: 2, x: 0, y: 0 }), unit({ id: "small", size: 1, x: 1, y: 0 }));
    s = unwrap(
      applyEncounter(s, {
        type: "apply_resolved",
        actorId: ACTOR,
        kind: "test_seed_grapple",
        steps: [
          { op: "status_add", target: "small", status: PRONE_STATUS, expiry: { kind: "until_removed" } },
          { op: "status_add", target: "small", status: IMMOBILIZED_STATUS, expiry: { kind: "until_removed" }, partner: "big" },
        ],
      }),
    ).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "small" })).state;
    const r = applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "small" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toContain("Immobilized");
  });

  test("the dominant party's own move_token stays legal (never barred by its own grapple)", () => {
    let s = withCombatants(unit({ id: "big", size: 2, x: 0, y: 0 }), unit({ id: "small", size: 1, x: 1, y: 0 }));
    s = unwrap(
      applyEncounter(s, {
        type: "apply_resolved",
        actorId: ACTOR,
        kind: "test_seed_grapple",
        steps: [
          { op: "status_add", target: "big", status: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "small" },
          { op: "status_add", target: "small", status: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "big" },
        ],
      }),
    ).state;
    const syncSteps = grappleImmobilizedSyncSteps(s);
    s = unwrap(
      applyEncounter(s, { type: "apply_resolved", actorId: ACTOR, kind: "grapple_dominance", steps: syncSteps }),
    ).state;

    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "big" })).state;
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "big", to: squareCell(0, 1) });
    expect(r.ok).toBe(true);
  });
});
