/**
 * `commandMenuActions.ts` (`projects/token-command-menu.md` 2.3): every row of a real tree maps
 * onto the Phase 1 model handler the sheet's grid row calls, and nothing else.
 *
 * The rows come from the real `commandMenuTree` over Little Red Bus (`commandMenuFixtures.ts`), so
 * a row id the tree emits but the map does not know shows up here as a `none` it should not be.
 * The model is a recording stand-in: each handler logs its own name, so an assertion names the
 * handler a row reached rather than a side effect several layers down.
 */
import { describe, expect, test } from "bun:test";
import { COMPCON_ENGAGED_STATUS, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { UNARMED_STRIKE_ROW, type CommandMenuRow, type CommandMenuScreenId, type CommandMenuTree } from "./commandMenu";
import type { ActionDraft } from "./combatInspector";
import { MENU_REASON_DONE, MENU_REASON_ENEMY_PICK, otherActingReason, advanceFullTechQueue, commandMenuAimFor, commandMenuChooserFor, commandMenuConfirmEffect, commandMenuPreviewAim, commandMenuPreviewMove, commandMenuRowEffect, commandMenuStateFor, commandMenuUnitFor, fireCommitSpent, selectOnTurnStart, aimAttackerCanAct, staleAim, type CommandMenuModel } from "./commandMenuActions";
import { LITTLE_RED_BUS, PLAYER, type Build, STARFIGHTER, activated, apply, compendium, overlay, placed, rowByLabel, rowOf, treeFor, weaponless, withBackswing } from "./commandMenuFixtures";
import { unitActionData } from "./combatWindows/useUnitActionModel";
import { attackReachCellList, weaponRangeForAim } from "./attackRange";
import { meleeReachForAim } from "./combatInspector";

function recordingModel(tree: CommandMenuTree, state = activated(LITTLE_RED_BUS)) {
  const calls: string[] = [];
  const data = unitActionData({ combatant: state.combatants["m"]!, state, actorId: PLAYER, isGm: false, canControl: true, compendium, overlay, loadingOverlay: false });
  // Each handler's return value is unread by the menu, so the stand-in returns nothing (`never`
  // lets one recorder stand in for every handler signature).
  const log = (name: string) => (...args: unknown[]): never => {
    calls.push(args.length > 0 && args[0] !== undefined ? `${name}(${JSON.stringify(args[0])})` : name);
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
    fireGranted: (v) => {
      calls.push(`fireGranted(${v.id})`);
    },
    releaseGrapple: log("releaseGrapple"),
    breakGrapple: log("breakGrapple"),
    contestGrapple: log("contestGrapple"),
    reload: log("reload"),
    jockeyMenu: log("jockeyMenu"),
    shakeOff: log("shakeOff"),
    dropHeld: log("dropHeld"),
  };
  const aims: (ActionDraft | null)[] = [];
  return { tree, model, calls, aims, setAim: (a: ActionDraft | null) => aims.push(a) };
}

function choose(ctx: ReturnType<typeof recordingModel>, screen: CommandMenuScreenId, row: CommandMenuRow) {
  const effect = commandMenuRowEffect({ row, screen, model: ctx.model, unitId: "m", setAim: ctx.setAim });
  if (effect.kind !== "none") effect.run();
  return effect.kind;
}

/** `state` with Little Red Bus's COMP/CON Engaged on turn `appliedTurn`. */
function compConEngaged(state: EncounterState, appliedTurn: number): EncounterState {
  const m = state.combatants["m"]!;
  return { ...state, combatants: { ...state.combatants, m: { ...m, statuses: [...m.statuses, { name: COMPCON_ENGAGED_STATUS, expiry: { kind: "until_removed" }, appliedTurn }] } } };
}

describe("Take Back Control (Core p.106): shown only while COMP/CON is Engaged", () => {
  test("absent while the pilot is in control", () => {
    expect(() => rowOf(treeFor(activated(LITTLE_RED_BUS)), "equipment", "take_back_compcon")).toThrow();
  });

  test("on a later turn it fires takeBackCompCon", () => {
    const state = activated(LITTLE_RED_BUS);
    const engaged = compConEngaged(state, state.activation.turnOrdinal - 1);
    const tree = treeFor(engaged);
    const ctx = recordingModel(tree, engaged);
    expect(choose(ctx, "equipment", rowOf(tree, "equipment", "take_back_compcon"))).toBe("fire");
    expect(ctx.calls).toEqual(["takeBackCompCon"]);
  });

  test("on the turn it Engaged, the row is greyed until the next turn", () => {
    const state = activated(LITTLE_RED_BUS);
    const row = rowOf(treeFor(compConEngaged(state, state.activation.turnOrdinal)), "equipment", "take_back_compcon");
    expect(row).toMatchObject({ available: false, reason: "From your next turn" });
  });
});

describe("direct rows fire their model handler and keep the menu open", () => {
  test.each([
    ["maneuver", "boost", "boost({})"],
    ["maneuver", "hide", "hide"],
    ["maneuver", "disengage", "disengage"],
    ["system", "overcharge", "overcharge"],
    ["system", "shut_down", "shutDown"],
    ["equipment", "engage_compcon", "engageCompCon"],
    ["maneuver", "detect_mine", "detectMine"],
  ] as const)("%s → %s calls %s", (screen, id, handler) => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    expect(choose(ctx, screen, rowOf(tree, screen, id))).toBe("fire");
    expect(ctx.calls).toEqual([handler]);
    expect(ctx.aims).toEqual([]);
  });

  test("Boot Up maps to bootUp (greyed here because the fixture is running; the mapping is under test)", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    const row = { ...rowOf(tree, "system", "boot_up"), available: true };
    expect(choose(ctx, "system", row)).toBe("fire");
    expect(ctx.calls).toEqual(["bootUp"]);
  });

  test("a self-targeted granted Protocol (Power Up) fires through fireGranted", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    const powerUp = rowByLabel(tree, "system", "Power Up");
    expect(choose(ctx, "system", powerUp)).toBe("fire");
    expect(ctx.calls).toEqual([`fireGranted(${powerUp.actionId})`]);
  });
});

