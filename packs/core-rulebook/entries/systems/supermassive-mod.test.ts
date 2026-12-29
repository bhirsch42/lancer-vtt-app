/**
 * Entry test — `wm_supermassive_mod` (Long Rim, Caliban LL1): "Choose one CQB, CANNON, or MELEE
 * weapon: it gains OVERKILL and KNOCKBACK +1."
 *
 * A mod rides its weapon's slot (`modId`); the combat freeze folds its `added_tags` into the frozen
 * profile (`loadoutFreeze.ts`'s `withMod`). A real Everest's modded Shotgun freezes with Overkill and
 * Knockback 1, the same Shotgun unmodded with neither, and a hit with the modded one knocks the
 * target back 1. The Full Repair tuning (Knockback +2 with Ordnance or Inaccurate) is not modelled.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant } from "../_helpers/test-helpers";
import { spawnEverest } from "../_helpers/spawn-mech";

describe("wm_supermassive_mod — Overkill and Knockback +1 on its weapon", () => {
  const modded = spawnEverest({ id: "C", main: { weaponId: "mw_shotgun", modId: "wm_supermassive_mod" } });
  const plain = spawnEverest({ id: "C", main: { weaponId: "mw_shotgun" } });
  const shotgun = (c: typeof modded) => c.base.weapons!.find((w) => w.id === "mw_shotgun")!;

  test("the modded Shotgun freezes Overkill and Knockback 1; the plain one neither", () => {
    expect(shotgun(modded).overkill).toBe(true);
    expect(shotgun(modded).tags).toContainEqual({ id: "tg_knockback", val: 1 });
    expect(shotgun(plain).overkill).toBe(false);
    expect(shotgun(plain).tags?.some((t) => t.id === "tg_knockback") ?? false).toBe(false);
  });

  test("a hit with the modded Shotgun knocks the target back 1", () => {
    const state = arena({ ...modded, pos: squareCell(0, 0) }, combatant("T", { allegiance: "npc", pos: squareCell(2, 0), evasion: 5 }));
    const r = resolve({ state, intent: { type: "request_attack", attacker: "C", target: { kind: "unit", id: "T" }, weapon: shotgun(modded).instanceId, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([15, 3, 1])), actorId: "C", effects: { overlay: SEED_OVERLAY } });
    if (r.kind !== "resolved") throw new Error(r.kind);
    expect(unwrap(applyEncounter(state, r.command)).state.combatants.T!.pos).toEqual(squareCell(3, 0));
  });
});
