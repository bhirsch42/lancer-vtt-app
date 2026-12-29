/**
 * `commandMenuTree` (`projects/token-command-menu.md` 1.3) on the two campaign mechs the prototype
 * was drawn against, built from their pilots' fielded loadouts (`reference/campaign/characters/`
 * `fire-horse.md` and `whiz.md`, snapshot 2026-08-02):
 *
 * - **Little Red Bus** (Everest): Shotgun / Charged Blade / Anti-Materiel Rifle (Loading, Ordnance);
 *   COMP/CON-Class Assistant Unit, EVA Module, Type-3 Projected Shield, Custom Paint Job.
 * - **Starfighter** (Everest): Nexus (Hunter-Killer) / Nexus (Light) on the Flex / Howitzer (Loading,
 *   Ordnance); Type-I Flight System, Manipulators, Personalizations, COMP/CON-Class Assistant Unit.
 *
 * Nothing is injected: the real core compendium, the real `spawnMech`, every shipped core-rulebook
 * overlay entry through the real schema gate, and turns driven by the real reducers. The model is
 * the grid's own {@link unitActionData}, so a tree that disagrees with the grid can only come from
 * `commandMenu.ts`.
 */
import { describe, expect, test } from "bun:test";
import { MINE_ROW_BLURB, MINE_ROW_LABEL, UNARMED_STRIKE_ROW, homeOf, nextPicks, sectionOf, usedKeyOf, type CommandMenuGroupId, type CommandMenuPick, type CommandMenuTree } from "./commandMenu";
import { loadedResourceKey, type EncounterState } from "@lancer-vtt/domain";
import { LITTLE_RED_BUS, PLAYER, STARFIGHTER, activated, afterBoost, apply, chooserTreeFor, placed, rowByLabel, rowOf, screen, treeFor, weaponless, withBackswing, withBoostRider, withUnits, fireTreeFor } from "./commandMenuFixtures";

describe("tree shape", () => {
  test("root holds the five R6 groups, each screen links to its parent", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    expect(screen(tree, "root").rows.map((r) => r.label)).toEqual(["Attack", "Hack", "Maneuver", "Use Equipment", "Mech System"]);
    expect(screen(tree, "root").rows.every((r) => r.kind === "group" && r.child === r.id)).toBe(true);
    expect(screen(tree, "root").parent).toBeUndefined();
    for (const g of ["attack", "hack", "maneuver", "equipment", "system"] as const) expect(screen(tree, g).parent).toBe("root");
    expect(screen(tree, "skirmish").parent).toBe("attack");
    expect(screen(tree, "barrage").parent).toBe("attack");
    expect(screen(tree, "quick_tech").parent).toBe("hack");
    expect(screen(tree, "full_tech").parent).toBe("hack");
  });

  test("the groups hold the prototype's rows, reactions stay off the menu", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    expect(screen(tree, "attack").rows.map((r) => r.id)).toEqual(["skirmish", "barrage", "ram", "grapple", "improvised_attack"]);
    expect(screen(tree, "hack").rows.map((r) => r.id)).toEqual(["quick_tech", "full_tech"]);
    expect(screen(tree, "maneuver").rows.map((r) => r.id)).toEqual(["boost", "hide", "search", "detect_mine", "disarm_mine", "prepare", "disengage"]);
    expect(screen(tree, "equipment").rows.map((r) => r.label)).toEqual(["Engage COMP/CON", "Project Shield"]);
    // Power Up first (R6), then the Free rows, then the core Quick and Full rows (sectioned, 0186).
    expect(screen(tree, "system").rows.map((r) => r.label)).toEqual([
      "Power Up",
      "Initiative",
      "Overcharge",
      "Stabilize",
      "Shut Down",
      "Boot Up",
      "Dismount",
      "Self-Destruct",
      "Eject",
    ]);
    const all = Object.values(tree.screens).flatMap((s) => s.rows.map((r) => r.actionId));
    expect(all).not.toContain("overwatch");
    expect(all).not.toContain("brace");
  });

  test("Skirmish and Barrage list mounts: weapon first, mount name secondary", () => {
    const tree = treeFor(activated(STARFIGHTER));
    const mounts = screen(tree, "skirmish").rows;
    expect(mounts.map((r) => [r.kind, r.label, r.secondary, r.actionId])).toEqual([
      ["mount", "Nexus (Hunter-Killer)", "Main mount", "mount:0"],
      ["mount", "Nexus (Light)", "Flex mount", "mount:1"],
      ["mount", "Howitzer", "Heavy mount", "mount:2"],
    ]);
    const howitzer = mounts[2]!.weapons![0]!;
    expect(howitzer.range).toBe("Range 20, Blast 2");
    expect(howitzer.damage).toBe("2d6 EXP");
    expect(howitzer.tags.map((t) => t.label)).toEqual(["ARCING", "INACCURATE", "LOADING", "ORDNANCE"]);
    expect(screen(tree, "barrage").rows.map((r) => r.actionId)).toEqual(["mount:0", "mount:1", "mount:2"]);
  });

  test("Barrage and Full Tech are pick-two screens; Quick Tech lists its options", () => {
    const tree = treeFor(activated(STARFIGHTER));
    expect(screen(tree, "barrage").pick).toEqual({ count: 2, repeat: false, confirmLabel: "Confirm mounts", diamonds: 2 });
    expect(screen(tree, "full_tech").pick).toEqual({ count: 2, repeat: true, confirmLabel: "Run both", diamonds: 2 });
    expect(screen(tree, "skirmish").pick).toBeUndefined();
    const options = ["Bolster", "Invade", "Lock On", "Scan"];
    expect(screen(tree, "quick_tech").rows.map((r) => r.label).sort()).toEqual(options);
    expect(screen(tree, "full_tech").rows.map((r) => r.label).sort()).toEqual(options);
  });
});