describe("hosted choosers (3.2): the row arms the chooser's aim, whose card the menu then shows", () => {
  test.each([
    ["maneuver", "search", { mode: "search" }],
    ["maneuver", "prepare", { mode: "prepare", readiedActionId: "", weaponId: "", triggerText: "" }],
    ["system", "stabilize", { mode: "stabilize" }],
    ["system", "self_destruct", { mode: "self_destruct" }],
    ["maneuver", "disarm_mine", { mode: "disarm_mine" }],
  ] as const)("%s → %s arms its chooser", (screen, id, aim) => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    expect(choose(ctx, screen, rowOf(tree, screen, id))).toBe("chooser");
    expect(ctx.aims).toEqual([{ attackerId: "m", ...aim }]);
    expect(ctx.calls).toEqual([]);
    // The armed aim names the card; another unit's aim, or a targeted aim, names none.
    expect(commandMenuChooserFor(ctx.aims[0]!, "m")).toBe(id);
    expect(commandMenuChooserFor(ctx.aims[0]!, "other")).toBeNull();
  });

  test("a non-chooser aim, or none, names no card", () => {
    expect(commandMenuChooserFor({ attackerId: "m", mode: "ram", push: false }, "m")).toBeNull();
    expect(commandMenuChooserFor(null, "m")).toBeNull();
  });
});

describe("Dismount and Eject arm their cell-pick aim (3.2): targeting mode says what to click", () => {
  test.each([
    ["dismount", { mode: "dismount" }],
    ["eject", { mode: "eject" }],
  ] as const)("System → %s arms its landing-space pick", (id, aim) => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    const row = rowOf(tree, "system", id);
    expect(row.available).toBe(true);
    expect(choose(ctx, "system", row)).toBe("target");
    expect(ctx.aims).toEqual([{ attackerId: "m", ...aim }]);
    expect(ctx.calls).toEqual([]);
    // The hover previews the same aim, whose landing spaces the board washes.
    expect(commandMenuAimFor({ row, screen: "system", model: ctx.model, unitId: "m" })).toEqual(ctx.aims[0]!);
  });
});

