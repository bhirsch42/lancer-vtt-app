/**
 * SMOKE vertical — the AREA-borne soft cover fold, end-to-end on the REAL, byte-shipped
 * `ms_pattern_a_smoke_charges` overlay through the enforced activate rail, then across real
 * attacks:
 *
 *   1. A thrower lays the Blast-2 Smoke blanket via `resolveActivate --site` on the authored
 *      overlay (`create_area { origin:"site", shape:"disk", size:2, grants:"soft_cover",
 *      until:"source_next_turn_end" }`) — this mints a standing `AreaEffect` RECORD in
 *      `state.areaEffects`, not a status on anybody. RAW Core p.66: any target standing
 *      inside a Blast 2 of smoke has soft cover.
 *   2. Cover is then a LIVE POSITIONAL QUERY (`areaContributions.ts` feeding
 *      `terrainVisibility`'s occupancy floor): a subsequent RANGED attack folds −1
 *      Difficulty into its to-hit **only while the target's cell is inside the cloud** — the
 *      SAME cloud, re-queried fresh on every `resolve()` call. Walking in grants it; walking
 *      out drops it; nothing is ever stamped or cached on the target.
 *
 * **Why not a status.** Stamping a one-shot "Soft Cover" STATUS on every enumerated target is
 * mechanically live (folded via `hasStatus`) but a snapshot: walking out keeps it, walking in
 * after the throw gets nothing, and nothing exists in state for the board to render. That is the
 * bug this vertical exists to fix.
 *
 * **The status path is NOT gone — it's a separate, still-live mechanism.** `mw_veil_rifle`
 * grants a genuinely target-attached "Soft Cover" status (an ally shroud, `target_next_turn_end`),
 * and `foldAttackCover`'s (`resolve/attackModifiers.ts`) `hasStatus(target.statuses, "Soft Cover")` read must keep working. The two
 * mechanisms fold into the SAME single `coverDegree` and never stack (RAW: cover doesn't stack,
 * best degree wins) — proven below with the area × status pair, extending this file's
 * pre-existing area/terrain × status non-stacking precedent.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hasStatus,
  squareCell,
  type AreaEffect,
  type Cell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
  customTerrainCell,
} from "@lancer-vtt/domain";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, resolveActivate, diceInputSource, type Resolved, type EffectsConfig } from "./resolve";
import { SEED_OVERLAY, parseOverlayEntry, type OverlayEntry } from "./effects";

const GM = "gm";
const SMOKE = "ms_pattern_a_smoke_charges";

/** Load the shipped sidecar overlay entry (byte-real, the exact clause the rail resolves). */
function loadShipped(id: string): OverlayEntry {
  const path = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay", `${id}.json`);
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`shipped sidecar entry ${id} failed the schema gate: ${gated.error}`);
  return gated.data;
}

/** A Range-20 rifle — single-target ranged, no tags, attackBonus 0 (the d20 face IS the total). */
const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 20 }],
};

/** A melee blade — threat-1, RAW ignores cover. */
const BLADE: WeaponProfile = {
  id: "w_blade",
  name: "Blade",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 1 }],
};

/** attackBonus 0 (d20 face IS the pre-accuracy to-hit total) vs evasion 8, a character combatant. */
function placed(id: string, pos: Cell, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/**
 * An OBJECT combatant — no `objectProfile` at all, so it contributes ZERO cover of its own.
 * Any cover a query reports against it can only have come from a live area (D4's "zero
 * enumeration/kind-specific code" bet, at the real resolve() carrier this time, not just the
 * pure `terrainVisibility` unit).
 */
function object(id: string, pos: Cell): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    pos,
    base: { maxHp: 20, armor: 0, evasion: 8, edef: 0, speed: 0, size: 1, allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(cs: Combatant[], terrain: Array<{ cell: Cell; cover: "soft" | "hard" }> = []): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  for (const t of terrain) {
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: t.cell, terrain: customTerrainCell({ cover: t.cover }) })).state;
  }
  return s;
}

const shipped = loadShipped(SMOKE);
const SMOKE_EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [SMOKE]: shipped } };

/** Lay the real Smoke blanket at `site` off the enforced rail and apply it — mints an AreaEffect, stamps NO status. */
function laySmoke(state: EncounterState, thrower: string, site: Cell): EncounterState {
  const intent: RequestActivate = { type: "request_activate", actor: thrower, action: SMOKE, site };
  const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: SMOKE_EFFECTS });
  if (r.kind !== "resolved") throw new Error(`smoke not resolved: ${r.kind}`);
  return unwrap(applyEncounter(state, r.command)).state;
}

