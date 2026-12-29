/**
 * `dangerous-terrain` (Core p.62) tests — drives `resolveDangerousTerrainCheck` directly
 * (the rules-layer function the room's `applyMove`/`applyEndTurn` hand-chain calls) with
 * `scriptedDiceSource` against hand-computed fixtures: the ENGINEERING check pass/fail,
 * typed damage through the normal armor-mitigation path, the once-per-round cap (a
 * resource-stamped round number, not a boolean), and undo round-trip. Mirrors
 * `resolve.a2.test.ts`'s burn-tick fixture style (`resolveBurnTick` is this feature's
 * explicit template — see `resolveDangerousTerrainCheck`'s doc comment).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, customTerrainCell, emptyEncounter, hexCell, type Combatant, type EncounterState, type TerrainProperties } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import {
  resolveDangerousTerrainCheck,
  DANGEROUS_TERRAIN_DC,
  DANGEROUS_TERRAIN_DAMAGE,
  DANGEROUS_TERRAIN_RESOURCE_KEY,
  diceInputSource,
} from "./resolve";

const ACTOR = "gm";
const ORIGIN = hexCell(0, 0);
const DANGEROUS_CELL = hexCell(1, 0);

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = DANGEROUS_CELL): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

/** An encounter with `combatant` placed, plus a dangerous cell at {@link DANGEROUS_CELL} (kinetic
 *  default unless `hazard` overrides it). */
function arena(combatant: Combatant, hazard?: TerrainProperties["hazard"]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant })).state;
  s = unwrap(applyEncounter(s, {
    type: "set_terrain",
    actorId: ACTOR,
    cell: DANGEROUS_CELL,
    terrain: customTerrainCell(hazard ? { dangerous: true, hazard } : { dangerous: true }),
  })).state;
  return s;
}

/** Bump the encounter's round counter (a Tier-2 `set_activation` override — test-only shortcut for
 *  advancing the round without driving a full activation cycle). */
function atRound(state: EncounterState, round: number): EncounterState {
  return unwrap(applyEncounter(state, {
    type: "set_activation",
    actorId: ACTOR,
    activation: { ...state.activation, round },
  })).state;
}

