/**
 * The command menu's **live, server-synced states** (`projects/token-command-menu.md` 3.3): what
 * `commandMenuTree` builds from the encounter state alone, with no local menu state, so a menu
 * reopened, reloaded or mounted on a second client lands on the same card.
 *
 * - An open Skirmish, Barrage or Full Tech lock names its live card ({@link liveScreenOf}); the
 *   Full Tech lock turns the Full Tech card into direct picks with the lock's progress.
 * - A held grapple puts its follow-up (Release, Break, and a same-Size pair's Contest) at the top
 *   of the root, and each row reaches the sheet's own intent handler.
 *
 * Little Red Bus through the real compendium, `spawnMech` and reducers (`commandMenuFixtures.ts`).
 */
import { describe, expect, test } from "bun:test";
import { GRAPPLE_ROW_LABEL, grappleRowDetail, liveScreenOf } from "./commandMenu";
import { commandMenuRowEffect, type CommandMenuModel } from "./commandMenuActions";
import type { ActionDraft } from "./combatInspector";
import { LITTLE_RED_BUS, PLAYER, activated, afterBoost, apply, compendium, fireTreeFor, grappledWith, overlay, rowOf, screen, shot, techShot, treeFor } from "./commandMenuFixtures";
import { unitActionData } from "./combatWindows/useUnitActionModel";

function recorder(state = activated(LITTLE_RED_BUS)) {
  const calls: string[] = [];
  const data = unitActionData({ combatant: state.combatants["m"]!, state, actorId: PLAYER, isGm: false, canControl: true, compendium, overlay, loadingOverlay: false });
  const log = (name: string) => (): never => {
    calls.push(name);
    return undefined as never;
  };
  const model: CommandMenuModel = {
    views: data.views,
    grantedViews: data.grantedViews,
    backswingWeaponId: data.backswingWeaponId,
    boost: log("boost"),
    hide: log("hide"),
    disengage: log("disengage"),
    overcharge: log("overcharge"),
    shutDown: log("shutDown"),
    bootUp: log("bootUp"),
    engageCompCon: log("engageCompCon"),
    takeBackCompCon: log("takeBackCompCon"),
    detectMine: log("detectMine"),
    stabilizeNpc: log("stabilizeNpc"),
    fireGranted: () => calls.push("fireGranted"),
    releaseGrapple: log("releaseGrapple"),
    breakGrapple: log("breakGrapple"),
    contestGrapple: log("contestGrapple"),
    reload: log("reload"),
    jockeyMenu: log("jockeyMenu"),
    shakeOff: log("shakeOff"),
    dropHeld: log("dropHeld"),
  };
  const aims: (ActionDraft | null)[] = [];
  return { model, calls, aims, setAim: (a: ActionDraft | null) => aims.push(a) };
}

describe("the live card an open lock names (3.3)", () => {
  const state = activated(LITTLE_RED_BUS);
  const shotgun = rowOf(treeFor(state), "skirmish", "mount:0").weapons![0]!.key;

  test("no lock and no local commit: no live card", () => {
    expect(liveScreenOf(fireTreeFor(state))).toBeNull();
  });

  test("a Skirmish lock and a Barrage lock each name the fire card, read off the lock alone", () => {
    const skirmish = fireTreeFor(shot(state, { action: "skirmish", weapon: shotgun, mounts: ["mount:0"] }));
    expect(liveScreenOf(skirmish)).toBe("fire");
    expect(skirmish.screens.fire?.fire).toMatchObject({ action: "skirmish", live: true, fired: [shotgun], backLocked: true });
    const barrage = fireTreeFor(shot(state, { action: "barrage", weapon: shotgun, mounts: ["mount:0", "mount:1"] }));
    expect(liveScreenOf(barrage)).toBe("fire");
    expect(barrage.screens.fire?.fire).toMatchObject({ action: "barrage", live: true, fired: [shotgun], backLocked: true });
  });

  test("a Full Tech lock turns the Full Tech card live: direct picks, the lock's progress, no pick-two", () => {
    const tree = fireTreeFor(techShot(state, "scan"));
    expect(liveScreenOf(tree)).toBe("full_tech");
    const card = screen(tree, "full_tech");
    expect(card.pick).toBeUndefined();
    expect(card.fullTech).toEqual({ fired: ["scan"], count: 2 });
    expect(card.parent).toBe("hack");
    expect(card.rows.map((r) => r.id).sort()).toEqual(["bolster", "invade", "lock_on", "scan"]);
    expect(card.rows.every((r) => r.kind === "option" && r.available && r.diamonds === 0 && r.continuation === true)).toBe(true);
    // Without the lock the card is the ordinary pick-two.
    expect(screen(fireTreeFor(state), "full_tech").pick?.count).toBe(2);
  });

  test("a live Full Tech pick arms that option's shot at once, with nothing queued behind it", () => {
    const tree = fireTreeFor(techShot(state, "scan"));
    const ctx = recorder(techShot(state, "scan"));
    const effect = commandMenuRowEffect({ row: rowOf(tree, "full_tech", "bolster"), screen: "full_tech", model: ctx.model, unitId: "m", setAim: ctx.setAim });
    expect(effect.kind).toBe("target");
    if (effect.kind !== "none") effect.run();
    expect(ctx.aims).toEqual([{ attackerId: "m", mode: "full_tech", optionId: "bolster", accuracy: 0, queue: [] }]);
  });

  test("an ordinary Full Tech option (no lock) stays a pick toggle, never an arm", () => {
    const tree = treeFor(state);
    const ctx = recorder();
    expect(commandMenuRowEffect({ row: rowOf(tree, "full_tech", "scan"), screen: "full_tech", model: ctx.model, unitId: "m", setAim: ctx.setAim }).kind).toBe("none");
  });
});