describe("sections (command-menu-sections 1.1, decisions/0186 item 2)", () => {
  const GROUP_IDS: readonly CommandMenuGroupId[] = ["attack", "hack", "maneuver", "equipment", "system"];
  /** A group card as its sections read: `start | free | action`, labels in order, empty sections dropped. */
  const sectioned = (tree: CommandMenuTree, g: CommandMenuGroupId) =>
    (["start", "free", "action"] as const)
      .map((sec) => screen(tree, g).rows.filter((r) => r.section === sec).map((r) => r.label))
      .filter((labels) => labels.length > 0);

  test("Little Red Bus: Mech System and Use Equipment read Start of turn, then Free, then the rest", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    expect(sectioned(tree, "system")).toEqual([["Power Up"], ["Initiative", "Overcharge"], ["Stabilize", "Shut Down", "Boot Up", "Dismount", "Self-Destruct", "Eject"]]);
    expect(sectioned(tree, "equipment")).toEqual([["Engage COMP/CON", "Project Shield"]]);
    // The screen's own row order is the sectioned order.
    expect(screen(tree, "system").rows.map((r) => r.label)).toEqual(sectioned(tree, "system").flat());
    expect(sectioned(tree, "attack")).toEqual([["Skirmish", "Barrage", "Ram", "Grapple", "Improvised Attack"]]);
  });

  test("Starfighter: its Flight System is a Free row under Use Equipment, after the Protocol", () => {
    const tree = treeFor(activated(STARFIGHTER));
    expect(sectioned(tree, "equipment")).toEqual([["Engage COMP/CON"], ["Type-I Flight System"]]);
    expect(sectioned(tree, "system")).toEqual([["Power Up"], ["Initiative", "Overcharge"], ["Stabilize", "Shut Down", "Boot Up", "Dismount", "Self-Destruct", "Eject"]]);
    expect(screen(tree, "equipment").rows.map((r) => r.label)).toEqual(sectioned(tree, "equipment").flat());
  });

  test("every group row's section agrees with its protocol / free flags, sections never interleave, and no other screen is sectioned", () => {
    const rank = { start: 0, free: 1, action: 2 } as const;
    for (const state of [activated(LITTLE_RED_BUS), activated(STARFIGHTER), placed(STARFIGHTER), afterBoost(activated(LITTLE_RED_BUS)), withBackswing(activated(LITTLE_RED_BUS))]) {
      const tree = treeFor(state);
      for (const g of GROUP_IDS) {
        const rows = screen(tree, g).rows;
        for (const r of rows) {
          expect(r.section).toBe(sectionOf(r));
          expect(r.section === "start").toBe(r.protocol);
          expect(r.section === "free").toBe(r.free && !r.protocol);
        }
        const ranks = rows.map((r) => rank[r.section!]);
        expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
      }
      for (const s of Object.values(tree.screens)) if (!GROUP_IDS.includes(s.id as CommandMenuGroupId)) expect(s.rows.every((r) => r.section === undefined)).toBe(true);
    }
  });

  test("the Protocol window: open on a fresh turn and on a ready unit (the fold), closed once the unit has acted", () => {
    expect(treeFor(activated(LITTLE_RED_BUS)).protocolWindowClosed).toBe(false);
    expect(treeFor(afterBoost(activated(LITTLE_RED_BUS))).protocolWindowClosed).toBe(true);
    // A ready unit's rows read a hypothetical fresh turn; its real window is not closed either.
    expect(treeFor(placed(LITTLE_RED_BUS)).protocolWindowClosed).toBe(false);
  });
});

