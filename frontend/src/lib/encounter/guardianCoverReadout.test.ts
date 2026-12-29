/**
 * The Goliath's Guardian ("Allied characters can use the Goliath for hard cover", Core p.300) in the
 * browser's cover read-outs. The attack's to-hit folds the Goliath as hard cover through
 * `alliedCoverCells`; the board's attack-sightline hatch (`armedCellSightlines`) and the TILE pane's
 * resolved shot (`describeCell`) must say the same thing, or the GM sees "no cover" for a shot that
 * applies hard. Same field as `packages/ai/src/ev.guardian.test.ts`, which pins the resolver's side.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { diceInputSource, loadOverlay, resolve, scriptedDiceSource, SEED_OVERLAY, type LoadedOverlay } from "@lancer-vtt/rules";
import { armedCellSightlines } from "./combatInspector";
import { describeCell } from "../../routes/home/terrainCellDescription";

const GUARDIAN_ID = "npcf_guardian_goliath";
const WITH_GUARDIAN: LoadedOverlay = { ...SEED_OVERLAY, ...loadOverlay([{ id: GUARDIAN_ID, effects: [{ kind: "modifier", mod: { coverToAllies: "hard" } }] }]) };
const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 0, sides: 0, bonus: 2, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 15 }] };

function unit(id: string, opts: { x: number; y: number; side: "pc" | "npc"; size?: number; features?: string[] }): Combatant {
  return {
    id,
    kind: opts.side === "pc" ? "mech" : "npc",
    name: id,
    base: {
      allegiance: opts.side, maxHp: 30, maxHeat: 8, armor: 0, evasion: 5, edef: 8, speed: 4, size: opts.size ?? 1, attackBonus: 0, saveTarget: 10, weapons: [RIFLE],
      ...(opts.features ? { npcFeatureEffectIds: opts.features } : {}),
    },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos: squareCell(opts.x, opts.y),
  };
}

/** The Goliath covers x 4..6, y 0..2; `ally` (npc) stands adjacent to its far side, the `pc` shoots from x 0. */
function field(): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of [
    unit("goliath", { x: 5, y: 1, side: "npc", size: 3, features: [GUARDIAN_ID] }),
    unit("pc", { x: 0, y: 1, side: "pc" }),
    unit("ally", { x: 7, y: 1, side: "npc" }),
  ]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

const ALLY_CELL = squareCell(7, 1);
const ALLY_KEY = "7,1";

describe("Guardian: the browser's cover read-outs agree with the attack's to-hit", () => {
  const state = field();
  const attacker = state.combatants["pc"]!;

  test("the resolver applies hard cover to the ally behind the Goliath (the claim the read-outs must match)", () => {
    const r = resolve({
      state,
      intent: { type: "request_attack", attacker: "pc", target: { kind: "unit", id: "ally" }, weapon: RIFLE.id, accuracy: 0 },
      input: diceInputSource(scriptedDiceSource([15, 3, 3])),
      actorId: "gm",
      effects: { interactive: false, overlay: WITH_GUARDIAN },
    });
    if (!("steps" in r)) throw new Error("expected a resolution");
    expect((r.steps.find((s) => s.op === "to_hit") as Extract<ResolvedStep, { op: "to_hit" }>).statusAccuracy?.cover).toBe(-2);
  });

  test("armedCellSightlines reads the ally's cell as hard cover with the overlay, and none without it", () => {
    const reachCells = [{ key: ALLY_KEY, cell: ALLY_CELL }];
    expect(armedCellSightlines({ state, attacker, reachCells, weapon: RIFLE, overlay: WITH_GUARDIAN })).toEqual([{ key: ALLY_KEY, visible: true, cover: "hard" }]);
    expect(armedCellSightlines({ state, attacker, reachCells, weapon: RIFLE })).toEqual([{ key: ALLY_KEY, visible: true, cover: "none" }]);
  });

  test("the TILE pane's resolved shot says hard cover too", () => {
    const d = describeCell({ state, cell: ALLY_CELL, armed: { attacker, weapon: RIFLE, overlay: WITH_GUARDIAN } });
    expect(d.resolved?.cover).toBe("hard");
  });
});