describe("targeted rows arm the board-wide aim and enter targeting mode", () => {
  test.each([
    ["ram", { mode: "ram", push: false }],
    ["grapple", { mode: "grapple" }],
    ["improvised_attack", { mode: "improvised_attack" }],
  ] as const)("Attack → %s arms its target-pick aim", (id, aim) => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    expect(choose(ctx, "attack", rowOf(tree, "attack", id))).toBe("target");
    expect(ctx.aims).toEqual([{ attackerId: "m", ...aim }]);
    expect(ctx.calls).toEqual([]);
  });

  test("a weaponless mech's unarmed strike arms a Skirmish naming no weapon (the engine's fallback strike)", () => {
    const state = weaponless(activated(LITTLE_RED_BUS));
    const tree = treeFor(state);
    const ctx = recordingModel(tree, state);
    expect(choose(ctx, "skirmish", rowOf(tree, "skirmish", UNARMED_STRIKE_ROW))).toBe("target");
    expect(ctx.aims).toEqual([{ attackerId: "m", mode: "skirmish", weaponId: "", profileId: "", accuracy: 0 }]);
    expect(ctx.calls).toEqual([]);
  });

  test("a Skirmish mount arms the board-wide aim on its first fireable weapon", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    const heavy = rowOf(tree, "skirmish", "mount:2");
    expect(choose(ctx, "skirmish", heavy)).toBe("target");
    expect(ctx.aims).toEqual([{ attackerId: "m", mode: "skirmish", weaponId: heavy.weapons![0]!.key, profileId: "", accuracy: 0 }]);
    expect(ctx.calls).toEqual([]);
  });

  test("a Quick Tech option arms the aim with that option", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    expect(choose(ctx, "quick_tech", rowOf(tree, "quick_tech", "lock_on"))).toBe("target");
    expect(ctx.aims).toEqual([{ attackerId: "m", mode: "quick_tech", optionId: "lock_on", accuracy: 0 }]);
  });

  test("the hover preview is the same aim the click arms (commandMenuAimFor)", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    const heavy = rowOf(tree, "skirmish", "mount:2");
    choose(ctx, "skirmish", heavy);
    expect(commandMenuAimFor({ row: heavy, screen: "skirmish", model: ctx.model, unitId: "m" })).toEqual(ctx.aims[0]!);
    // Untargeted rows preview nothing.
    expect(commandMenuAimFor({ row: rowOf(tree, "maneuver", "boost"), screen: "maneuver", model: ctx.model, unitId: "m" })).toBeNull();
    expect(commandMenuAimFor({ row: rowOf(tree, "system", "stabilize"), screen: "system", model: ctx.model, unitId: "m" })).toBeNull();
  });
});

describe("pick-screen confirms", () => {
  test("the Barrage confirm arms nothing here and opens no sheet: the host commits its mounts to the fire card", () => {
    const ctx = recordingModel(treeFor(activated(LITTLE_RED_BUS)));
    expect(commandMenuConfirmEffect({ screen: "barrage", picks: ["mount:0", "mount:1"], unitId: "m", setAim: ctx.setAim }).kind).toBe("none");
    expect(ctx.calls).toEqual([]);
    expect(ctx.aims).toEqual([]);
  });

  test("Run both arms the first Full Tech pick with the second queued, and opens no sheet", () => {
    const ctx = recordingModel(treeFor(activated(LITTLE_RED_BUS)));
    const effect = commandMenuConfirmEffect({ screen: "full_tech", picks: ["scan", "invade"], unitId: "m", setAim: ctx.setAim });
    expect(effect.kind).toBe("target");
    if (effect.kind !== "none") effect.run();
    expect(ctx.calls).toEqual([]);
    expect(ctx.aims).toEqual([{ attackerId: "m", mode: "full_tech", optionId: "scan", accuracy: 0, queue: ["invade"] }]);
  });

  test("Run both with no picks does nothing", () => {
    const ctx = recordingModel(treeFor(activated(LITTLE_RED_BUS)));
    expect(commandMenuConfirmEffect({ screen: "full_tech", picks: [], unitId: "m", setAim: ctx.setAim }).kind).toBe("none");
  });
});

