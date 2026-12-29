/**
 * `multiTarget.ts` — the board pick for a weapon that attacks several targets at a time
 * (`attacksTargets`). The flow proof is `frontend/e2e/multi-target-pick.e2e.ts`; this pins the pure
 * parts: which aims pick at all, the toggle, and the one intent the picks fire as.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { SEED_OVERLAY, type LoadedOverlay } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { ActionDraft } from "../../../lib/encounter/combatInspector";
import { multiTargetCap, multiTargetIntent, togglePick } from "./multiTarget";

const VOLLEY: WeaponProfile = { id: "volley", name: "Volley", damage: { count: 0, sides: 0, bonus: 3, type: "explosive" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 15 }] };
const RIFLE: WeaponProfile = { ...VOLLEY, id: "rifle", name: "Rifle" };
const overlay: LoadedOverlay = { ...SEED_OVERLAY, volley: { id: "volley", effects: [{ kind: "modifier", mod: { attacksTargets: 3 } }] } };

const attacker: Combatant = {
  id: "atk", kind: "mech", name: "atk", pos: squareCell(0, 0),
  base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, weapons: [VOLLEY, RIFLE] },
  current: { hp: 10, heat: 0 },
  statuses: [],
};
const state = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: attacker })).state;
const aim = (weaponId: string, extra: Partial<Extract<ActionDraft, { mode: "skirmish" }>> = {}): Extract<ActionDraft, { mode: "skirmish" }> => ({ attackerId: "atk", mode: "skirmish", weaponId, profileId: "", accuracy: 0, ...extra });

describe("multiTargetCap", () => {
  test("a weapon whose entry carries attacksTargets picks up to that many; a plain weapon doesn't pick", () => {
    expect(multiTargetCap({ state, aim: aim("volley"), overlay })).toBe(3);
    expect(multiTargetCap({ state, aim: aim("rifle"), overlay })).toBeUndefined();
    expect(multiTargetCap({ state, aim: aim("volley"), overlay: SEED_OVERLAY })).toBeUndefined();
  });

  test("a Barrage shot picks like a Skirmish", () => {
    const barrage: ActionDraft = { attackerId: "atk", mode: "barrage", weaponId: "volley", profileId: "", accuracy: 0 };
    expect(multiTargetCap({ state, aim: barrage, overlay })).toBe(3);
    expect(multiTargetCap({ state, aim: { ...barrage, weaponId: "" }, overlay })).toBeUndefined();
  });

  test("an Overwatch or a fixed-target take never picks", () => {
    expect(multiTargetCap({ state, aim: aim("volley", { reaction: true }), overlay })).toBeUndefined();
    expect(multiTargetCap({ state, aim: aim("volley", { fixedTargetId: "x" }), overlay })).toBeUndefined();
  });
});

test("togglePick adds in click order and removes a re-clicked unit", () => {
  expect(togglePick(togglePick([], "b"), "a")).toEqual(["b", "a"]);
  expect(togglePick(["b", "a"], "b")).toEqual(["a"]);
});

test("multiTargetIntent: the first pick is the target, the rest alsoTargets; one pick carries none", () => {
  const three = multiTargetIntent(state, aim("volley"), ["b", "a", "c"]);
  expect(three.target).toEqual({ kind: "unit", id: "b" });
  expect(three.alsoTargets).toEqual(["a", "c"]);
  expect(multiTargetIntent(state, aim("volley"), ["b"])).not.toHaveProperty("alsoTargets");
});
