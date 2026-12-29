/**
 * Search rules-core tests — the pure, deterministic
 * floor for the stealth-countering action's own gate: the line-of-sight precondition
 * ({@link checkSearchLoS}). No server, no dice, no budget/Sensors (those ride `checkBudget` /
 * `checkTechRange`, already covered by `economy.test.ts`) — this asserts the LoS verdict
 * directly, mirroring `hide.test.ts`'s `checkHideCover` floor. The full gate-order + contest +
 * reveal behavior (budget → Sensors → LoS, win/tie/loss, the non-Hidden no-op) is exercised at
 * the room level in `backend/src/encounterRoom.test.ts` (`resolveSearch` is a private room
 * method, the same split Hide's own `resolveHide` room tests take).
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  squareCell,
  emptyEncounter,
  applyEncounter,
  type Cell,
  type Combatant,
  type EncounterState,
  customTerrainCell,
} from "@lancer-vtt/domain";
import { checkSearchLoS } from "./search";

type UnitArgs = { id: string; pos: Cell | null };
function unit(args: UnitArgs): Combatant {
  const { id, pos } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(cs: Combatant[], terrain: Array<{ cell: Cell; blocksSight?: boolean; cover?: "soft" | "hard" }> = []): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  for (const t of terrain) {
    s = unwrap(applyEncounter(s, {
      type: "set_terrain",
      actorId: "gm",
      cell: t.cell,
      terrain: customTerrainCell({ ...(t.cover !== undefined ? { cover: t.cover } : {}), ...(t.blocksSight ? { blocksSight: true } : {}) }),
    })).state;
  }
  return s;
}

describe("checkSearchLoS (P2 — the line-of-sight precondition, LoS only, NOT cover)", () => {
  test("ALLOWS a clear, unobstructed sightline", () => {
    const s = arena([unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "T", pos: squareCell(3, 0) })]);
    expect(checkSearchLoS(s, "H", "T").ok).toBe(true);
  });

  test("ALLOWS a sightline with COVER on it — cover doesn't block LoS, only a fully blocked line does", () => {
    // Search's RAW gate is "line of sight," unlike Hide's cover auto-check — a target with soft
    // cover on the line is still a legal Search target.
    const s = arena(
      [unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "T", pos: squareCell(3, 0) })],
      [{ cell: squareCell(1, 0), cover: "soft" }],
    );
    expect(checkSearchLoS(s, "H", "T").ok).toBe(true);
  });

  test("REJECTS a sightline actually blocked by terrain", () => {
    const s = arena(
      [unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "T", pos: squareCell(3, 0) })],
      [{ cell: squareCell(1, 0), blocksSight: true }],
    );
    const v = checkSearchLoS(s, "H", "T");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("line of sight");
  });

  test("REJECTS an unplaced searcher or target (can't measure)", () => {
    const noSearcher = arena([unit({ id: "H", pos: null }), unit({ id: "T", pos: squareCell(3, 0) })]);
    expect(checkSearchLoS(noSearcher, "H", "T").ok).toBe(false);
    const noTarget = arena([unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "T", pos: null })]);
    expect(checkSearchLoS(noTarget, "H", "T").ok).toBe(false);
  });

  test("REJECTS an unknown searcher/target id", () => {
    const s = arena([unit({ id: "H", pos: squareCell(0, 0) }), unit({ id: "T", pos: squareCell(3, 0) })]);
    expect(checkSearchLoS(s, "ghost", "T").ok).toBe(false);
    expect(checkSearchLoS(s, "H", "ghost").ok).toBe(false);
  });
});