describe("advanceFullTechQueue", () => {
  const armed = (optionId: string, queue?: string[]): ActionDraft => ({ attackerId: "m", mode: "full_tech", optionId, accuracy: 2, ...(queue ? { queue } : {}) });

  test("once the first pick fires (fireAt re-arms it option-less), the second is armed", () => {
    expect(advanceFullTechQueue(armed("", ["invade"]))).toEqual({ attackerId: "m", mode: "full_tech", optionId: "invade", accuracy: 0, queue: [] });
  });

  test("once the last pick fires, the aim clears", () => {
    expect(advanceFullTechQueue(armed("", []))).toBeNull();
  });

  test("an armed pick, a sheet-armed Full Tech and other aims are left alone", () => {
    expect(advanceFullTechQueue(armed("scan", ["invade"]))).toBeUndefined();
    expect(advanceFullTechQueue(armed(""))).toBeUndefined();
    expect(advanceFullTechQueue({ attackerId: "m", mode: "quick_tech", optionId: "", accuracy: 0 })).toBeUndefined();
    expect(advanceFullTechQueue(null)).toBeUndefined();
  });
});

describe("rows the view navigates, and greyed rows, do nothing here", () => {
  test("groups, drilling actions and pick toggles return none", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    expect(choose(ctx, "root", rowOf(tree, "root", "attack"))).toBe("none");
    expect(choose(ctx, "attack", rowOf(tree, "attack", "skirmish"))).toBe("none");
    expect(choose(ctx, "barrage", rowOf(tree, "barrage", "mount:0"))).toBe("none");
    expect(ctx.calls).toEqual([]);
    expect(ctx.aims).toEqual([]);
  });

  test("a greyed row (Boot Up while running) reaches no handler", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    const bootUp = rowOf(tree, "system", "boot_up");
    expect(bootUp.available).toBe(false);
    expect(choose(ctx, "system", bootUp)).toBe("none");
    expect(ctx.calls).toEqual([]);
  });

  test("no row opens the sheet (3.2): every leaf row of every screen fires, targets, hosts a chooser or does nothing", () => {
    for (const state of [activated(LITTLE_RED_BUS), activated(STARFIGHTER)]) {
      const tree = treeFor(state);
      const ctx = recordingModel(tree, state);
      for (const screen of Object.values(tree.screens)) {
        for (const row of screen?.rows ?? []) {
          const kind = commandMenuRowEffect({ row: { ...row, available: true }, screen: screen!.id, model: ctx.model, unitId: "m", setAim: ctx.setAim }).kind;
          expect(["fire", "target", "chooser", "none"]).toContain(kind);
        }
      }
    }
  });

  test("every available leaf row of the tree maps to a handler", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const ctx = recordingModel(tree);
    for (const screen of Object.values(tree.screens)) {
      if (screen.pick) continue;
      for (const row of screen.rows) {
        if (!row.available || row.child || row.kind === "group") continue;
        expect({ screen: screen.id, row: row.id, kind: commandMenuRowEffect({ row, screen: screen.id, model: ctx.model, unitId: "m", setAim: ctx.setAim }).kind }).not.toMatchObject({ kind: "none" });
      }
    }
  });
});

