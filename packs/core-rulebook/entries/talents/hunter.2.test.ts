/**
 * Entry test — `t_hunter:2` ([rules text omitted] they
 * don't have this property already - if they already have Thrown, it increases to Thrown 5."
 *
 * Read off the talent's own weapon-scoped `bonuses` row at spawn (`resolveTalentWeaponBonuses`):
 * a real Everest with rank 2 freezes its Tactical Knife (Auxiliary Melee, Thrown 3) at Thrown 5 and
 * can throw it 5 spaces; with rank 1 only it stays Thrown 3 and 5 is out of reach. A Main melee
 * weapon is untouched.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type Combatant } from "@lancer-vtt/domain";
import { checkAttackRange } from "@lancer-vtt/rules";
import { arena, combatant } from "../_helpers/test-helpers";
import { spawnEverest } from "../_helpers/spawn-mech";

const thrown = (c: Combatant, id: string) => c.base.weapons!.find((w) => w.id === id)!.tags?.find((t) => t.id === "tg_thrown")?.val;

describe("t_hunter:2 — Auxiliary melee weapons gain Thrown 5", () => {
  const rank2 = spawnEverest({ id: "H", talents: { t_hunter: 2 }, main: { weaponId: "mw_tactical_melee_weapon" }, aux: "mw_tactical_knife" });
  const rank1 = spawnEverest({ id: "H", talents: { t_hunter: 1 }, main: { weaponId: "mw_tactical_melee_weapon" }, aux: "mw_tactical_knife" });

  test("rank 2 freezes the Tactical Knife at Thrown 5; rank 1 leaves it at 3; the Main melee weapon gains nothing", () => {
    expect(thrown(rank2, "mw_tactical_knife")).toBe(5);
    expect(thrown(rank1, "mw_tactical_knife")).toBe(3);
    expect(thrown(rank2, "mw_tactical_melee_weapon")).toBeUndefined();
  });

  test("the range gate lets the rank 2 knife reach 5 spaces, and refuses the rank 1 knife there", () => {
    const at = (h: Combatant) => arena({ ...h, pos: squareCell(0, 0) }, combatant("T", { allegiance: "npc", pos: squareCell(5, 0) }));
    const knife = (h: Combatant) => h.base.weapons!.find((w) => w.id === "mw_tactical_knife")!.instanceId!;
    expect(checkAttackRange({ state: at(rank2), attacker: "H", target: "T", weapon: knife(rank2) }).ok).toBe(true);
    expect(checkAttackRange({ state: at(rank1), attacker: "H", target: "T", weapon: knife(rank1) }).ok).toBe(false);
  });
});