describe("resolveDangerousTerrainCheck", () => {
  test("null when the combatant's cell isn't dangerous", () => {
    const state = arena(mech("B", {}, ORIGIN)); // placed off the dangerous cell
    expect(resolveDangerousTerrainCheck({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([])) })).toBeNull();
  });

  test("null when the combatant is unplaced", () => {
    const state = arena(mech("B", {}, null));
    expect(resolveDangerousTerrainCheck({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([])) })).toBeNull();
  });

  test("ENGINEERING check FAILS: deals 5 kinetic damage through Armor mitigation", () => {
    // save 0 → d20 1 + 0 = 1 < DC 10 → fail.
    const state = arena(mech("B", { armor: 2 }));
    const tick = resolveDangerousTerrainCheck({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([1])) });
    expect(tick).not.toBeNull();
    const save = tick!.steps.find((s) => s.op === "save");
    expect(save).toMatchObject({ op: "save", against: "engineering", dc: DANGEROUS_TERRAIN_DC, result: "fail" });
    // 5 kinetic - 2 armor = 3 dealt.
    const hp = tick!.steps.find((s) => s.op === "hp_delta");
    expect(hp).toMatchObject({ op: "hp_delta", target: "B", delta: -(DANGEROUS_TERRAIN_DAMAGE - 2) });
    // The round is spent regardless of outcome (`resource_set`).
    const spend = tick!.steps.find((s) => s.op === "resource_set");
    expect(spend).toMatchObject({ op: "resource_set", target: "B", key: DANGEROUS_TERRAIN_RESOURCE_KEY, val: 1, prev: 0 });

    const applied = unwrap(applyEncounter(state, tick!.command));
    expect(applied.state.combatants.B!.current.hp).toBe(17); // 20 - 3

    // Undo restores HP; the round-cap resource reads back as "not spent" (0) — the
    // `resource_set` inverse writes an explicit 0 rather than deleting the key when the
    // prior value was the absent-defaults-to-0 case, a pre-existing `resource_set`
    // round-trip nuance (`resolution.test.ts`'s "round-trips … (consume then undo)" only
    // claims byte-identity from an already-present key) — effectively equivalent, not a
    // structural diff worth asserting byte-for-byte here.
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state.combatants.B!.current.hp).toBe(20);
    expect(undone.state.combatants.B!.current.resources?.[DANGEROUS_TERRAIN_RESOURCE_KEY] ?? 0).toBe(0);
  });

  test("ENGINEERING check PASSES: no damage, but the round's attempt is still spent", () => {
    // RE-DERIVED for `decisions/0163`: the check reads the mover's ENGINEERING axis, not the
    // deleted flat `save`. ENGINEERING 10 → d20 1 + 10 = 11 ≥ DC 10 → pass, same shape as
    // before, but now the axis the check NAMES is the axis it READS.
    const state = arena(mech("B", { engineering: 10 }));
    const tick = resolveDangerousTerrainCheck({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([1])) });
    expect(tick).not.toBeNull();
    const save = tick!.steps.find((s) => s.op === "save");
    expect(save).toMatchObject({ op: "save", against: "engineering", dc: DANGEROUS_TERRAIN_DC, result: "pass" });
    expect(tick!.steps.some((s) => s.op === "hp_delta")).toBe(false);
    const spend = tick!.steps.find((s) => s.op === "resource_set");
    expect(spend).toMatchObject({ op: "resource_set", target: "B", key: DANGEROUS_TERRAIN_RESOURCE_KEY, val: 1, prev: 0 });

    const applied = unwrap(applyEncounter(state, tick!.command));
    expect(applied.state.combatants.B!.current.hp).toBe(20); // untouched

    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state.combatants.B!.current.hp).toBe(20);
    expect(undone.state.combatants.B!.current.resources?.[DANGEROUS_TERRAIN_RESOURCE_KEY] ?? 0).toBe(0);
  });

  test("once-per-round cap: a second trigger in the same round is a no-op", () => {
    const state = arena(mech("B", { engineering: 10 }));
    const first = resolveDangerousTerrainCheck({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([1])) });
    expect(first).not.toBeNull();
    const afterFirst = unwrap(applyEncounter(state, first!.command)).state;
    // A second trigger this round (the other entry-vs-end-of-turn point, or re-entering
    // the same/another dangerous cell) short-circuits — no dice drawn (empty script would
    // throw if it were consulted).
    const second = resolveDangerousTerrainCheck({ state: afterFirst, combatantId: "B", input: diceInputSource(scriptedDiceSource([])) });
    expect(second).toBeNull();
  });

  test("a new round resets the cap — the check fires again", () => {
    const state = arena(mech("B", { engineering: 10 }));
    const first = resolveDangerousTerrainCheck({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([1])) });
    let s = unwrap(applyEncounter(state, first!.command)).state;
    s = atRound(s, s.activation.round + 1); // next round opens
    const second = resolveDangerousTerrainCheck({ state: s, combatantId: "B", input: diceInputSource(scriptedDiceSource([1])) });
    expect(second).not.toBeNull();
    const spend = second!.steps.find((step) => step.op === "resource_set");
    expect(spend).toMatchObject({ val: s.activation.round, prev: 1 });
  });

  test("hazard type is read from the cell — burn ignores armor, kinetic doesn't", () => {
    const kinetic = arena(mech("B", { armor: 2 }), "kinetic");
    const kTick = resolveDangerousTerrainCheck({ state: kinetic, combatantId: "B", input: diceInputSource(scriptedDiceSource([1])) });
    const kHp = kTick!.steps.find((s) => s.op === "hp_delta");
    expect(kHp).toMatchObject({ delta: -(DANGEROUS_TERRAIN_DAMAGE - 2) }); // armor applies

    const burn = arena(mech("B", { armor: 2 }), "burn");
    const bTick = resolveDangerousTerrainCheck({ state: burn, combatantId: "B", input: diceInputSource(scriptedDiceSource([1])) });
    const bHp = bTick!.steps.find((s) => s.op === "hp_delta");
    expect(bHp).toMatchObject({ delta: -DANGEROUS_TERRAIN_DAMAGE }); // burn ignores armor
  });

  test("combatant with no marked resources at all doesn't crash the cap read (absent ⇒ 0)", () => {
    const state = arena(mech("B", { engineering: 10 }));
    expect(state.combatants.B!.current.resources).toBeUndefined();
    const tick = resolveDangerousTerrainCheck({ state, combatantId: "B", input: diceInputSource(scriptedDiceSource([1])) });
    expect(tick).not.toBeNull();
  });
});