describe("commandMenuStateFor (2c: any controlled unit, three states)", () => {
  const ready = placed(LITTLE_RED_BUS);
  const active = activated(LITTLE_RED_BUS);
  const mech = (s: typeof ready) => s.combatants["m"]!;
  const player = { canControl: true, viewer: { actorId: PLAYER, isGm: false } };
  const gm = { canControl: true, viewer: { actorId: "gm", isGm: true } };
  const stateOf = (s: typeof ready, v: typeof player, c = mech(s)) => commandMenuStateFor({ combatant: c, state: s, ...v });
  // Another unit mid-turn: the engine's own `acting` turn shape, on an actor that is not "m".
  const otherActing = (s: typeof ready): typeof ready => ({ ...s, activation: { ...s.activation, turn: { ...active.activation.turn, actor: "other" } as typeof s.activation.turn } });

  test("your turn: the active unit is enabled for any viewer who controls it, the GM included", () => {
    expect(stateOf(active, player)).toEqual({ kind: "enabled", headline: "YOUR TURN" });
    expect(stateOf(active, gm)).toEqual({ kind: "enabled", headline: "YOUR TURN" });
    expect(stateOf(active, { canControl: false, viewer: { actorId: "someone-else", isGm: false } })).toBeNull();
  });

  test("a finished fight (end_combat) opens no menu, mid-turn or ready", () => {
    const over = (s: typeof ready): typeof ready => ({ ...s, combatEndedAt: "2026-10-04T20:00:00.000Z" });
    expect(stateOf(over(active), player)).toBeNull();
    expect(stateOf(over(active), gm)).toBeNull();
    expect(stateOf(over(ready), gm)).toBeNull();
  });

  test("nobody's turn: a ready unit is enabled where its first action would start its turn", () => {
    expect(stateOf(ready, player)).toEqual({ kind: "enabled", headline: "READY" });
    // A GM-owned ready mech: the GM is its pre-activation controller.
    expect(stateOf(ready, gm, { ...mech(ready), controllerSlotId: null })).toEqual({ kind: "enabled", headline: "READY" });
    // A PC-owned ready mech: the GM's first menu action starts its turn too, like its player's would.
    expect(stateOf(ready, gm)).toEqual({ kind: "enabled", headline: "READY" });
  });

  test("nobody's turn: the other side's units are explorable, with the enemy-pick reason", () => {
    const npcPick = { ...ready, activation: { ...ready.activation, activeSide: "npc" as const } };
    expect(stateOf(npcPick, player)).toEqual({ kind: "explore", headline: "WAITING", reason: MENU_REASON_ENEMY_PICK });
  });

  test("control without EYES opens no menu on a hostile-side mech (decisions/0179); the visibility grant opens it", () => {
    // The GM hands the player a control-only grant on an npc-allegiance mech: it controls the unit
    // but receives it masked, so the menu must not list its loadout or offer shots it cannot fire.
    const hostile: Combatant = { ...mech(active), controllerSlotId: null, coControllerSlotIds: [PLAYER], base: { ...mech(active).base, allegiance: "npc" } };
    expect(stateOf(active, player, hostile)).toBeNull();
    expect(stateOf(active, player, { ...hostile, visibilityGrantSlotIds: [PLAYER] })).toEqual({ kind: "enabled", headline: "YOUR TURN" });
    expect(stateOf(active, gm, hostile)).toEqual({ kind: "enabled", headline: "YOUR TURN" });
  });

  test("someone else is acting: every other menu is explorable, and says whose turn it is", () => {
    const named = (s: typeof ready): typeof ready => ({ ...otherActing(s), combatants: { ...s.combatants, other: { ...mech(s), id: "other", name: "Brute" } } });
    expect(stateOf(named(ready), player)).toEqual({ kind: "explore", headline: "WAITING", reason: "Brute's turn" });
    expect(stateOf(named(ready), gm)).toEqual({ kind: "explore", headline: "WAITING", reason: otherActingReason("Brute") });
    // An actor the viewer does not receive is not named.
    expect(stateOf(otherActing(ready), player)).toEqual({ kind: "explore", headline: "WAITING", reason: "Another unit's turn" });
  });

  test("a unit that already took its turn opens explorable", () => {
    const done = apply(active, { type: "end_turn", actorId: PLAYER, combatantId: "m" });
    expect(stateOf(done, player)).toEqual({ kind: "explore", headline: "DONE", reason: MENU_REASON_DONE });
  });

  test("any actor, mech, NPC or pilot (pilot-command-menu 2.1), never an object, and only on the board", () => {
    expect(stateOf(active, player, { ...mech(active), kind: "npc" as const })).not.toBeNull();
    expect(stateOf(active, player, { ...mech(active), kind: "pilot" as const })).not.toBeNull();
    expect(stateOf(active, player, { ...mech(active), kind: "object" as const })).toBeNull();
    const { pos: _pos, ...unplaced } = mech(active);
    expect(stateOf(active, player, unplaced)).toBeNull();
  });

  test("every row with a reach previews it, whatever its availability or the menu's state (range-hover)", () => {
    const tree = treeFor(active);
    const mount = tree.screens.skirmish.rows.find((r) => r.available)!;
    const model = recordingModel(tree).model;
    const aim = commandMenuPreviewAim({ row: mount, screen: "skirmish", model, unitId: "m" });
    expect(aim).not.toBeNull();
    // Greyed by an explore menu's reason, by its own weapons, or used: the same reach.
    for (const reason of ["Brute's turn", "Unloaded"]) {
      expect(commandMenuPreviewAim({ row: { ...mount, available: false, reason }, screen: "skirmish", model, unitId: "m" })).toEqual(aim);
    }
    expect(commandMenuPreviewAim({ row: { ...mount, usedThisTurn: true }, screen: "skirmish", model, unitId: "m" })).toEqual(aim);
    // And choosing the greyed row still does nothing.
    expect(commandMenuRowEffect({ row: { ...mount, available: false, reason: "Unloaded" }, screen: "skirmish", model, unitId: "m", setAim: () => {} }).kind).toBe("none");
  });
});