/** Move a combatant with the GM force-place command (a bare reposition, no budget/turn gate). */
function moveTo(state: EncounterState, id: string, to: Cell): EncounterState {
  return unwrap(applyEncounter(state, { type: "place_token", actorId: GM, combatantId: id, to })).state;
}

/** Disperse an area the same way `area_remove` does at real dispersal — a direct step application. */
function removeArea(state: EncounterState, area: AreaEffect): EncounterState {
  return unwrap(applyEncounter(state, { type: "apply_resolved", actorId: GM, steps: [{ op: "area_remove", area }] })).state;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHit(r: Resolved, target = "B"): ToHitStep {
  const s = r.steps.find((x): x is ToHitStep => x.op === "to_hit" && x.target === target);
  if (!s) throw new Error(`no to_hit step against ${target}`);
  return s;
}

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon,
  accuracy: 0,
  ...over,
});

describe("SMOKE: lay the real Blast-2 blanket off the rail → a live AreaEffect, not a status → the cover fold is a positional query", () => {
  /** A(0,0) rifles B(5,0). Smoke thrown at (5,0): disk-2 catches x∈[3,7], NOT A at x=0. */
  function scene(bPos: Cell = squareCell(5, 0), terrain: Array<{ cell: Cell; cover: "soft" | "hard" }> = []): EncounterState {
    return arena([placed("A", squareCell(0, 0), [RIFLE]), placed("B", bPos)], terrain);
  }

  test("the rail mints a live AreaEffect at the site, sourced on the thrower — NO status is stamped on anybody (D4)", () => {
    const state = laySmoke(scene(), "A", squareCell(5, 0));
    const areas = Object.values(state.areaEffects ?? {});
    expect(areas).toHaveLength(1);
    const area = areas[0]!;
    expect(area.origin).toEqual(squareCell(5, 0));
    expect(area.shape).toBe("disk");
    expect(area.size).toBe(2);
    expect(area.grants).toBe("soft_cover");
    expect(area.source).toBe("A");
    expect(area.expiry).toEqual({ kind: "turn", edge: "end", who: "source" });

    // The old bug's signature — a stamped status — must NOT reappear.
    expect(hasStatus(state.combatants.A!.statuses, "Soft Cover")).toBe(false);
    expect(hasStatus(state.combatants.B!.statuses, "Soft Cover")).toBe(false);
  });

  test("SAME shot: no smoke ⇒ no cover (hit); with a live cloud around the target ⇒ −1 Difficulty (flips to miss)", () => {
    // Baseline — no smoke, no terrain: d20=12 ≥ evasion 8 ⇒ HIT, no accuracy die, cover undefined.
    const base = toHit(resolved(resolve({ state: scene(), intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 4])) })));
    expect(base.cover).toBeUndefined();
    expect(base.statusAccuracy?.cover).toBeUndefined();
    expect(base.total).toBe(12);
    expect(base.result).toBe("hit");

    // With smoke — B stands inside the live cloud: one difficulty d6 (face 5) drawn, 12−5=7 < 8 ⇒ MISS.
    // The AREA alone (no terrain on the line, no status on B) flips the result — the whole wiring proof.
    const smoked = laySmoke(scene(), "A", squareCell(5, 0));
    const covered = toHit(resolved(resolve({ state: smoked, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5])) })));
    expect(covered.cover).toBe("soft");
    expect(covered.statusAccuracy?.cover).toBe(-1);
    expect(covered.accuracy).toBe(-5);
    expect(covered.total).toBe(7);
    expect(covered.result).toBe("miss");
  });

  test("WALK-IN then WALK-OUT of the SAME live cloud — both directions asserted (a one-shot stamp would pass walk-out by accident)", () => {
    // A sits ADJACENT to B's "outside" cell (5,9)->(5,10), distance 1 — zero intermediate spine
    // cells either way, so cover can ONLY come from the occupancy floor (B's OWN cell), never
    // from a line grazing the cloud in transit (the "adjacent target" case). The cloud sits at
    // (5,0) r=2, well off this A/B-outside line.
    let state = arena([placed("A", squareCell(5, 9), [RIFLE]), placed("B", squareCell(5, 10))]);
    state = laySmoke(state, "A", squareCell(5, 0)); // Cloud minted at (5,0), r=2 — B still at (5,10), far outside it.

    // Pre-move: B is outside the cloud, adjacent to A — no cover.
    const outside = toHit(resolved(resolve({ state, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 4])) })));
    expect(outside.cover).toBeUndefined();
    expect(outside.result).toBe("hit");

    // WALK IN: B moves to (5,0), inside the cloud (distance 0 from its center). SAME area
    // record, no re-throw — just a different `to` cell on the identical live query.
    state = moveTo(state, "B", squareCell(5, 0));
    const inside = toHit(resolved(resolve({ state, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5])) })));
    expect(inside.cover).toBe("soft");
    expect(inside.result).toBe("miss");

    // WALK OUT: B moves back to (5,10), outside again — the SAME area record, unchanged, simply
    // no longer covers B's new cell. If this were a stamped status, B would still carry it here.
    state = moveTo(state, "B", squareCell(5, 10));
    const backOutside = toHit(resolved(resolve({ state, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 4])) })));
    expect(backOutside.cover).toBeUndefined();
    expect(backOutside.result).toBe("hit");
  });

  test("an OBJECT combatant standing inside the cloud gains cover too — zero enumeration/kind-specific code (D4)", () => {
    // CRATE carries no objectProfile at all, so any cover reported can only come from the area.
    let state = arena([placed("A", squareCell(0, 0), [RIFLE]), object("CRATE", squareCell(10, 0))]);
    const attackCrate = (over: Partial<RequestAttack> = {}) => ATTACK("w_rifle", { target: { kind: "unit", id: "CRATE" }, ...over });

    const outside = toHit(resolved(resolve({ state, intent: attackCrate(), input: diceInputSource(scriptedDiceSource([12, 4])) })), "CRATE");
    expect(outside.cover).toBeUndefined();
    expect(outside.result).toBe("hit");

    state = laySmoke(state, "A", squareCell(5, 0));
    state = moveTo(state, "CRATE", squareCell(5, 0)); // Into the cloud.
    const inside = toHit(resolved(resolve({ state, intent: attackCrate(), input: diceInputSource(scriptedDiceSource([12, 5])) })), "CRATE");
    expect(inside.cover).toBe("soft");
    expect(inside.statusAccuracy?.cover).toBe(-1);
    expect(inside.result).toBe("miss");
  });

  test("NON-STACK, the new pair: a target inside the cloud AND carrying a `mw_veil_rifle`-shape 'Soft Cover' status folds −1, never −2", () => {
    // B is placed already carrying the target-attached status `mw_veil_rifle` grants (the ally
    // shroud) — hand-built here (that mechanism's own authoring is proven in its own entry test;
    // this test only proves the FOLD treats the two sources as one degree, never a sum).
    let state = arena([placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(10, 0))]);
    state = {
      ...state,
      combatants: {
        ...state.combatants,
        B: { ...state.combatants.B!, statuses: [{ name: "Soft Cover", expiry: { kind: "turn", edge: "end", who: "target" }, source: "ally" }] },
      },
    };
    expect(hasStatus(state.combatants.B!.statuses, "Soft Cover")).toBe(true);

    state = laySmoke(state, "A", squareCell(5, 0));
    state = moveTo(state, "B", squareCell(5, 0)); // Into the cloud too — both mechanisms now true for B.

    // d20=12; ONE difficulty d6 (face 5) — never two — 12−5=7 < 8 ⇒ MISS. If this stacked (−2),
    // the miss would still occur here, so also assert the exact accuracy magnitude to rule that
    // out: −5 (one die's worth), not a −10/two-die draw.
    const t = toHit(resolved(resolve({ state, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5])) })));
    expect(t.cover).toBe("soft");
    expect(t.statusAccuracy?.cover).toBe(-1); // NOT -2 — status + area fold to ONE soft degree, never summed.
    expect(t.accuracy).toBe(-5);
    expect(t.total).toBe(7);
    expect(t.result).toBe("miss");
  });

  test("NON-STACK, the pre-existing precedent: a target in hard terrain cover AND a live cloud stays −2 (best degree wins), never −3", () => {
    // Hard-cover cell (4,0) adjacent to B(5,0) on the A→B line ⇒ hard (−2). Plus B stands in the cloud (soft).
    let state = arena([placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(5, 0))], [{ cell: squareCell(4, 0), cover: "hard" }]);
    state = laySmoke(state, "A", squareCell(5, 0));
    // d20=15; two difficulty d6 [3,6] keep worst-for-attacker (6) ⇒ −6; 15−6=9 ≥ 8 ⇒ hit; damage d6=4.
    const t = toHit(resolved(resolve({ state, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([15, 3, 6, 4])) })));
    expect(t.cover).toBe("hard");
    expect(t.statusAccuracy?.cover).toBe(-2); // hard −2, NOT soft −1 and NOT a stacked −3
    expect(t.accuracy).toBe(-6);
    expect(t.total).toBe(9);
    expect(t.result).toBe("hit");
  });

  test("melee ignores area cover too (inherits the ranged-only cover gate)", () => {
    let state = arena([placed("A", squareCell(4, 0), [BLADE]), placed("B", squareCell(5, 0))]);
    state = laySmoke(state, "A", squareCell(5, 0));
    const t = toHit(resolved(resolve({ state, intent: ATTACK("w_blade"), input: diceInputSource(scriptedDiceSource([12, 4])) })));
    expect(t.cover).toBeUndefined();
    expect(t.statusAccuracy?.cover).toBeUndefined();
    expect(t.result).toBe("hit");
  });

  test("DIRECTION (Core p.120 + p.66; amends `decisions/0118` §2): shooting OUT of your own cloud confers NOTHING; shooting INTO it confers soft — the same board, both ways", () => {
    // Cloud centered ON A at (0,0), r=2 ⇒ x∈[-2,2]. B stands at (10,0), plainly in the open.
    // RAW: the Smoke Grenade grants soft cover to "all characters and objects WITHIN the blast
    // area" (Core p.120) — B is not within it, so B is owed nothing. The p.66 line rule is about
    // obstructions that "separate an attacker from their target"; the cloud A is standing in is
    // around A, not between A and B.
    let state = arena([placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(10, 0), [RIFLE])]);
    state = laySmoke(state, "A", squareCell(0, 0));

    // OUT (A in the cloud → B in the open): no cover. d20=12 ≥ evasion 8 ⇒ HIT, no difficulty die
    // drawn, so the fixture's 2nd value (5) is the damage d6 and the 3rd goes unused. The spare
    // die is deliberate: it lets a REGRESSED engine (one that wrongly draws a difficulty die here)
    // fail on the `cover` assertion below rather than on a dice-exhaustion throw, which would
    // report the same red for a much less legible reason.
    const out = toHit(resolved(resolve({ state, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5, 4])) })));
    expect(out.cover).toBeUndefined();
    expect(out.statusAccuracy?.cover).toBeUndefined();
    expect(out.total).toBe(12);
    expect(out.result).toBe("hit");

    // IN (B in the open → A inside the cloud): soft, via the occupancy grant. One difficulty d6
    // (face 5) ⇒ 12−5=7 < 8 ⇒ MISS. Asserting BOTH directions is the point: a fix that simply
    // deleted area cover would pass the OUT case above and fail here.
    const into = toHit(
      resolved(resolve({
        state,
        intent: ATTACK("w_rifle", { attacker: "B", target: { kind: "unit", id: "A" } }),
        input: diceInputSource(scriptedDiceSource([12, 5])),
      })),
      "A",
    );
    expect(into.cover).toBe("soft");
    expect(into.statusAccuracy?.cover).toBe(-1);
    expect(into.accuracy).toBe(-5);
    expect(into.total).toBe(7);
    expect(into.result).toBe("miss");
  });

  test("DIRECTION: it holds from EVERY cell of your own cloud — not just the rim nearest the target", () => {
    // An endpoint-excluding engine confers cover from 4 of these 5 cells and not the 5th: standing
    // at the far rim (x=7) leaves no cloud cell on the spine's INTERMEDIATE stretch, while standing
    // anywhere behind it did. Cover that flips on one step of movement within one cloud is an
    // artifact of the endpoint exclusion, not a rule — pin all five.
    for (const ax of [3, 4, 5, 6, 7]) {
      let state = arena([placed("A", squareCell(ax, 0), [RIFLE]), placed("B", squareCell(12, 0))]);
      state = laySmoke(state, "A", squareCell(5, 0)); // r=2 ⇒ x∈[3,7]; A stands inside it at every ax.
      const t = toHit(resolved(resolve({ state, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5, 4])) })));
      expect(t.cover).toBeUndefined();
      expect(t.result).toBe("hit");
    }
  });

  test("DIRECTION does NOT kill the line rule: a cloud you are NOT standing in, sitting BETWEEN you and the target, still grants soft (Core p.66)", () => {
    // A(0,0) → B(10,0); cloud at (5,0) r=2 ⇒ x∈[3,7], squarely between them and containing NEITHER.
    // B stands at x=10, OUTSIDE the cloud — so the occupancy floor cannot be what grants this, which
    // isolates the intervening/line grant. RAW p.66: "if the line… is broken up by smoke… the target
    // has soft cover." A fix that withheld area cover whenever it touched the shooter's side of the
    // board, rather than only the cloud the shooter is inside, would go red here.
    let state = arena([placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(10, 0))]);
    state = laySmoke(state, "A", squareCell(5, 0));
    const t = toHit(resolved(resolve({ state, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5])) })));
    expect(t.cover).toBe("soft");
    expect(t.statusAccuracy?.cover).toBe(-1);
    expect(t.total).toBe(7);
    expect(t.result).toBe("miss");
  });

  test("DIRECTION does NOT kill the occupancy grant: both units inside the SAME cloud ⇒ the target is still covered", () => {
    // Core p.120 is unconditional — "ALL characters and objects within the blast area benefit from
    // soft cover" — with no carve-out for an attacker who shares the cloud. So withholding the
    // shooter's own cloud is scoped to the LINE grant only; the target's own occupancy still reads
    // the full area set. A fix that dropped the shooter's cloud from both paths would go red here.
    let state = arena([placed("A", squareCell(3, 0), [RIFLE]), placed("B", squareCell(7, 0))]);
    state = laySmoke(state, "A", squareCell(5, 0)); // r=2 ⇒ x∈[3,7]: A and B are both inside.
    const t = toHit(resolved(resolve({ state, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5])) })));
    expect(t.cover).toBe("soft");
    expect(t.statusAccuracy?.cover).toBe(-1);
    expect(t.total).toBe(7);
    expect(t.result).toBe("miss");
  });

  test("TWO OVERLAPPING clouds: removing one leaves the OTHER's cover intact — the case that disqualified the terrain route (D1)", () => {
    // cloudA thrown at (5,0) r=2 covers x∈[3,7]; cloudB thrown at (9,0) r=2 covers x∈[7,11] —
    // they overlap exactly at x=7. Same thrower, two DIFFERENT origins ⇒ two distinct areas
    // (create_area's idempotency is keyed on carrier+origin, not carrier alone).
    let state = arena([
      placed("A", squareCell(0, 0), [RIFLE]),
      placed("SHARED", squareCell(7, 0)), // covered by BOTH clouds
      placed("ONLY_A", squareCell(5, 0)), // covered ONLY by cloudA
    ]);
    state = laySmoke(state, "A", squareCell(5, 0));
    state = laySmoke(state, "A", squareCell(9, 0));
    const areas = Object.values(state.areaEffects ?? {});
    expect(areas).toHaveLength(2);
    const cloudA = areas.find((a) => JSON.stringify(a.origin) === JSON.stringify(squareCell(5, 0)));
    if (!cloudA) throw new Error("cloudA (origin (5,0)) not found among the two minted areas");

    const attackSharedOrOnlyA = (id: string) => ATTACK("w_rifle", { target: { kind: "unit", id } });

    const sharedBefore = toHit(resolved(resolve({ state, intent: attackSharedOrOnlyA("SHARED"), input: diceInputSource(scriptedDiceSource([12, 5])) })), "SHARED");
    expect(sharedBefore.cover).toBe("soft");
    const onlyABefore = toHit(resolved(resolve({ state, intent: attackSharedOrOnlyA("ONLY_A"), input: diceInputSource(scriptedDiceSource([12, 5])) })), "ONLY_A");
    expect(onlyABefore.cover).toBe("soft");

    // Disperse cloudA (area_remove, the mechanism the dispersal observer triggers) — cloudB untouched.
    state = removeArea(state, cloudA);
    expect(Object.keys(state.areaEffects ?? {})).toHaveLength(1);

    const sharedAfter = toHit(resolved(resolve({ state, intent: attackSharedOrOnlyA("SHARED"), input: diceInputSource(scriptedDiceSource([12, 5])) })), "SHARED");
    expect(sharedAfter.cover).toBe("soft"); // still covered — by cloudB now.
    const onlyAAfter = toHit(resolved(resolve({ state, intent: attackSharedOrOnlyA("ONLY_A"), input: diceInputSource(scriptedDiceSource([12, 4])) })), "ONLY_A");
    expect(onlyAAfter.cover).toBeUndefined(); // cloudA's own cell is uncovered now, and cloudB never touched it.
  });
});
