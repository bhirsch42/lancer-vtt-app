/**
 * `search.ts` proofs — three tiers:
 *
 * 1. **Search primitives** (`minimax`'s own recursion): depth-0 reduces to a direct
 *    `evaluateState` read (the base case, exactly), and on a fixture where the opponent has
 *    nothing left to reply with, depth-2 degenerates BYTE-IDENTICALLY to depth-1 (and agrees
 *    with `rankMacroMoves`' own top-1 pick).
 * 2. **The lookahead honesty check**: a hand-seeded fixture where `rankMacroMoves`' top-1 (the 1-ply
 *    advisor) walks into a devastating opponent counter-attack the static evaluator can't see
 *    (it only ever reads the opponent's CURRENT position/range, never a future move) — the
 *    depth-2 search sees the reply coming and picks a genuinely safer move instead, with a
 *    strictly better worst-case value than the advisor's own pick.
 * 3. **The chance-node value-add proof** ("chance-node value-add" below): a REAL crit/hit
 *    destroying a weak hostile removes ITS OWN ply-2 counter-attack — a consequence a folded-leaf
 *    projection structurally cannot see (it never applies the attack, so the opponent's own reply
 *    search always sees the target still alive and threatening). `chanceNode.test.ts` carries the
 *    separate, independent-oracle CORRECTNESS proof for the bucketing arithmetic itself; this file
 *    proves the value-add through the actual `minimax`/`buildAttackChanceNode` composition
 *    `search.ts` uses in production, not a re-derivation.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { SEED_OVERLAY } from "@lancer-vtt/rules";
import { rankMacroMoves, withPositionSwap } from "./advisor";
import { buildAttackChanceNode } from "./chanceNode";
import { DEATHMATCH_TERMS, evaluateState } from "./evaluator";
import { generateMacroMoves } from "./generator";
import { minimax, searchBestMacroMove } from "./search";

const GM = "gm";
const compendium = loadCoreCompendium();

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons: [], ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function npc(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 8, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", weapons: [], ...over },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function activate(s: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: id })).state;
}

const RIFLE = { id: "rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

describe("minimax — depth 0 reduces to a direct evaluateState read", () => {
  test("depth <= 0 is byte-identical to evaluateState, regardless of mover", () => {
    const state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)));
    const expected = evaluateState({ state, side: "pc", overlay: SEED_OVERLAY }, DEATHMATCH_TERMS).total;
    const common = { state, compendium, overlay: SEED_OVERLAY, terms: DEATHMATCH_TERMS, maxDestinations: 10 };
    expect(minimax({ ...common, mover: "pc", perspective: "pc", depth: 0 }).value).toBe(expected);
    expect(minimax({ ...common, mover: "npc", perspective: "pc", depth: 0 }).value).toBe(expected);
    expect(minimax({ ...common, mover: "pc", perspective: "pc", depth: -1 }).value).toBe(expected);
    // depth 0's base case never picks a move — `choice` is null.
    expect(minimax({ ...common, mover: "pc", perspective: "pc", depth: 0 }).choice).toBeNull();
  });
});

describe("searchBestMacroMove — degenerates to the no-reply case when the opponent can't respond", () => {
  test("depth 2 is byte-identical to depth 1, and agrees with rankMacroMoves' own top-1, when the sole hostile is Destroyed (still a legal attack target, but never a legal reply candidate)", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { evasion: -10 }, squareCell(2, 0)));
    // Destroyed removes B from `ableUnactedOnSide` (`activationPick.test.ts`'s own precedent:
    // "skips a destroyed unit even though it hasn't formally acted") without removing it as an
    // attack target (`generateMacroMoves` still proposes attacking it) — a clean way to force a
    // genuinely EMPTY reply-candidate pool without fighting round/turn-order legality.
    state = unwrap(applyEncounter(state, { type: "apply_status", actorId: GM, combatantId: "B", status: "Destroyed" })).state;
    state = activate(state, "A");

    const depth1 = searchBestMacroMove({ state, actorId: "A", compendium, maxDestinations: 20, depth: 1 });
    const depth2 = searchBestMacroMove({ state, actorId: "A", compendium, maxDestinations: 20, depth: 2 });
    expect(depth1).toBeDefined();
    expect(depth2).toBeDefined();
    expect(depth2!.move.id).toBe(depth1!.move.id);
    expect(depth2!.value).toBeCloseTo(depth1!.value, 9);
    expect(depth2!.worstCaseReply).toBeNull();

    // Cross-check against `rankMacroMoves`' own top-1: same DESTINATION (both agree "here" is
    // the best place to be) — not necessarily the same move id. `rankMacroMoves` additionally
    // scores an attack-bearing plan's own `attackBonus` on top of the position read, so it
    // prefers the "...+attack" variant at that destination over the bare "stay"; the search's
    // own leaf value (`evaluateState` alone) doesn't distinguish the two, since
    // `evDamageOutputTerm` already folds "best available attack from here" independent of
    // whether THIS SPECIFIC move formally declares it (documented in `search.ts`'s header).
    const advisorTop = rankMacroMoves({ state, actorId: "A", compendium, maxDestinations: 20 })[0];
    expect(advisorTop).toBeDefined();
    expect(depth2!.move.destination).toEqual(advisorTop!.move.destination);
  });
});

describe("searchBestMacroMove — the honesty check: 2-ply search outplays the 1-ply argmax", () => {
  // A (pc) can move adjacent to a weak, easy-to-kill B (npc) for a real attack — but that SAME
  // forward position is within C (npc)'s reach-plus-melee-range once C activates and closes in,
  // so C's reply lands it ALSO adjacent to A. Being engaged by TWO hostiles at once is a real
  // `positionTerm` penalty (`evaluator.ts`: "a single engagement is neutral, 2+ is bad") that the
  // 1-ply advisor's own pre-reply read can't see (B and C never move in ITS evaluation) — a
  // devastating counter the static evaluator only catches once the SEARCH actually walks the
  // opponent's own reply.
  //
  // Chance-node bucketing makes this a SHARPER honesty check: the search credits attacking B's
  // genuine material value (B's evasion −5 means it's hit/crit nearly every roll) rather than a
  // position-invariant fold, under which attacking-vs-not would tie exactly at a given
  // destination. So the search doesn't merely DECLINE the attack — it finds a DIFFERENT, safer
  // destination that still lands the same
  // rifle-short shot on B while staying out of C's reach, strictly beating the advisor's own
  // forward (into-C's-reach) pick. This is a stronger result than "when in doubt, do nothing":
  // the search gets the attack's value AND avoids the trap the advisor walks into.
  function ambushArena(): EncounterState {
    const RIFLE_SHORT = { id: "rifle-short", name: "Rifle", damage: { count: 1, sides: 6, bonus: 2, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 2 }], ap: false, overkill: false, reliable: 0 };
    const DEVASTATOR = { id: "devastator", name: "Devastator", damage: { count: 4, sides: 6, bonus: 8, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 1 }], ap: false, overkill: false, reliable: 0 };
    let state = arena(
      mech("A", { weapons: [RIFLE_SHORT], speed: 4 }, squareCell(0, 0)),
      npc("B", { evasion: -5 }, squareCell(4, 0)),
      npc("C", { weapons: [DEVASTATOR], attackBonus: 3, speed: 3 }, squareCell(7, 0)),
    );
    state = activate(state, "A");
    return state;
  }

  test("the advisor's top-1 takes the exposed easy kill from an unsafe spot; the search takes the SAME kill from a safer one", () => {
    const state = ambushArena();

    const advisorTop = rankMacroMoves({ state, actorId: "A", compendium, maxDestinations: 20 })[0]!;
    // The advisor took the bait: an attack against the easy kill, from a forward position.
    expect(advisorTop.move.attack).not.toBeNull();

    const searched = searchBestMacroMove({ state, actorId: "A", compendium, maxDestinations: 20, depth: 2 })!;
    expect(searched).toBeDefined();

    // (a) The search picks a DIFFERENT destination than the advisor's top-1 — still attacking B
    // (the chance node credits that value honestly), but from a spot C can't also reach.
    expect(searched.move.id).not.toBe(advisorTop.move.id);
    expect(searched.move.destination).not.toEqual(advisorTop.move.destination);
    expect(searched.move.attack).not.toBeNull();
    expect(searched.move.attack!.target.id).toBe("B");

    // (b) The search's chosen move has a strictly BETTER worst-case value than the advisor's own
    // pick would — computed independently via the SAME `minimax` primitive, one ply deep from
    // the state after committing to the advisor's chosen destination (not a re-derivation of the
    // search's own internal bookkeeping — a fresh call against the advisor's move specifically).
    const afterAdvisorMove = withPositionSwap(state, "A", advisorTop.move.destination);
    const advisorWorstCase = minimax({
      state: afterAdvisorMove,
      mover: "npc",
      perspective: "pc",
      depth: 1,
      compendium,
      overlay: SEED_OVERLAY,
      terms: DEATHMATCH_TERMS,
      maxDestinations: 20,
    });
    expect(searched.value).toBeGreaterThan(advisorWorstCase.value);

    // The ADVISOR's move walks into C specifically (C closes in and engages A, per the fixture's
    // own header doc) — the devastating reply is real, not a vacuous "nobody could respond".
    expect(advisorWorstCase.choice).not.toBeNull();
    expect(advisorWorstCase.choice!.responderId).toBe("C");

    // The SEARCH's own chosen move's worst-case reply is harmless by comparison — B (weaponless,
    // out of C's reach from here) is the worst anyone can do to it, never C.
    expect(searched.worstCaseReply?.responderId).toBe("B");
  });
});

describe("chance-node value-add — a crit/hit's real consequence the 4.1a fold couldn't see (Phase 4.1b)", () => {
  // A (pc) can one-shot a fragile B (npc, maxHp 4) with ONE_SHOT — any hit OR crit deals well over
  // 4 damage, destroying B outright and removing it from `ableUnactedOnSide` (`isAble`'s own
  // `hp > 0` gate, no explicit "Destroyed" status needed). If B instead survives (a miss), it gets
  // to reply at ply 2 with its own real weapon (RETALIATOR) — a genuine threat a folded-leaf
  // projection (which never applies the attack at all) always assumes is still live.
  const ONE_SHOT = { id: "one-shot", name: "One-Shot Cannon", damage: { count: 4, sides: 6, bonus: 6, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };
  const RETALIATOR = { id: "retaliator", name: "Retaliator", damage: { count: 2, sides: 6, bonus: 4, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

  function fragileArena(): EncounterState {
    let state = arena(
      mech("A", { weapons: [ONE_SHOT], attackBonus: 2 }, squareCell(0, 0)),
      npc("B", { evasion: 8, maxHp: 4, weapons: [RETALIATOR], attackBonus: 3 }, squareCell(3, 0)),
    );
    state = { ...state, combatants: { ...state.combatants, B: { ...state.combatants["B"]!, current: { ...state.combatants["B"]!.current, hp: 4 } } } };
    return activate(state, "A");
  }

  test("the chance-node (weighted-average) value strictly exceeds the OLD folded-leaf value for the SAME macro-move", () => {
    const state = fragileArena();
    const moves = generateMacroMoves({ state, actorId: "A", compendium, maxDestinations: 5 });
    const move = moves.find((m) => !m.moved && m.attack?.target.id === "B");
    expect(move).toBeDefined();

    // The folded-leaf value for this exact macro-move: position-swap only (no attack ever
    // applied — B stays alive, untouched), then one ply of the opponent's own best reply. This is
    // exactly what `valueOfMacroMove`'s fallback branch computes for an out-of-scope attack.
    const oldValue = minimax({
      state: withPositionSwap(state, "A", move!.destination),
      mover: "npc",
      perspective: "pc",
      depth: 1,
      compendium,
      overlay: SEED_OVERLAY,
      terms: DEATHMATCH_TERMS,
      maxDestinations: 5,
    }).value;

    // The chance-node value: the SAME composition `valueOfMacroMove` uses internally
    // (`buildAttackChanceNode` + one ply of `minimax` per bucket, weighted) — reconstructed here
    // from the exported primitives, not read off a hidden internal number.
    const node = buildAttackChanceNode({ state, actorId: "A", move: move!, compendium, overlay: SEED_OVERLAY });
    expect(node).not.toBeNull();
    expect(node!.buckets.map((b) => b.bucket).sort()).toEqual(["crit", "hit", "miss"]);
    const newValue = node!.buckets.reduce(
      (sum, b) =>
        sum +
        b.weight *
          minimax({ state: b.state, mover: "npc", perspective: "pc", depth: 1, compendium, overlay: SEED_OVERLAY, terms: DEATHMATCH_TERMS, maxDestinations: 5 }).value,
      0,
    );

    // The REAL consequence, verified directly (not assumed): B is destroyed in the hit AND crit
    // buckets (hp clamped to 0 by the real reducer, `applyResolved.ts`'s own `hp_delta` clamp),
    // alive and untouched in the miss bucket.
    const missBucket = node!.buckets.find((b) => b.bucket === "miss")!;
    const hitBucket = node!.buckets.find((b) => b.bucket === "hit")!;
    const critBucket = node!.buckets.find((b) => b.bucket === "crit")!;
    expect(missBucket.state.combatants["B"]!.current.hp).toBe(4);
    expect(hitBucket.state.combatants["B"]!.current.hp).toBe(0);
    expect(critBucket.state.combatants["B"]!.current.hp).toBe(0);

    // The value-add: the chance-weighted average (which includes the hit/crit branches where B's
    // own counter-attack is gone) is strictly better for A than the old fold's single number
    // (which is exactly the miss branch's own reply-considered value — the OLD approach's leaf
    // never modeled anything else). Distinct AND more correct: the old value equals neither B's
    // destruction outcome nor a real average of all three.
    expect(newValue).toBeGreaterThan(oldValue);
  });
});
