/**
 * `targetsInReach` (`attackRange.ts`, `projects/command-menu-sections.md` 1.3): the hostile units a
 * weapon can target from where its unit stands, which the command menu's mount rows count ("2 in
 * reach"). Pinned against the board's own targeting wash: the real `useTargetingWashes` hook, run
 * through `react-dom/server` with a Skirmish armed on the same weapon, must name exactly the same
 * units in `legalTargetIds`, so the count and the wash cannot disagree.
 */
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EncounterState } from "@lancer-vtt/domain";
import { weaponInstanceKey } from "@lancer-vtt/domain";
import { useTargetingWashes } from "../../routes/home/combatApp/useTargetingWashes";
import { targetsInReach } from "./attackRange";
import type { ActionDraft } from "./combatInspector";
import { LITTLE_RED_BUS, PLAYER, STARFIGHTER, activated, rowOf, treeFor, withUnits } from "./commandMenuFixtures";

/** The board's legal targets for a Skirmish armed on `weaponKey`, read off the real hook. */
function washTargets(state: EncounterState, weaponKey: string): string[] {
  const aim: ActionDraft = { attackerId: "m", mode: "skirmish", weaponId: weaponKey, profileId: "", accuracy: 0 };
  let out: string[] | null = null;
  function Probe() {
    out = useTargetingWashes({ state, aim, selectedId: "m", viewMode: "play", directionPromptActive: false, prompt: null, actorId: PLAYER, isGm: false }).legalTargetIds;
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  if (out === null) throw new Error("the wash named no targets for an armed Skirmish");
  return out;
}

const weaponKeys = (state: EncounterState) => (state.combatants["m"]!.base.weapons ?? []).map((w) => [w.name, weaponInstanceKey(w)] as const);

/** Hostiles near and far, one Hidden hostile adjacent, one ally adjacent: the mech stands at (0,0). */
const board = (state: EncounterState) => withUnits(state, { hostiles: [[2, 0], [4, 0], [9, 0], [14, 0], [40, 0]], hidden: [[1, 1]], allies: [[0, 1]] });

describe("targetsInReach", () => {
  test("counts hostiles by each weapon's own reach: never an ally, never a Hidden unit, never one out of range", () => {
    const state = board(activated(LITTLE_RED_BUS));
    const counts = Object.fromEntries(weaponKeys(state).map(([name, key]) => [name, targetsInReach(state, "m", key).sort()]));
    expect(counts).toEqual({
      // Range 5 (its Threat 3 is not its firing reach): the hostiles within 5.
      Shotgun: ["h0", "h1"],
      // Threat 1: only the adjacent units, and those are the ally and the Hidden hostile.
      "Charged Blade": [],
      // Range 20: everything but the hostile 40 spaces out.
      "Anti-Materiel Rifle": ["h0", "h1", "h2", "h3"],
    });
  });

  for (const build of [LITTLE_RED_BUS, STARFIGHTER]) {
    test(`${build.name}: every weapon's count names exactly the targeting wash's legal targets`, () => {
      const state = board(activated(build));
      for (const [, key] of weaponKeys(state)) {
        expect(targetsInReach(state, "m", key).sort()).toEqual(washTargets(state, key).sort());
      }
    });
  }

  test("an unplaced attacker or an unknown weapon reaches nothing", () => {
    const state = board(activated(LITTLE_RED_BUS));
    const m = state.combatants["m"]!;
    const key = weaponKeys(state)[0]![1];
    expect(targetsInReach({ ...state, combatants: { ...state.combatants, m: { ...m, pos: null } } }, "m", key)).toEqual([]);
    expect(targetsInReach(state, "m", "no-such-weapon")).toEqual([]);
  });
});

describe("mount rows carry inReach (1.3)", () => {
  test("Skirmish and Barrage mount rows count the most any of their weapons reaches", () => {
    const state = board(activated(LITTLE_RED_BUS));
    const tree = treeFor(state);
    for (const s of ["skirmish", "barrage"] as const) {
      expect([0, 1, 2].map((i) => rowOf(tree, s, `mount:${i}`).inReach)).toEqual([2, 0, 4]);
    }
  });

  test("no hostile on the board: every mount reads 0", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    expect([0, 1, 2].map((i) => rowOf(tree, "skirmish", `mount:${i}`).inReach)).toEqual([0, 0, 0]);
  });
});
