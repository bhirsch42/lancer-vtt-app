/**
 * The fire sequence's auto-selection and range preview ("Barrage fires from targeting mode",
 * 2026-09-24), over Little Red Bus's real fire card (`commandMenuFixtures.ts`).
 */
import { describe, expect, test } from "bun:test";
import type { ActionDraft } from "./combatInspector";
import type { CommandMenuTree } from "./commandMenu";
import { LITTLE_RED_BUS, activated, fireTreeFor, screen, shot } from "./commandMenuFixtures";
import { nextFireWeapon, washAimFor } from "./fireSequence";

const state = activated(LITTLE_RED_BUS);
const weaponOn = (tree: CommandMenuTree, mount: string) => screen(tree, "skirmish").rows.find((r) => r.id === mount)!.weapons![0]!.key;
const k0 = weaponOn(fireTreeFor(state), "mount:0");
const k1 = weaponOn(fireTreeFor(state), "mount:1");
const mounts = ["mount:0", "mount:1"];
const fireOf = (tree: CommandMenuTree) => tree.screens.fire!.fire!;

describe("nextFireWeapon", () => {
  test("on entry: the first fireable weapon", () => {
    expect(nextFireWeapon(fireOf(fireTreeFor(state, { action: "barrage", mounts })), { firedLen: 0 })).toBe(k0);
  });

  test("right after a shot, before the lock echoes it: the next weapon, never the one just fired", () => {
    const pre = fireOf(fireTreeFor(state, { action: "barrage", mounts }));
    expect(nextFireWeapon(pre, { exclude: k0, firedLen: 0 })).toBe(k1);
    // The second mount fired first (R7: any order): the first is next.
    expect(nextFireWeapon(pre, { exclude: k1, firedLen: 0 })).toBe(k0);
  });

  test("the only fireable weapon just fired: wait for the echo; once echoed, the lock's own list decides", () => {
    const one = fireOf(fireTreeFor(shot(state, { action: "barrage", weapon: k0, mounts })));
    expect(one.fireable).toEqual([k1]);
    expect(nextFireWeapon(one, { exclude: k1, firedLen: 1 })).toBeNull();
    expect(nextFireWeapon(one, { exclude: k0, firedLen: 0 })).toBe(k1);
  });
});

describe("washAimFor: the range the board paints", () => {
  const armed: ActionDraft = { attackerId: "m", mode: "barrage", weaponId: k0, profileId: "", accuracy: 0, mounts };
  const hovered: ActionDraft = { ...armed, weaponId: k1 };
  test("a hovered weapon of the armed shot shows its own range; the hover ending restores the armed one", () => {
    expect(washAimFor(armed, hovered)).toBe(hovered);
    expect(washAimFor(armed, null)).toBe(armed);
  });
  test("any other preview never outranks an armed aim", () => {
    const skirmish: ActionDraft = { attackerId: "m", mode: "skirmish", weaponId: k1, profileId: "", accuracy: 0 };
    expect(washAimFor(armed, skirmish)).toBe(armed);
    expect(washAimFor(armed, { ...hovered, attackerId: "other" })).toBe(armed);
    expect(washAimFor(null, skirmish)).toBe(skirmish);
  });
  test("an armed Prepare paints nothing of its own, so its card's weapons and any other row preview over it (range-hover)", () => {
    const prepare: ActionDraft = { attackerId: "m", mode: "prepare", readiedActionId: "skirmish", weaponId: "", triggerText: "" };
    const skirmish: ActionDraft = { attackerId: "m", mode: "skirmish", weaponId: k1, profileId: "", accuracy: 0 };
    expect(washAimFor(prepare, skirmish)).toBe(skirmish);
    expect(washAimFor(prepare, null)).toBe(prepare);
    // A board-picking aim keeps the board: its click walls read the same aim.
    expect(washAimFor({ attackerId: "m", mode: "ram", push: false }, skirmish)).toMatchObject({ mode: "ram" });
  });
});
