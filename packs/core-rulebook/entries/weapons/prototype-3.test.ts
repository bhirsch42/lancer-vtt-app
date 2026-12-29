/**
 * Entry test — `mw_prototype_3` (Prototype Weapon III, Engineer rank 3, "Final Draft"): Limited
 * [2d6], 1d6+4, and the same Full Repair Revision picks as Prototype Weapon II.
 *
 * The shipped entry has no clauses: the Revision picks and the Limited roll are the mech's roster
 * record, frozen by a real `spawnMech` (`applyPrototypeConfig`). `prototype-2.test.ts` fires each
 * Revision through the referee; this pins that rank 3's weapon takes them too, with its own frozen
 * profile (1d6+4, the `"2d6"` Limited read as its minimum without a record).
 */
import { describe, expect, test } from "bun:test";
import type { Combatant, PrototypeConfig } from "@lancer-vtt/domain";
import { loadEntry } from "../_helpers/test-helpers";
import { spawnEverest } from "../_helpers/spawn-mech";

const ENTITY_ID = "mw_prototype_3";
const proto = (prototype?: PrototypeConfig) => {
  const c: Combatant = spawnEverest({ id: "A", talents: { t_engineer: 3 }, ...(prototype ? { prototype } : {}) });
  return c.base.weapons!.find((w) => w.id === ENTITY_ID)!;
};

describe("mw_prototype_3 — Final Draft takes the Full Repair settings", () => {
  test("the shipped entry carries no clauses", () => {
    expect(loadEntry(ENTITY_ID)).toEqual({ id: ENTITY_ID, effects: [] });
  });

  test("without a record: 1d6+4, Limited 2, no Revisions", () => {
    const w = proto();
    expect([w.damage.count, w.damage.sides, w.damage.bonus, w.limited, w.accuracy, w.smart, w.profiles]).toEqual([1, 6, 4, 2, undefined, undefined, undefined]);
  });

  test("with a record: the Limited roll, Optics' +1 Accuracy and Shielding's four profiles at +2 heat", () => {
    const w = proto({ revisions: ["optics", "shielding"], limitedUses: 9 });
    expect([w.limited, w.accuracy, w.smart]).toEqual([9, 1, undefined]);
    expect(w.profiles!.map((p) => [p.id, p.selfHeat, p.limited])).toEqual([
      ["mw_prototype_3:shielding_cone3", 2, 9],
      ["mw_prototype_3:shielding_line5", 2, 9],
      ["mw_prototype_3:shielding_blast1", 2, 9],
      ["mw_prototype_3:shielding_burst1", 2, 9],
    ]);
  });
});