describe("the grapple follow-up is the root's top row while a grapple is held (3.3)", () => {
  const top = (state: Parameters<typeof treeFor>[0]) => screen(treeFor(state), "root").rows[0]!;

  test("no grapple: the root is the five groups", () => {
    expect(screen(treeFor(activated(LITTLE_RED_BUS)), "root").rows.map((r) => r.kind)).toEqual(["group", "group", "group", "group", "group"]);
  });

  test("the grapple's attacker gets Release, free, naming the partner; it reaches releaseGrapple", () => {
    // A smaller partner: no same-Size contest.
    const state = grappledWith(activated(LITTLE_RED_BUS), { attacker: true, size: 0.5 });
    const row = top(state);
    expect([row.id, row.label, row.diamonds, row.available, row.free, row.detail]).toEqual(["grapple_release", GRAPPLE_ROW_LABEL.grapple_release, 0, true, true, grappleRowDetail("Pegasus")]);
    expect(screen(treeFor(state), "root").rows[1]!.kind).toBe("group");
    const ctx = recorder(state);
    expect(commandMenuRowEffect({ row, screen: "root", model: ctx.model, unitId: "m", setAim: ctx.setAim }).kind).toBe("fire");
    const effect = commandMenuRowEffect({ row, screen: "root", model: ctx.model, unitId: "m", setAim: ctx.setAim });
    if (effect.kind !== "none") effect.run();
    expect(ctx.calls).toEqual(["releaseGrapple"]);
  });

  test("the defender gets Break, one Quick action; greyed with the budget reason once the actions are gone", () => {
    const state = grappledWith(activated(LITTLE_RED_BUS), { attacker: false, size: 2 });
    const row = top(state);
    expect([row.id, row.diamonds, row.available]).toEqual(["grapple_break", 1, true]);
    const ctx = recorder(state);
    const effect = commandMenuRowEffect({ row, screen: "root", model: ctx.model, unitId: "m", setAim: ctx.setAim });
    if (effect.kind !== "none") effect.run();
    expect(ctx.calls).toEqual(["breakGrapple"]);
    const spent = apply(state, { type: "spend_action", actorId: PLAYER, points: 2 });
    expect(top(spent)).toMatchObject({ id: "grapple_break", available: false, reason: "No actions left this turn" });
  });

  test("a same-Size pair also gets the start-of-turn Contest, which goes once the unit has acted", () => {
    const state = grappledWith(activated(LITTLE_RED_BUS), { attacker: false });
    expect(screen(treeFor(state), "root").rows.slice(0, 2).map((r) => [r.id, r.diamonds, r.available])).toEqual([
      ["grapple_break", 1, true],
      ["grapple_contest", 0, true],
    ]);
    const ctx = recorder(state);
    const effect = commandMenuRowEffect({ row: rowOf(treeFor(state), "root", "grapple_contest"), screen: "root", model: ctx.model, unitId: "m", setAim: ctx.setAim });
    if (effect.kind !== "none") effect.run();
    expect(ctx.calls).toEqual(["contestGrapple"]);
    const acted = grappledWith(afterBoost(activated(LITTLE_RED_BUS)), { attacker: false });
    expect(screen(treeFor(acted), "root").rows.map((r) => r.id)).not.toContain("grapple_contest");
  });

  test("off-turn the row stays on top, explorable and greyed with the menu's reason", () => {
    const done = apply(grappledWith(activated(LITTLE_RED_BUS), { attacker: true, size: 0.5 }), { type: "end_turn", actorId: PLAYER, combatantId: "m" });
    const row = screen(treeFor(done, { actorId: PLAYER, canControl: true }, { kind: "explore", headline: "WAITING", reason: "Enemy side's pick" }), "root").rows[0]!;
    expect(row).toMatchObject({ id: "grapple_release", available: false, blockedBy: "unit", reason: "Enemy side's pick" });
  });
});