describe("costs", () => {
  test("Quick 1, Full 2, Free and Protocol 0; toggles and groups 0", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    expect(tree.diamondsLeft).toBe(2);
    expect(rowOf(tree, "attack", "skirmish").diamonds).toBe(1);
    expect(rowOf(tree, "attack", "barrage").diamonds).toBe(2);
    expect(rowOf(tree, "system", "stabilize").diamonds).toBe(2);
    expect(rowOf(tree, "maneuver", "boost").diamonds).toBe(1);

    const overcharge = rowOf(tree, "system", "overcharge");
    expect([overcharge.diamonds, overcharge.free, overcharge.protocol]).toEqual([0, true, false]);
    expect(overcharge.detail).toBe("Take 1 heat for one more Quick action");

    const compcon = rowOf(tree, "equipment", "engage_compcon");
    expect([compcon.diamonds, compcon.free, compcon.protocol]).toEqual([0, false, true]);
    const powerUp = rowByLabel(tree, "system", "Power Up");
    expect([powerUp.diamonds, powerUp.free, powerUp.protocol]).toEqual([0, false, true]);
    const initiative = rowByLabel(tree, "system", "Initiative");
    expect([initiative.diamonds, initiative.free, initiative.protocol]).toEqual([0, true, false]);

    expect(screen(tree, "skirmish").rows.every((r) => r.diamonds === 1)).toBe(true);
    expect(screen(tree, "barrage").rows.every((r) => r.diamonds === 0)).toBe(true);
    expect(screen(tree, "full_tech").rows.every((r) => r.diamonds === 0)).toBe(true);
    expect(screen(tree, "root").rows.every((r) => r.diamonds === 0 && !r.free)).toBe(true);
  });

  test("a Full action greys once a Quick has been spent, marked can't-afford with a short accessible reason", () => {
    const tree = treeFor(afterBoost(activated(LITTLE_RED_BUS)));
    expect(tree.diamondsLeft).toBe(1);
    const barrage = rowOf(tree, "attack", "barrage");
    expect(barrage.available).toBe(false);
    expect(barrage.cantAfford).toBe(true);
    expect(barrage.reason).toBe("Needs 2 actions, 1 left");
    // Its mounts inherit the verdict unless their own weapons block them; Skirmish stays affordable.
    const mounts = screen(tree, "barrage").rows;
    expect(mounts.some((r) => r.cantAfford)).toBe(true);
    expect(mounts.every((r) => r.cantAfford || r.weapons?.every((w) => w.state !== "armable"))).toBe(true);
    expect(rowOf(tree, "attack", "skirmish").available).toBe(true);
    expect(rowOf(tree, "attack", "skirmish").cantAfford).toBeUndefined();
  });

  test("a Quick with no actions left is can't-afford too; a used or walled row is not", () => {
    const spent = apply(activated(LITTLE_RED_BUS), { type: "spend_action", actorId: PLAYER, points: 2 });
    const tree = treeFor(spent);
    expect(tree.diamondsLeft).toBe(0);
    expect(rowOf(tree, "attack", "skirmish")).toMatchObject({ available: false, cantAfford: true, reason: "No actions left this turn" });
    // A group whose every row is only unaffordable rolls the mark up; a wall that is not the budget does not.
    expect(rowOf(tree, "root", "attack")).toMatchObject({ available: false, cantAfford: true });
    expect(rowOf(tree, "root", "equipment")).toMatchObject({ available: false, reason: "Start of turn only" });
    expect(rowOf(tree, "root", "equipment").cantAfford).toBeUndefined();
    expect(rowOf(tree, "system", "boot_up").cantAfford).toBeUndefined();
  });
});