describe("range-hover: the rows the menu used to leave dark", () => {
  const TWO_AUX: Build = { ...LITTLE_RED_BUS, name: "Two Aux", mounts: [{ type: "Flex", slots: [{ weaponId: "mw_pistol" }, { weaponId: "mw_tactical_knife" }] }, ...LITTLE_RED_BUS.mounts.slice(2)] };

  test("a Barrage mount previews a Barrage shot of its first fireable weapon, one that reaches", () => {
    const state = activated(LITTLE_RED_BUS);
    const tree = treeFor(state);
    const { model } = recordingModel(tree, state);
    const m = state.combatants["m"]!;
    for (const row of tree.screens.barrage!.rows) {
      const aim = commandMenuPreviewAim({ row, screen: "barrage", model, unitId: "m" });
      expect(aim).toEqual({ attackerId: "m", mode: "barrage", weaponId: row.weapons![0]!.key, profileId: "", accuracy: 0 });
      expect(weaponRangeForAim(m, aim!, state.activation.turnOrdinal)).not.toBeNull();
    }
  });

  test("a mount with two weapons previews the one under the pointer, on either card", () => {
    const state = activated(TWO_AUX);
    const tree = treeFor(state);
    const { model } = recordingModel(tree, state);
    const m = state.combatants["m"]!;
    for (const screen of ["skirmish", "barrage"] as const) {
      const flex = tree.screens[screen]!.rows.find((r) => (r.weapons?.length ?? 0) === 2)!;
      const [pistol, knife] = flex.weapons!;
      expect(commandMenuPreviewAim({ row: flex, screen, model, unitId: "m" })).toMatchObject({ mode: screen, weaponId: pistol!.key });
      const onKnife = commandMenuPreviewAim({ row: flex, screen, model, unitId: "m", weaponKey: knife!.key })!;
      expect(onKnife).toMatchObject({ mode: screen, weaponId: knife!.key });
      // Threat 1, and its Thrown 3 reach (`tg_thrown`).
      expect(weaponRangeForAim(m, onKnife, state.activation.turnOrdinal)).toEqual([{ kind: "threat", val: 1 }, { kind: "range", val: 3 }]);
      // A key that is not this mount's falls back to the mount's own weapon.
      expect(commandMenuPreviewAim({ row: flex, screen, model, unitId: "m", weaponKey: "elsewhere" })).toMatchObject({ weaponId: pistol!.key });
    }
  });

  test("a Full Tech pick previews its option's Sensors shot", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const { model } = recordingModel(tree);
    const invade = tree.screens.full_tech!.rows.find((r) => r.actionId === "invade")!;
    expect(invade.continuation).toBeUndefined();
    expect(commandMenuAimFor({ row: invade, screen: "full_tech", model, unitId: "m" })).toBeNull();
    expect(commandMenuPreviewAim({ row: invade, screen: "full_tech", model, unitId: "m" })).toEqual({ attackerId: "m", mode: "full_tech", optionId: "invade", accuracy: 0, queue: [] });
  });

  test("a drilling row and a self-only row preview nothing", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const { model } = recordingModel(tree);
    for (const row of tree.screens.root.rows) expect(commandMenuPreviewAim({ row, screen: "root", model, unitId: "m" })).toBeNull();
    expect(commandMenuPreviewAim({ row: rowOf(tree, "maneuver", "boost"), screen: "maneuver", model, unitId: "m" })).toBeNull();
    expect(commandMenuPreviewAim({ row: rowOf(tree, "maneuver", "hide"), screen: "maneuver", model, unitId: "m" })).toBeNull();
  });
});

