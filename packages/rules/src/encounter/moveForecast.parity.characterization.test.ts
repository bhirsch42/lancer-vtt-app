/**
 * **CHARACTERIZATION — `forecastMove` against `refereeMove`'s real fold** (`event-engine-lifecycle`
 * 1.5). The forecast is the browser's drag callout and the CLI's `forecast-move`; the fold is what
 * the room commits. One move, through both:
 *
 *   - **Reactions agree.** The forecast's reaction entries are the offers `refereeMove` halts on,
 *     in the order it halts on them: two Overwatch watchers, then an authored move reaction.
 *   - **Hazards do not appear in the forecast.** The fold runs the dangerous-terrain check and a
 *     mine detonation on this move; the forecast names neither. That is today's gap, not a ruling.
 *
 * `event-engine-lifecycle` Phase 5 moves both onto one chain (`move_declared`, `moved`); this pin
 * judges that the fold's halts and hazards come through, and says what the forecast showed
 * before. Unifying the forecast with the fold is `event-engine-retire`'s.
 *
 * Red witness (2026-10-11): reversing the gather's offer order in `gatherMoveCheckpoint` turns the
 * halt-order assertion red.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, customTerrainCell, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap, type RequestMove } from "@lancer-vtt/shared";
import type { DiceSource } from "../dice";
import { MOVE_CHECKPOINT_CONSUMERS, MOVE_REACTION_DECLINE_OPTION } from "./checkpointRegistry";
import { SEED_OVERLAY, type LoadedOverlay } from "./effects";
import { forecastMove } from "./moveForecast";
import { refereeMove } from "./referee/refereeMove";
import { spawnMine } from "./spawn/mine";

const GM = "gm";
const FROM = squareCell(5, 5);
/** Dangerous ground, two spaces west; the route passes a mine at (3,4). */
const TO = squareCell(3, 5);

const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  Marked: { id: "Marked", effects: [{ kind: "triggered", on: "move", optional: true, name: "covering_fire", effect: [] }] },
};

function unit(id: string, opts: { side: "pc" | "npc"; pos: Cell; statuses?: Combatant["statuses"] }): Combatant {
  const { side, pos, statuses = [] } = opts;
  return {
    id,
    kind: "mech",
    name: id.toUpperCase(),
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, maxStructure: 4, maxStress: 4, attackBonus: 0, allegiance: side, weapons: [] },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses,
  };
}

/** `mover` starts inside two hostiles' Threat and carries a mark `caster` reacts to. */
function arena(): EncounterState {
  const mine = { ...unwrap(spawnMine({ combatantId: "mine", name: "Mine", burstRadius: 1, damage: { count: 1, sides: 6 }, damageType: "kinetic", saveAxis: "systems", saveDc: 10 })), pos: squareCell(3, 4) };
  const cs = [
    unit("mover", { side: "pc", pos: FROM, statuses: [{ name: "Marked", expiry: { kind: "until_removed" }, source: "caster" }] }),
    unit("w1", { side: "npc", pos: squareCell(6, 5) }),
    unit("w2", { side: "npc", pos: squareCell(5, 6) }),
    unit("caster", { side: "npc", pos: squareCell(10, 10) }),
    mine,
  ];
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: TO, terrain: customTerrainCell({ dangerous: true }) })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "mover" })).state;
}

const TOP_FACE: DiceSource = { roll: (sides) => sides };

/** Drive the move through `refereeMove`, declining every offer. Returns who was asked, in order, and the committed plan's entry kinds. */
function fold(state: EncounterState): { asked: string[]; committed: string[] } {
  const asked: string[] = [];
  let intent: RequestMove = { type: "request_move", combatantId: "mover", to: TO };
  for (let i = 0; i < 8; i++) {
    const plan = refereeMove(state, intent, { actorId: GM, dice: TOP_FACE, overlay: OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });
    expect(plan.rejection).toBeUndefined();
    const nd = plan.needsDecision;
    if (nd === undefined) {
      const committed = plan.entries.flatMap((e) => {
        const c = e.command;
        if (c.type === "batch") return c.commands.map((x) => (x.type === "apply_resolved" ? x.kind ?? x.type : x.type));
        return [c.type === "apply_resolved" ? c.kind ?? c.type : c.type];
      });
      return { asked, committed };
    }
    asked.push(nd.who);
    const echo = nd.intent as RequestMove;
    intent = { ...echo, choices: { ...(echo.choices ?? {}), [nd.promptId]: MOVE_REACTION_DECLINE_OPTION } };
  }
  throw new Error("never committed");
}

describe("CHARACTERIZATION: the move forecast against the real fold", () => {
  test("the forecast's reactions are the fold's halts, in order; neither hazard the fold runs is forecast", () => {
    const state = arena();
    const forecast = forecastMove(state, { moverId: "mover", to: TO }, OVERLAY);
    const real = fold(state);
    expect(forecast?.entries.filter((e) => e.kind === "reaction").map((e) => (e.kind === "reaction" ? e.unitId : ""))).toEqual(real.asked);
    expect({ asked: real.asked, forecastKinds: forecast?.entries.map((e) => e.kind), committed: real.committed }).toEqual({
      asked: ["w1", "w2", "caster"],
      forecastKinds: ["reaction", "reaction", "reaction", "reachable_by"],
      committed: [...real.asked.map(() => "record_move_reaction_decline"), "move_token", "dangerous_terrain", "mine_detonation", "remove_combatant"],
    });
  });
});