describe("greyed rows say why", () => {
  test("a Quick already taken is struck through: Already used this turn", () => {
    const fresh = treeFor(activated(LITTLE_RED_BUS));
    expect(rowOf(fresh, "maneuver", "boost")).toMatchObject({ available: true, usedThisTurn: false });

    const tree = treeFor(afterBoost(activated(LITTLE_RED_BUS)));
    expect(rowOf(tree, "maneuver", "boost")).toMatchObject({ available: false, usedThisTurn: true, reason: "Already used this turn" });
    // Its neighbour, same cost, same turn, is untouched — the ledger is per action.
    expect(rowOf(tree, "maneuver", "hide")).toMatchObject({ available: true, usedThisTurn: false });
  });

  test("Ordnance greys after acting, with the grid card's own words", () => {
    const fresh = treeFor(activated(STARFIGHTER));
    expect(rowOf(fresh, "skirmish", "mount:2").available).toBe(true);
    expect(rowOf(fresh, "skirmish", "mount:2").weapons![0]!.state).toBe("armable");

    const tree = treeFor(afterBoost(activated(STARFIGHTER)));
    const howitzer = rowOf(tree, "skirmish", "mount:2");
    expect(howitzer.available).toBe(false);
    expect(howitzer.weapons![0]!.state).toBe("ordnance-window");
    expect(howitzer.reason).toBe(
      "Howitzer is Ordnance — can only be fired before Starfighter moves or takes any other action this turn (excepting Protocols); this turn's window has closed",
    );
    // The on-screen short form rides beside it; the full sentence stays the row's title.
    expect(howitzer.reasonShort).toBe("Ordnance · fire before moving or acting");
    expect(howitzer.weapons![0]!.reasonShort).toBe("Ordnance · fire before moving or acting");
    expect(rowOf(tree, "skirmish", "mount:0").reasonShort).toBeUndefined();
    // The pair: the non-Ordnance mounts on the same screen are still pickable.
    expect(rowOf(tree, "skirmish", "mount:0").available).toBe(true);
    expect(rowOf(tree, "skirmish", "mount:1").available).toBe(true);
    expect(rowOf(tree, "attack", "skirmish").available).toBe(true);
  });

  test("Loading greys while unloaded, on Skirmish and Barrage alike", () => {
    const state = placed(LITTLE_RED_BUS);
    const amrKey = state.combatants["m"]!.base.mounts![2]!.slots[0]!.weaponInstanceId;
    const tree = treeFor(activated(LITTLE_RED_BUS, { [loadedResourceKey(amrKey)]: 0 }));
    for (const s of ["skirmish", "barrage"] as const) {
      const amr = rowOf(tree, s, "mount:2");
      expect(amr.available).toBe(false);
      expect(amr.weapons![0]!.state).toBe("unloaded");
      expect(amr.reason).toBe("unloaded — reload with STABILIZE");
      expect(amr.reasonShort).toBe("Unloaded · Stabilize to reload");
      expect(rowOf(tree, s, "mount:0").available).toBe(true);
    }
  });

  test("a Superheavy mount greys under Skirmish with its reason line and stays pickable under Barrage (Core p.70)", () => {
    const tree = treeFor(activated({ name: "Heavy Hitter", systems: [], mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }, { type: "Heavy", slots: [{ weaponId: "mw_cyclone_pulse_rifle" }] }] }));
    const sh = rowOf(tree, "skirmish", "mount:1");
    expect(sh.available).toBe(false);
    expect(sh.weapons![0]!.state).toBe("superheavy-skirmish");
    expect(sh.reason).toBe("Cyclone Pulse Rifle is a Superheavy weapon — it can only be fired as part of a Barrage (Core p.70)");
    expect(sh.reasonShort).toBe("Superheavy · Barrage only");
    // The pair: the Main mount on the same screen Skirmishes, and the Superheavy Barrages.
    expect(rowOf(tree, "skirmish", "mount:0").available).toBe(true);
    expect(rowOf(tree, "barrage", "mount:1").available).toBe(true);
    expect(rowOf(tree, "barrage", "mount:1").weapons![0]!.state).toBe("armable");
  });

  test("Protocols grey with Start of turn only once the unit has acted; the legend goes", () => {
    const fresh = treeFor(activated(LITTLE_RED_BUS));
    expect(rowByLabel(fresh, "system", "Power Up").available).toBe(true);
    expect(rowOf(fresh, "equipment", "engage_compcon").available).toBe(true);
    expect(rowByLabel(fresh, "equipment", "Project Shield").available).toBe(true);
    // Power Up, Engage COMP/CON, Project Shield.
    expect(fresh.protocolLegendCount).toBe(3);

    const tree = treeFor(afterBoost(activated(LITTLE_RED_BUS)));
    for (const r of [rowByLabel(tree, "system", "Power Up"), rowOf(tree, "equipment", "engage_compcon"), rowByLabel(tree, "equipment", "Project Shield")]) {
      expect(r).toMatchObject({ available: false, protocol: true, reason: "Start of turn only" });
    }
    expect(tree.protocolLegendCount).toBe(0);
  });

  test("a mount greyed by its parent row carries the parent's reason and no short form", () => {
    // Skirmish itself is used; every mount inherits that.
    const state = activated(LITTLE_RED_BUS);
    const turn = state.activation.turn;
    if (turn.phase !== "acting") throw new Error("the unit acts");
    const tree = treeFor({ ...state, activation: { ...state.activation, turn: { ...turn, budget: { ...turn.budget, actionUses: { ...turn.budget.actionUses, skirmish: 1 } } } } });
    const mount = rowOf(tree, "skirmish", "mount:2");
    expect(mount).toMatchObject({ available: false, reason: "Already used this turn" });
    expect(mount.reasonShort).toBeUndefined();
  });

  test("Boot Up reads Only while shut down", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    expect(rowOf(tree, "system", "boot_up")).toMatchObject({ available: false, reason: "Only while shut down" });
  });

  test("every greyed row anywhere carries a non-empty reason, and no available row carries one", () => {
    for (const state of [activated(LITTLE_RED_BUS), afterBoost(activated(STARFIGHTER)), placed(STARFIGHTER)]) {
      for (const r of Object.values(treeFor(state).screens).flatMap((s) => s.rows)) {
        if (r.available) expect(r.reason).toBeUndefined();
        else expect(r.reason?.trim().length ?? 0).toBeGreaterThan(0);
      }
    }
  });
});