describe("Phase 3 hover previews: the melee reach wash and the movement rows", () => {
  const enabled = { kind: "enabled", headline: "YOUR TURN" } as const;
  const explore = { kind: "explore", headline: "WAITING", reason: "Brute's turn" } as const;

  test("Ram, Grapple and Improvised Attack preview the aim whose threat-1 reach the board washes red", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const { model } = recordingModel(tree);
    for (const id of ["ram", "grapple", "improvised_attack"]) {
      const aim = commandMenuPreviewAim({ row: rowOf(tree, "attack", id), screen: "attack", model, unitId: "m" });
      expect(aim?.mode).toBe(id as NonNullable<typeof aim>["mode"]);
      expect(meleeReachForAim(aim!)).toEqual([{ kind: "threat", val: 1 }]);
    }
    expect(meleeReachForAim({ attackerId: "m", mode: "skirmish", weaponId: "", profileId: "", accuracy: 0 })).toBeNull();
  });

  test("the melee wash is the threat-1 ring around the unit, the reach the Ram mirror tests adjacency against", () => {
    const state = activated(LITTLE_RED_BUS);
    const c = state.combatants["m"]!;
    const cells = attackReachCellList(state, c, meleeReachForAim({ attackerId: "m", mode: "ram", push: false })!)!;
    expect(cells.length).toBeGreaterThan(0);
    for (const { cell } of cells) {
      const sq = cell as { x: number; y: number };
      expect(Math.max(Math.abs(sq.x), Math.abs(sq.y))).toBeLessThanOrEqual(1);
    }
  });

  test("Boost and Disengage preview a movement reach; other rows do not", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    expect(commandMenuPreviewMove({ row: rowOf(tree, "maneuver", "boost"), unitId: "m", menuState: enabled })).toEqual({ unitId: "m", verb: "boost" });
    expect(commandMenuPreviewMove({ row: rowOf(tree, "maneuver", "disengage"), unitId: "m", menuState: enabled })).toEqual({ unitId: "m", verb: "disengage" });
    expect(commandMenuPreviewMove({ row: rowOf(tree, "maneuver", "hide"), unitId: "m", menuState: enabled })).toBeNull();
    // Off-turn: greyed only by the unit wall, it still previews; greyed for its own reason, it does not.
    const boost = rowOf(tree, "maneuver", "boost");
    expect(commandMenuPreviewMove({ row: { ...boost, available: false, reason: "Brute's turn", blockedBy: "unit" }, unitId: "m", menuState: explore })).toEqual({ unitId: "m", verb: "boost" });
    // The real off-turn tree's Boost is exactly that row.
    const waiting = treeFor(placed(LITTLE_RED_BUS), { actorId: "gm", canControl: true }, explore);
    expect(commandMenuPreviewMove({ row: rowOf(waiting, "maneuver", "boost"), unitId: "m", menuState: explore })).toEqual({ unitId: "m", verb: "boost" });
    expect(commandMenuPreviewMove({ row: { ...boost, available: false, reason: "Already used this turn" }, unitId: "m", menuState: explore })).toBeNull();
    expect(commandMenuPreviewMove({ row: { ...boost, available: false, reason: "Already used this turn" }, unitId: "m", menuState: enabled })).toBeNull();
  });
});

describe("the menu shows the one selection (dev feedback: never decoupled from it)", () => {
  const active = activated(LITTLE_RED_BUS);
  const withEnemy = apply(active, {
    type: "add_combatant",
    actorId: "gm",
    combatant: { ...active.combatants["m"]!, id: "foe", name: "Foe", controllerSlotId: null, base: { ...active.combatants["m"]!.base, allegiance: "npc" } },
  });
  // The player's view: it controls only its own unit.
  const stateOf = (c: Combatant) => commandMenuStateFor({ combatant: c, state: withEnemy, canControl: c.controllerSlotId === PLAYER, viewer: { actorId: PLAYER, isGm: false } });
  const shown = (selectedId: string | null) => commandMenuUnitFor({ state: withEnemy, selectedId, stateOf })?.unit.id ?? null;

  test("the selected unit, while the menu may show it, with that unit's state", () => {
    expect(shown("m")).toBe("m");
    expect(commandMenuUnitFor({ state: withEnemy, selectedId: "m", stateOf })?.menuState).toEqual({ kind: "enabled", headline: "YOUR TURN" });
  });

  test("no selection shows nothing, even with a controlled unit acting (no active-unit fallback)", () => {
    expect(withEnemy.activation.turn.phase).toBe("acting");
    expect(shown(null)).toBeNull();
  });

  test("selecting a unit the menu does not open on (not controlled) hides it; an unknown id too", () => {
    expect(shown("foe")).toBeNull();
    expect(shown("gone")).toBeNull();
  });

  test("the turn passing to a unit the menu may show selects it only when nothing is selected", () => {
    const mayShow = (id: string) => id === "m";
    expect(selectOnTurnStart({ actorId: "m", selectedId: null, mayShow })).toBe("m");
    expect(selectOnTurnStart({ actorId: "m", selectedId: "foe", mayShow })).toBeNull();
    expect(selectOnTurnStart({ actorId: "foe", selectedId: null, mayShow })).toBeNull();
    expect(selectOnTurnStart({ actorId: null, selectedId: null, mayShow })).toBeNull();
  });
});

