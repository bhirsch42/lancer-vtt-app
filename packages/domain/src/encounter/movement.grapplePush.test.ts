/**
 * The dominant grappler's own move treats its dragged partner as no obstacle (`projects/grapple-move-feel.md`
 * Defect 2; RAW Core p.69, the smaller party "moves when the larger party moves, mirroring their
 * movement"). It may step into, along and past the partner, because the post-move drag carries the
 * partner on by the same displacement. An endpoint over the partner is legal only when that
 * mirrored cell is a legal landing for the partner.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { GRAPPLED_STATUS, squareCell, type Combatant, type EncounterState, type StatusInstance } from "./types";
import { GRAPPLE_DOMINANCE_STATUS } from "./grappleDominance";
import { reachableForCombatant } from "./movement";
import { customTerrainCell, setCellTerrain } from "./terrain";
import { worldFor } from "./world";

const ACTOR = "actor-1";
const until = { kind: "until_removed" } as const;

function unit(args: { id: string; side: "pc" | "npc"; size: number; x: number; y: number; statuses: StatusInstance[] }): Combatant {
  return {
    id: args.id,
    kind: args.side === "pc" ? "mech" : "npc",
    name: args.id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: args.size, allegiance: args.side },
    current: { hp: 10, heat: 0 },
    statuses: args.statuses,
    pos: squareCell(args.x, args.y),
  };
}

/** `big` (pc) grapples hostile `small` (npc); `big` is acting. Sizes and a Grapple Dominance marker per case. */
function pair(args: { bigSize: number; big: [number, number]; small: [number, number]; contestWon?: boolean }): EncounterState {
  const big = unit({
    id: "big",
    side: "pc",
    size: args.bigSize,
    x: args.big[0],
    y: args.big[1],
    statuses: [
      { name: GRAPPLED_STATUS, expiry: until, source: "big", partner: "small" },
      ...(args.contestWon === true ? [{ name: GRAPPLE_DOMINANCE_STATUS, expiry: until, partner: "small" }] : []),
    ],
  });
  const small = unit({ id: "small", side: "npc", size: 1, x: args.small[0], y: args.small[1], statuses: [{ name: GRAPPLED_STATUS, expiry: until, source: "big", partner: "big" }] });
  let s = emptyEncounter("enc", "enc", "2d-square");
  for (const c of [big, small]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "big" })).state;
}

const move = (s: EncounterState, x: number, y: number) => applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "big", to: squareCell(x, y) });
const reach = (s: EncounterState) => new Set(reachableForCombatant(s, s.combatants.big!)!.keys());
const withWall = (s: EncounterState, x: number, y: number): EncounterState => ({
  ...s,
  terrain: setCellTerrain({ space: worldFor(s), terrain: s.terrain, cell: squareCell(x, y), entry: customTerrainCell({ blocksMovement: true }) }),
});

describe("the dominant grappler's move: its partner is no obstacle", () => {
  test("a Size 2 grappler steps one cell into its Size 1 partner", () => {
    const s = pair({ bigSize: 2, big: [4, 4], small: [6, 4] });
    expect(reach(s).has("5,4")).toBe(true);
    expect(move(s, 5, 4).ok).toBe(true);
  });

  test("a same-Size contest winner passes over its partner, which an equal-Size hostile otherwise blocks", () => {
    const s = pair({ bigSize: 1, big: [4, 4], small: [5, 4], contestWon: true });
    expect(reach(s).has("6,4")).toBe(true);
    expect(move(s, 6, 4).ok).toBe(true);
    expect(move(s, 5, 4).ok).toBe(true); // onto the partner's cell; it mirrors to (6,4).
  });

  test("an endpoint over the partner is refused when the partner's mirrored cell is walled", () => {
    const s = withWall(pair({ bigSize: 2, big: [4, 4], small: [6, 4] }), 7, 4);
    expect(reach(s).has("5,4")).toBe(false);
    expect(move(s, 5, 4).ok).toBe(false);
    // Not overlapping the partner, the guard has nothing to say: moving away still works.
    expect(move(s, 3, 4).ok).toBe(true);
  });

  test("without dominance (same Size, no contest) the partner still blocks", () => {
    const s = pair({ bigSize: 1, big: [4, 4], small: [5, 4] });
    expect(reach(s).has("5,4")).toBe(false);
    expect(move(s, 5, 4).ok).toBe(false);
  });
});