describe("protocolBelow", () => {
  test("Root → Use Equipment and Root → Mech System carry it at the top of the turn, and lose it after acting", () => {
    const fresh = treeFor(activated(LITTLE_RED_BUS));
    expect(rowOf(fresh, "root", "equipment").protocolBelow).toBe(true);
    expect(rowOf(fresh, "root", "system").protocolBelow).toBe(true);
    expect(rowOf(fresh, "root", "attack").protocolBelow).toBe(false);
    expect(rowOf(fresh, "root", "maneuver").protocolBelow).toBe(false);

    const tree = treeFor(afterBoost(activated(LITTLE_RED_BUS)));
    expect(screen(tree, "root").rows.some((r) => r.protocolBelow)).toBe(false);
  });
});

describe("a ready unit reads through the pre-activation fold", () => {
  test("its controller sees an open turn: two diamonds, live rows, Ordnance armable, Protocols available", () => {
    const tree = treeFor(placed(STARFIGHTER));
    expect(tree.diamondsLeft).toBe(2);
    expect(tree.moveLeft).toBe(placed(STARFIGHTER).combatants["m"]!.base.speed);
    expect(rowOf(tree, "attack", "skirmish").available).toBe(true);
    expect(rowOf(tree, "attack", "barrage").available).toBe(true);
    expect(rowOf(tree, "skirmish", "mount:2").available).toBe(true);
    expect(rowOf(tree, "maneuver", "boost").available).toBe(true);
    expect(rowOf(tree, "equipment", "engage_compcon").available).toBe(true);
    expect(tree.protocolLegendCount).toBeGreaterThan(0);
    // END TURN passes a READY unit (`turn-presence` Decision 2 A), and it has its whole turn to lose.
    expect(tree).toMatchObject({ endTurn: true, actionsLeft: true });
  });

  test("a viewer who does not control it (the GM) gets no fold: rows grey as off-turn", () => {
    const tree = treeFor(placed(STARFIGHTER), { actorId: "gm", canControl: true });
    expect(tree.diamondsLeft).toBe(0);
    expect(rowOf(tree, "attack", "skirmish")).toMatchObject({ available: false, blockedBy: "unit" });
    expect(rowOf(tree, "skirmish", "mount:0")).toMatchObject({ available: false, blockedBy: "unit" });
    expect(tree).toMatchObject({ endTurn: false, actionsLeft: false });
  });

  test("END TURN is live once the turn is open", () => {
    expect(treeFor(activated(STARFIGHTER)).endTurn).toBe(true);
  });
});