describe("fireCommitSpent: a Backswing follow-up's commitment stands on a used Skirmish", () => {
  test("a Skirmish commit is spent once Skirmish reads used, except while a Backswing reservation re-lights it", () => {
    const commit = { action: "skirmish" as const, mounts: ["mount:1"] };
    const reserved = withBackswing(activated(LITTLE_RED_BUS));
    const live = recordingModel(treeFor(reserved), reserved).model;
    expect(live.backswingWeaponId).toBeDefined();
    expect(fireCommitSpent({ commit, model: live })).toBe(false);
    // The same used Skirmish with the reservation gone: the commit is spent.
    expect(fireCommitSpent({ commit, model: { ...live, backswingWeaponId: undefined } })).toBe(true);
    expect(fireCommitSpent({ commit: null, model: live })).toBe(false);
  });

  test("the follow-up's mount arms the reserved weapon", () => {
    const reserved = withBackswing(activated(LITTLE_RED_BUS));
    const tree = treeFor(reserved);
    const ctx = recordingModel(tree, reserved);
    expect(choose(ctx, "skirmish", rowOf(tree, "skirmish", "mount:1"))).toBe("target");
    expect(ctx.aims).toEqual([{ attackerId: "m", mode: "skirmish", weaponId: ctx.model.backswingWeaponId!, profileId: "", accuracy: 0 }]);
  });
});

describe("staleAim: an armed aim does not outlive its attacker's chance to act", () => {
  const skirmish: ActionDraft = { attackerId: "m", mode: "skirmish", weaponId: "w", profileId: "", accuracy: 0 };

  test("aimAttackerCanAct: the acting unit and a ready unit the viewer may start can act; a spent turn or another's control cannot", () => {
    const viewer = { actorId: PLAYER, isGm: false };
    const ready = placed(LITTLE_RED_BUS);
    const acting = activated(LITTLE_RED_BUS);
    const done = apply(acting, { type: "end_turn", actorId: PLAYER, combatantId: "m" });
    const can = (state: typeof ready, canControl = true) => aimAttackerCanAct({ state, attacker: state.combatants["m"]!, canControl, viewer });
    expect(can(ready)).toBe(true);
    expect(can(acting)).toBe(true);
    expect(can(done)).toBe(false);
    expect(can(acting, false)).toBe(false);
  });

  test("it goes stale when its attacker could act and now cannot", () => {
    expect(staleAim({ aim: skirmish, seen: { attackerId: "m", canAct: true }, canAct: false })).toBe(true);
    // Still able, or never able when armed, or a different attacker last seen: left alone.
    expect(staleAim({ aim: skirmish, seen: { attackerId: "m", canAct: true }, canAct: true })).toBe(false);
    expect(staleAim({ aim: skirmish, seen: { attackerId: "m", canAct: false }, canAct: false })).toBe(false);
    expect(staleAim({ aim: skirmish, seen: { attackerId: "x", canAct: true }, canAct: false })).toBe(false);
    expect(staleAim({ aim: skirmish, seen: null, canAct: false })).toBe(false);
    expect(staleAim({ aim: null, seen: { attackerId: "m", canAct: true }, canAct: false })).toBe(false);
  });

  test("the off-turn-by-design aims never go stale: a reaction and a held action's release", () => {
    const seen = { attackerId: "m", canAct: true };
    expect(staleAim({ aim: { ...skirmish, reaction: true }, seen, canAct: false })).toBe(false);
    expect(staleAim({ aim: { attackerId: "m", mode: "release" }, seen, canAct: false })).toBe(false);
  });
});
