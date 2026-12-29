/**
 * The narrator's mine-check rows (Core p.106), over steps the engine itself emits
 * (`resolveMineDetection` / `resolveMineDisarm` over scripted dice), never hand-built. Moved here
 * from `ResultCard.test.tsx` with the ledger (`narration-ledger-retirement` 5.1), keeping the two
 * constraints `mine-detect-disarm` set:
 *
 *  1. **The oracle rule.** A failed Detect Mines records only its SYSTEMS save whether or not a mine
 *     is in range (`resolveMineDetection`), so its narration must read identically either way; a
 *     difference would tell a player a mine is there.
 *  2. **The reveal count.** A passed sweep counts only `concealed_set` steps with `concealed: false`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { resolveMineDetection, resolveMineDisarm } from "../mine";
import { spawnMine } from "../spawn";
import { DETECT_FAILED_NOTE, MINE_DETONATES_NOTE, MINE_DISARMED_NOTE, detectPassedNote, narrateResolution } from "./narrate";

const searcher: Combatant = {
  id: "s",
  kind: "mech",
  name: "Scout",
  pos: squareCell(0, 0),
  base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, sensors: 5, systems: 0, allegiance: "pc" },
  current: { hp: 10 },
  statuses: [],
};

function board(mines: number): EncounterState {
  let state = unwrap(applyEncounter(emptyEncounter("e", "e", "2d-square"), { type: "add_combatant", actorId: "gm", combatant: searcher })).state;
  for (let i = 0; i < mines; i++) {
    const mine = unwrap(spawnMine({ combatantId: `mine${i}`, name: "Mine", burstRadius: 1, damage: 3, damageType: "kinetic" }));
    state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: { ...mine, pos: squareCell(2 + 2 * i, 0) } })).state;
  }
  return state;
}

const detect = (mines: number, d20: number) => resolveMineDetection({ state: board(mines), actorId: "s", dice: scriptedDiceSource([d20]) })!.steps;
const narrate = (steps: readonly ResolvedStep[], action: string) =>
  narrateResolution({ steps, kind: action, about: { actor: "s", action, ...(action === "disarm_mine" ? { item: { name: "Mine" } } : {}) }, names: (id) => (id === "s" ? "Scout" : id) });

describe("the mine checks' narration (Core p.106)", () => {
  test("a failed sweep narrates identically with a mine in range and with none (the oracle rule)", () => {
    const withMine = narrate(detect(1, 2), "detect_mine");
    expect(withMine).toEqual(narrate(detect(0, 2), "detect_mine"));
    expect(withMine.story).toBe("Scout sweeps for mines — FAIL.");
    expect(withMine.receipt.at(-1)).toEqual({ label: "MINES", text: DETECT_FAILED_NOTE });
  });

  test("a pass counts only the revealed mines (`concealed_set` with `concealed: false`)", () => {
    expect(narrate(detect(2, 15), "detect_mine").receipt.at(-1)).toEqual({ label: "MINES", text: detectPassedNote(2) });
    expect(narrate(detect(0, 15), "detect_mine").receipt.at(-1)).toEqual({ label: "MINES", text: detectPassedNote(0) });
    // A `concealed_set` that CONCEALS is not a reveal and is not counted.
    const withConceal: ResolvedStep[] = [...detect(1, 15), { op: "concealed_set", target: "x", concealed: true, prev: false }];
    expect(narrate(withConceal, "detect_mine").receipt.at(-1)).toEqual({ label: "MINES", text: detectPassedNote(1) });
  });

  test("a disarm says whether the mine was removed or went off", () => {
    const state = board(1);
    const adjacent = { ...state, combatants: { ...state.combatants, mine0: { ...state.combatants["mine0"]!, pos: squareCell(1, 0) } } };
    const pass = resolveMineDisarm({ state: adjacent, actorId: "s", mineId: "mine0", dice: scriptedDiceSource([15]) })!.steps;
    const fail = resolveMineDisarm({ state: adjacent, actorId: "s", mineId: "mine0", dice: scriptedDiceSource([2, 10, 10]) })!.steps;
    expect(narrate(pass, "disarm_mine").story).toBe("Scout disarms the Mine — PASS.");
    expect(narrate(pass, "disarm_mine").receipt.at(-1)).toEqual({ label: "MINE", text: MINE_DISARMED_NOTE });
    const failed = narrate(fail, "disarm_mine");
    expect(failed.story).toBe("Scout disarms the Mine — FAIL.");
    expect(failed.receipt.at(-1)).toEqual({ label: "MINE", text: MINE_DETONATES_NOTE });
    expect(failed.receipt.some((r) => r.text === "Scout takes 3 damage.")).toBe(true);
  });
});