describe("END TURN and actions left (turn-presence Decision 2 A)", () => {
  const withStatus = (state: EncounterState, name: string): EncounterState => {
    const m = state.combatants["m"]!;
    return { ...state, combatants: { ...state.combatants, m: { ...m, statuses: [...m.statuses, { name, expiry: { kind: "until_removed" } }] } } };
  };

  test("ACTIVE with an action left: END TURN, actions left; after both are spent, none left", () => {
    expect(treeFor(afterBoost(activated(STARFIGHTER)))).toMatchObject({ endTurn: true, actionsLeft: true, diamondsLeft: 1 });
    const s = activated(STARFIGHTER);
    const turn = s.activation.turn;
    if (turn.phase !== "acting") throw new Error("not acting");
    const spent: EncounterState = { ...s, activation: { ...s.activation, turn: { ...turn, budget: { ...turn.budget, actions: 0 } } } };
    expect(treeFor(spent)).toMatchObject({ endTurn: true, actionsLeft: false, diamondsLeft: 0 });
  });

  test("ON DECK (the other side picks): no END TURN", () => {
    const s = withUnits(placed(STARFIGHTER), { hostiles: [[5, 5]] });
    expect(treeFor({ ...s, activation: { ...s.activation, activeSide: "npc" } })).toMatchObject({ endTurn: false, actionsLeft: false });
  });

  test("DONE: no END TURN", () => {
    const done = apply(activated(STARFIGHTER), { type: "end_turn", actorId: PLAYER, combatantId: "m" });
    expect(treeFor(done)).toMatchObject({ endTurn: false, actionsLeft: false });
  });

  test("Stunned has no actions to lose; Shut Down keeps its AP (Boot Up is a full action)", () => {
    expect(treeFor(withStatus(activated(STARFIGHTER), "Stunned"))).toMatchObject({ endTurn: true, actionsLeft: false });
    expect(treeFor(withStatus(activated(STARFIGHTER), "Shut Down"))).toMatchObject({ endTurn: true, actionsLeft: true });
  });
});

describe("homeOf: where the menu lands once an action resolves (v19)", () => {
  const tree = treeFor(activated(LITTLE_RED_BUS));
  const land = (screen: Parameters<typeof usedKeyOf>[1], rowId: string) => homeOf(tree, usedKeyOf(rowOf(tree, screen, rowId), screen));
  test.each([
    ["a Skirmish via a mount", "skirmish", "mount:0", "attack"],
    ["a Barrage mount pick", "barrage", "mount:2", "attack"],
    ["a Quick Tech option", "quick_tech", "lock_on", "quick_tech"],
    ["Full Tech", "hack", "full_tech", "hack"],
    ["Ram", "attack", "ram", "attack"],
    ["Boost", "maneuver", "boost", "maneuver"],
  ] as const)("%s lands on %s's card", (...[, screen, rowId, home]) => {
    expect(land(screen, rowId)).toBe(home);
  });

  test("Stop Firing marks Skirmish, which lands on Attack", () => {
    expect(homeOf(tree, "skirmish")).toBe("attack");
  });

  test("a granted row lands on its group; an unknown key lands on root", () => {
    const powerUp = rowByLabel(tree, "system", "Power Up");
    expect(homeOf(tree, usedKeyOf(powerUp, "system"))).toBe("system");
    expect(homeOf(tree, "nothing-here")).toBe("root");
  });
});

describe("the header's movement readout (v20)", () => {
  const speed = (s: ReturnType<typeof activated>) => s.combatants["m"]!.base.speed;

  test("with Boost available: the remaining move and (+Speed ◆)", () => {
    const state = activated(LITTLE_RED_BUS);
    const tree = treeFor(state);
    expect(tree.moveLeft).toBe(speed(state));
    expect(tree.boostMove).toBe(speed(state));
  });

  test("after a Boost: the move has grown by Speed and the (+N ◆) is gone", () => {
    const state = afterBoost(activated(LITTLE_RED_BUS));
    const tree = treeFor(state);
    expect(tree.moveLeft).toBe(speed(state) * 2);
    expect(tree.boostMove).toBeUndefined();
  });

  test("without Boost available (not this unit's turn): no (+N ◆)", () => {
    const tree = treeFor(placed(LITTLE_RED_BUS), { actorId: "gm", canControl: true });
    expect(tree.boostMove).toBeUndefined();
  });
});

