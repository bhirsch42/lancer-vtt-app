/**
 * Entry test — `ms_beckoner`'s Invade options.
 *
 * BECKON: "You take 1d6+2 AP energy damage and swap places with your target, both characters
 * teleporting to the other's position. Your target must be a Mech and be the same Size as you or
 * larger, or this action fails. Characters can only be swapped to spaces they could normally stand
 * or move on." (Ruling 8: an illegal Beckon is never offered and is refused before the dice.)
 *
 * SUMMON: "All characters within range 3 of your target are pulled adjacent to them, or as close as
 * possible."
 *
 * Whiz carries the system through a real `spawnMech` and invades through the real referee.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, customTerrainCell, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { diceInputSource, gatherInvadeOptions, refereeIntent, resolve, scriptedDiceSource, SEED_OVERLAY, spawnMech, type LoadedOverlay } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const SYSTEM = "ms_beckoner";
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [SYSTEM]: loadEntry(SYSTEM) };
const BECKON = `${SYSTEM}#beckon`;
const SUMMON = `${SYSTEM}#summon`;

const compendium = loadCoreCompendium();

function invader(id: string, systems: string[]): Combatant {
  const pilot: PilotData = {
    id: `p-${id}`,
    callsign: id,
    name: id,
    level: 2,
    mechSkills: { hull: 0, agi: 0, sys: 2, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: id, frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    owner: "actor-1",
  };
  const r = spawnMech({ combatantId: id, pilotData: pilot, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  return { ...r.value, name: id };
}

/** A hostile mech: the fixture with a structure track, which is what makes it a Mech here. */
function mech(id: string, size = 1): Combatant {
  const c = combatant(id, { allegiance: "npc", kind: "mech", edef: 8, size });
  return { ...c, base: { ...c.base, maxStructure: 4 } };
}

/** Place each `[id, x, y]` with the GM's free placement. */
function placed(state: EncounterState, at: readonly (readonly [string, number, number])[]): EncounterState {
  let s = state;
  for (const [id, x, y] of at) s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: id, to: squareCell(x, y) })).state;
  return s;
}

/** Whiz (Size 1) at (0,6); `ronin` at (0,0) unless placed elsewhere. */
function field(opts: { ronin?: Combatant; systems?: string[]; extra?: Combatant[]; at?: (readonly [string, number, number])[] } = {}): EncounterState {
  return placed(arena(invader("Whiz", opts.systems ?? [SYSTEM]), opts.ronin ?? mech("Ronin"), ...(opts.extra ?? [])), [["Whiz", 0, 6], ["Ronin", 0, 0], ...(opts.at ?? [])]);
}

const invade = (choices: Record<string, string>): RequestAttack => ({
  type: "request_attack",
  attacker: "Whiz",
  target: { kind: "unit", id: "Ronin" },
  accuracy: 0,
  tech: true,
  weapon: "act_invade",
  choices,
});

/** Whiz invades Ronin with `option` (a d20 of 15 hits E-Defense 8, then any further `dice`). */
function invaded(state: EncounterState, option: string, dice: number[] = []) {
  return refereeIntent(state, invade({ invade_option: option }), { actorId: "Whiz", dice: scriptedDiceSource([15, ...dice]), overlay: OVERLAY, checkpointConsumers: [] });
}

function after(state: EncounterState, option: string, dice: number[] = []): EncounterState {
  const plan = invaded(state, option, dice);
  if (plan.rejection) throw new Error(plan.rejection.message);
  if (plan.needsDecision) throw new Error(`halted on ${plan.needsDecision.promptId}`);
  return plan.finalState;
}

/** The options Whiz's post-hit Invade menu offers against Ronin. */
function offered(state: EncounterState): string[] {
  const r = resolve({ state, intent: invade({}), input: diceInputSource(scriptedDiceSource([15])), actorId: "Whiz", effects: { interactive: true, overlay: OVERLAY } });
  if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
  return r.options.map((o) => o.id);
}

const posOf = (state: EncounterState, id: string) => state.combatants[id]!.pos;