describe("nextPicks: a pick screen's toggles", () => {
  const fullTech: CommandMenuPick = { count: 2, repeat: true, confirmLabel: "Run both", diamonds: 2 };
  const barrage: CommandMenuPick = { count: 2, repeat: false, confirmLabel: "Confirm mounts", diamonds: 2 };

  test("Full Tech may pick the same option twice (Core p.71): unpicked → once → twice → cleared", () => {
    expect(nextPicks(fullTech, [], "scan")).toEqual(["scan"]);
    expect(nextPicks(fullTech, ["scan"], "scan")).toEqual(["scan", "scan"]);
    expect(nextPicks(fullTech, ["scan", "scan"], "scan")).toEqual([]);
    expect(nextPicks(fullTech, ["scan", "invade"], "scan")).toEqual(["invade"]);
    expect(nextPicks(fullTech, ["scan", "invade"], "lock_on")).toEqual(["invade", "lock_on"]);
  });

  test("Barrage mounts toggle, and a third pick drops the oldest", () => {
    expect(nextPicks(barrage, ["mount:0"], "mount:0")).toEqual([]);
    expect(nextPicks(barrage, ["mount:0"], "mount:1")).toEqual(["mount:0", "mount:1"]);
    expect(nextPicks(barrage, ["mount:0", "mount:1"], "mount:2")).toEqual(["mount:1", "mount:2"]);
  });
});

describe("a hosted chooser's card (3.2)", () => {
  test("the tree holds the armed chooser's card under the group of its row, and only that one", () => {
    const state = activated(LITTLE_RED_BUS);
    expect(treeFor(state).screens.stabilize).toBeUndefined();
    for (const [chooser, group, title] of [
      ["stabilize", "system", "Stabilize"],
      ["self_destruct", "system", "Self-Destruct"],
      ["search", "maneuver", "Search"],
      ["prepare", "maneuver", "Prepare"],
      ["disarm_mine", "maneuver", "Disarm Mine"],
    ] as const) {
      const tree = chooserTreeFor(state, chooser);
      expect(tree.screens[chooser]).toEqual({ id: chooser, title, parent: group, rows: [], chooser: true });
      expect(Object.values(tree.screens).filter((s) => s?.chooser).length).toBe(1);
      // It lands where its row is: the card holds no row itself.
      expect(homeOf(tree, chooser)).toBe(group);
    }
  });
});

describe("Boost's opt-in riders (Phase 4: the sheet's Boost-row checkboxes move to a form card)", () => {
  test("a Boost carrying opt-in riders drills to its form card; without them it fires on the click", () => {
    const plain = treeFor(activated(LITTLE_RED_BUS));
    expect(rowOf(plain, "maneuver", "boost").child).toBeUndefined();
    expect(plain.screens.boost).toBeUndefined();

    const tree = treeFor(withBoostRider(activated(LITTLE_RED_BUS)));
    expect(rowOf(tree, "maneuver", "boost")).toMatchObject({ child: "boost", available: true, diamonds: 1 });
    expect(tree.screens.boost).toMatchObject({ id: "boost", parent: "maneuver", rows: [], form: true });
    // Taken from its card, Boost still lands on Maneuver with its row struck.
    expect(homeOf(tree, "boost")).toBe("maneuver");
  });

  test("a used Boost keeps its own verdict, not an empty card's", () => {
    const tree = treeFor(withBoostRider(afterBoost(activated(LITTLE_RED_BUS))));
    expect(rowOf(tree, "maneuver", "boost")).toMatchObject({ available: false, usedThisTurn: true, reason: "Already used this turn" });
  });
});

describe("a weaponless mech's unarmed strike (Phase 4: the sheet chooser's weaponless Skirmish)", () => {
  test("Skirmish lists one Unarmed strike row (the engine's 1d6 kinetic fallback) and stays available", () => {
    const tree = treeFor(weaponless(activated(LITTLE_RED_BUS)));
    expect(screen(tree, "skirmish").rows.map((r) => [r.id, r.kind, r.label, r.detail, r.diamonds, r.available])).toEqual([[UNARMED_STRIKE_ROW, "action", "Unarmed strike", "1d6 KIN", 1, true]]);
    expect(rowOf(tree, "attack", "skirmish").available).toBe(true);
    // It marks Skirmish used, so the menu lands on Attack with Skirmish struck.
    expect(usedKeyOf(rowOf(tree, "skirmish", UNARMED_STRIKE_ROW), "skirmish")).toBe("skirmish");
    // Barrage has no unarmed pick.
    expect(screen(tree, "barrage").rows).toEqual([]);
  });

  test("an armed mech gets no unarmed row", () => {
    expect(screen(treeFor(activated(LITTLE_RED_BUS)), "skirmish").rows.some((r) => r.id === UNARMED_STRIKE_ROW)).toBe(false);
  });
});

describe("a live Backswing Cut reservation (Phase 4: the sheet's FREE — Backswing row)", () => {
  const state = withBackswing(activated(LITTLE_RED_BUS));

  test("Skirmish is re-lit as FREE: no diamonds, not struck, available", () => {
    const skirmish = rowOf(treeFor(state), "attack", "skirmish");
    expect(skirmish).toMatchObject({ available: true, usedThisTurn: false, diamonds: 0, free: true });
    // Without the reservation the same used Skirmish is struck and costs its diamond.
    const plain = activated(LITTLE_RED_BUS);
    expect(rowOf(treeFor(plain), "attack", "skirmish")).toMatchObject({ diamonds: 1, free: false });
  });

  test("only the reserved weapon's mount takes the follow-up; the others say why", () => {
    const rows = screen(treeFor(state), "skirmish").rows;
    expect(rows.map((r) => [r.id, r.available, r.diamonds])).toEqual([
      ["mount:0", false, 0],
      ["mount:1", true, 0],
      ["mount:2", false, 0],
    ]);
    expect(rows[0]!.reason).toBe("Backswing Cut: only Charged Blade can follow up");
  });

  test("the follow-up's fire card lists the reserved weapon as fireable", () => {
    const fire = fireTreeFor(state, { action: "skirmish", mounts: ["mount:1"] }).screens.fire!;
    expect(fire.fire).toMatchObject({ action: "skirmish", live: false, exit: "cancel" });
    const blade = fire.rows.find((r) => r.label === "Charged Blade")!;
    expect(fire.fire!.fireable).toEqual([blade.id]);
  });
});

describe("the mine rows (Core p.106): Detect Mines and Disarm Mine sit under Maneuver beside Search", () => {
  test("each is a Quick action priced by the economy's own intentCost, and live on the unit's turn", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    for (const id of ["detect_mine", "disarm_mine"] as const) {
      expect(rowOf(tree, "maneuver", id)).toMatchObject({ kind: "action", diamonds: 1, available: true, actionId: id, label: MINE_ROW_LABEL[id], blurb: MINE_ROW_BLURB[id] });
    }
    expect(homeOf(tree, "detect_mine")).toBe("maneuver");
  });

  test("they grey on the same walls as every other row: the budget, and the unit's turn", () => {
    const spent = treeFor(apply(activated(LITTLE_RED_BUS), { type: "spend_action", actorId: PLAYER, points: 2 }));
    expect(rowOf(spent, "maneuver", "detect_mine")).toMatchObject({ available: false, cantAfford: true, reason: "No actions left this turn" });
    const done = apply(activated(LITTLE_RED_BUS), { type: "end_turn", actorId: PLAYER, combatantId: "m" });
    const doneTree = treeFor(done, { actorId: PLAYER, canControl: true }, { kind: "explore", headline: "WAITING", reason: "Enemy side's pick" });
    expect(rowOf(doneTree, "maneuver", "disarm_mine")).toMatchObject({ available: false, blockedBy: "unit", reason: "Enemy side's pick" });
  });
});

// ll1-readiness 3.5: the bracer's next turn (RAW p.73) allows one Quick action. The menu greys what
// the server refuses there (`bracedTurnLimit`, the reading `checkBudget` uses), with the reason.
describe("the braced turn greys what Brace refuses", () => {
  /** Little Red Bus Braced on an earlier turn, now on its own turn: its braced turn. */
  const bracedTurn = () => apply(apply(placed(LITTLE_RED_BUS), { type: "apply_status", actorId: "gm", combatantId: "m", status: "Braced" }), { type: "activate_unit", actorId: PLAYER, combatantId: "m" });

  test("a Full action and a free action are greyed with the reason; a Quick is live", () => {
    const tree = treeFor(bracedTurn());
    expect(rowOf(tree, "system", "stabilize")).toMatchObject({ available: false, reason: "Braced: no Full actions this turn" });
    expect(rowOf(tree, "system", "overcharge")).toMatchObject({ available: false, reason: "Braced: no free actions this turn" });
    expect(rowOf(tree, "maneuver", "hide").available).toBe(true);
  });

  test("once its one Quick is spent, another Quick is greyed", () => {
    const tree = treeFor(apply(bracedTurn(), { type: "spend_action", actorId: "gm", points: 1 }));
    expect(rowOf(tree, "maneuver", "hide")).toMatchObject({ available: false, reason: "Braced: its one Quick action is taken" });
  });

  test("control: an unbraced turn leaves them live", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    expect(rowOf(tree, "system", "stabilize").available).toBe(true);
    expect(rowOf(tree, "system", "overcharge").available).toBe(true);
  });
});