describe("Beckoner — Beckon", () => {
  test("the two anchors swap, and Whiz takes 1d6+2 AP energy", () => {
    const before = field();
    const swapped = after(before, BECKON, [4]);
    expect(posOf(swapped, "Whiz")).toEqual(squareCell(0, 0));
    expect(posOf(swapped, "Ronin")).toEqual(squareCell(0, 6));
    expect(before.combatants.Whiz!.current.hp - swapped.combatants.Whiz!.current.hp).toBe(6);
    expect(swapped.combatants.Ronin!.current.hp).toBe(before.combatants.Ronin!.current.hp);
  });

  test("a larger target swaps too: a Size 2 Ronin's anchor takes Whiz, and Whiz's takes Ronin's 2x2", () => {
    const swapped = after(field({ ronin: mech("Ronin", 2) }), BECKON, [1]);
    expect(posOf(swapped, "Whiz")).toEqual(squareCell(0, 0));
    expect(posOf(swapped, "Ronin")).toEqual(squareCell(0, 6));
  });

  /** Each of RAW's three failures: filtered from the menu, and refused before the dice when pre-answered. */
  function filtered(state: EncounterState) {
    expect(offered(state)).not.toContain(BECKON);
    expect(offered(state)).toContain(SUMMON);
    const plan = refereeIntent(state, invade({ invade_option: BECKON }), { actorId: "Whiz", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
    expect(plan.rejection).toBeDefined();
  }

  test("offered against a Size 1 mech", () => {
    expect(offered(field())).toContain(BECKON);
  });

  test("a smaller target is filtered", () => {
    filtered(field({ ronin: mech("Ronin", 0.5) }));
  });

  test("a non-Mech target (no structure track) is filtered", () => {
    filtered(field({ ronin: combatant("Ronin", { allegiance: "npc", kind: "mech", edef: 8 }) }));
  });

  test("an illegal footprint is filtered: a Size 2 Ronin's 2x2 at Whiz's anchor would cover a wall", () => {
    const state = unwrap(applyEncounter(field({ ronin: mech("Ronin", 2) }), { type: "set_terrain", actorId: "gm", cell: squareCell(1, 7), terrain: customTerrainCell({ blocksMovement: true }) })).state;
    filtered(state);
  });
});

describe("Beckoner — Summon", () => {
  /**
   * Ronin at (5,5), Whiz far off at (0,12). Near at (5,7) (range 2), Far at (8,5) (range 3),
   * Walled at (2,5) (range 3, a wall at (4,5)), Beyond at (5,1) (range 4), Close at (5,4) (adjacent).
   */
  function summonField(): EncounterState {
    const names = ["Near", "Far", "Walled", "Beyond", "Close"];
    const s = field({
      extra: names.map((n) => combatant(n, { allegiance: n === "Far" ? "pc" : "npc" })),
      at: [["Whiz", 0, 12], ["Ronin", 5, 5], ["Near", 5, 7], ["Far", 8, 5], ["Walled", 2, 5], ["Beyond", 5, 1], ["Close", 5, 4]],
    });
    return unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(4, 5), terrain: customTerrainCell({ blocksMovement: true }) })).state;
  }

  test("characters at ranges 2 and 3 end adjacent, an adjacent one stays", () => {
    const s = after(summonField(), SUMMON);
    expect(posOf(s, "Near")).toEqual(squareCell(5, 6));
    expect(posOf(s, "Far")).toEqual(squareCell(6, 5));
    expect(posOf(s, "Close")).toEqual(squareCell(5, 4));
    expect(posOf(s, "Ronin")).toEqual(squareCell(5, 5));
  });

  test("one blocked by an obstruction is pulled as close as possible", () => {
    expect(posOf(after(summonField(), SUMMON), "Walled")).toEqual(squareCell(3, 5));
  });

  test("a character at range 4 doesn't move", () => {
    expect(posOf(after(summonField(), SUMMON), "Beyond")).toEqual(squareCell(5, 1));
  });
});

describe("Beckoner — the wrong carrier", () => {
  test("a mech without the system is offered none of its options", () => {
    expect(gatherInvadeOptions(field(), "Whiz", OVERLAY).map((o) => o.id)).toEqual([BECKON, SUMMON]);
    expect(gatherInvadeOptions(field({ systems: [] }), "Whiz", OVERLAY)).toEqual([]);
  });

  test("its pre-answered Beckon is refused before the dice", () => {
    const plan = refereeIntent(field({ systems: [] }), invade({ invade_option: BECKON }), { actorId: "Whiz", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
    expect(plan.rejection?.message).toContain(`has no invade option "${BECKON}"`);
  });
});
