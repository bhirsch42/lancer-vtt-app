/**
 * The command menu's **fire card** (`projects/token-command-menu.md` 3.1/3.2, R7): the `fire`
 * screen `commandMenuTree` builds from the menu's local {@link FireCommit} before the first shot,
 * and from the unit's server-synced lock after it. Little Red Bus (Shotgun on `mount:0`, Charged
 * Blade on `mount:1`, Anti-Materiel Rifle on `mount:2`, Loading and Ordnance) and a two-Aux Flex
 * build, through the real compendium, `spawnMech` and reducers (`commandMenuFixtures.ts`).
 */
import { describe, expect, test } from "bun:test";
import { FIRE_FIRED, FIRE_PAIR_SHORT, FIRE_PAIRS_RIDER_NOTE, FIRE_RIDER_NOTE, pickReady, tagRuleText, togglePick, type CommandMenuRow, type CommandMenuScreen, type CommandMenuTree } from "./commandMenu";
import { LITTLE_RED_BUS, activated, afterBoost, compendium, fireTreeFor, screen, shot, type Build } from "./commandMenuFixtures";

/** A mount row's first weapon key, off the Skirmish screen. */
function weaponOn(tree: CommandMenuTree, mount: string, i = 0): string {
  return screen(tree, "skirmish").rows.find((r) => r.id === mount)!.weapons![i]!.key;
}

function fireOf(tree: CommandMenuTree) {
  const s = tree.screens.fire;
  if (!s?.fire) throw new Error("no fire card");
  return { screen: s, fire: s.fire, row: (k: string) => s.rows.find((r) => r.id === k)! };
}

/** An Everest with a Main and an Auxiliary on its Main/Aux mount (`mount:0`). */
const MAIN_AUX: Build = {
  name: "Main Aux",
  mounts: [
    { type: "Main/Aux", slots: [{ weaponId: "mw_assault_rifle" }, { weaponId: "mw_pistol" }] },
    { type: "Heavy", slots: [{ weaponId: "mw_anti_materiel_rifle" }] },
  ],
  systems: [],
};

/** An Everest with two Auxiliary weapons on its Flex mount (`mount:1`). */
const TWIN_AUX: Build = {
  name: "Twin Aux",
  mounts: [
    { type: "Main", slots: [{ weaponId: "mw_shotgun" }] },
    { type: "Flex", slots: [{ weaponId: "mw_nexus_light" }, { weaponId: "mw_pistol" }] },
    { type: "Heavy", slots: [{ weaponId: "mw_anti_materiel_rifle" }] },
  ],
  systems: [],
};

describe("the fire card before the first shot (the menu's local commit)", () => {
  test("no commit and no lock: no fire card", () => {
    expect(fireTreeFor(activated(LITTLE_RED_BUS)).screens.fire).toBeUndefined();
  });

  test("a Barrage commit lists its mounts as headings over their weapons, first fireable selected, CANCEL", () => {
    const state = activated(LITTLE_RED_BUS);
    const tree = fireTreeFor(state, { action: "barrage", mounts: ["mount:0", "mount:1"] });
    const { screen: s, fire } = fireOf(tree);
    expect([s.title, s.parent]).toEqual(["Fire", "barrage"]);
    expect(fire.groups.map((g) => [g.key, g.name])).toEqual([
      ["mount:0", "Main mount"],
      ["mount:1", "Flex mount"],
    ]);
    const base = fireTreeFor(state);
    expect(fire.fireable).toEqual([weaponOn(base, "mount:0"), weaponOn(base, "mount:1")]);
    expect(s.rows.every((r) => r.kind === "weapon" && r.attack === "barrage" && r.available)).toBe(true);
    expect(fire).toMatchObject({ action: "barrage", fired: [], live: false, exit: "cancel", backLocked: false });
  });

  test("a blocked weapon stays listed, greyed with its reason (Ordnance after acting)", () => {
    const state = afterBoost(activated(LITTLE_RED_BUS));
    const tree = fireTreeFor(state, { action: "barrage", mounts: ["mount:0", "mount:2"] });
    const { fire, row } = fireOf(tree);
    const amr = weaponOn(fireTreeFor(state), "mount:2");
    expect(fire.fireable).toEqual([weaponOn(fireTreeFor(state), "mount:0")]);
    expect(row(amr).available).toBe(false);
    expect(row(amr).reasonShort).toBe("Ordnance · fire before moving or acting");
    expect(row(amr).reason).toContain("is Ordnance");
  });

  test("a Skirmish commit is its one mount, under the Skirmish card", () => {
    const tree = fireTreeFor(activated(LITTLE_RED_BUS), { action: "skirmish", mounts: ["mount:1"] });
    const { screen: s, fire } = fireOf(tree);
    expect(s.parent).toBe("skirmish");
    expect(fire.groups.map((g) => g.key)).toEqual(["mount:1"]);
    expect(fire.exit).toBe("cancel");
  });
});

describe("the fire card after the first shot reads the server-synced lock", () => {
  const opened = () => {
    const state = activated(LITTLE_RED_BUS);
    const shotgun = weaponOn(fireTreeFor(state), "mount:0");
    const blade = weaponOn(fireTreeFor(state), "mount:1");
    return { state: shot(state, { action: "barrage", weapon: shotgun, mounts: ["mount:0", "mount:1"] }), shotgun, blade };
  };

  test("one mount fired: the fired weapon is struck, back is locked, STOP FIRING converts to Skirmish", () => {
    const { state, shotgun, blade } = opened();
    // No commit: the lock alone carries the card (a reload, or a second client).
    const { fire, row } = fireOf(fireTreeFor(state));
    expect(fire).toMatchObject({ action: "barrage", fired: [shotgun], live: true, fireable: [blade], exit: "stop_as_skirmish", backLocked: true });
    expect(row(shotgun)).toMatchObject({ available: false, usedThisTurn: true, reason: FIRE_FIRED, reasonShort: FIRE_FIRED });
  });

  test("both mounts fired: END BARRAGE EARLY, nothing left to fire", () => {
    const { state, blade } = opened();
    const both = shot(state, { action: "barrage", weapon: blade, mounts: ["mount:0", "mount:1"] });
    const { fire } = fireOf(fireTreeFor(both));
    expect(fire.exit).toBe("end_early");
    expect(fire.fireable).toEqual([]);
  });

  test("Skirmish already used this turn: one mount fired ends early instead of converting", () => {
    const state = activated(LITTLE_RED_BUS);
    const shotgun = weaponOn(fireTreeFor(state), "mount:0");
    // The ledger's Skirmish use, as a Skirmish earlier this turn leaves it.
    const turn = state.activation.turn;
    if (turn.phase !== "acting") throw new Error("not acting");
    const skirmished = { ...state, activation: { ...state.activation, turn: { ...turn, budget: { ...turn.budget, actionUses: { ...turn.budget.actionUses, skirmish: 1 } } } } };
    const { fire } = fireOf(fireTreeFor(shot(skirmished, { action: "barrage", weapon: shotgun, mounts: ["mount:0", "mount:1"] })));
    expect(fire.exit).toBe("end_early");
  });
});

describe("a multi-weapon mount fires in any order (R7), the rider says so", () => {
  test("two Aux on one mount: either may fire first; once one fires, the other is the rider", () => {
    const state = activated(TWIN_AUX);
    const base = fireTreeFor(state);
    const light = weaponOn(base, "mount:1", 0);
    const pistol = weaponOn(base, "mount:1", 1);
    const before = fireOf(fireTreeFor(state, { action: "skirmish", mounts: ["mount:1"] }));
    expect(before.fire.fireable).toEqual([light, pistol]);
    expect(before.row(light).note).toBeUndefined();
    const after = fireOf(fireTreeFor(shot(state, { action: "skirmish", weapon: pistol, mounts: ["mount:1"] })));
    expect(after.fire).toMatchObject({ action: "skirmish", live: true, fireable: [light], exit: "stop_firing", backLocked: true });
    expect(after.row(light).note).toBe(FIRE_RIDER_NOTE);
  });

  test("Main/Aux: the Aux is the rider either way — noted on the Aux after its Main, on the Main after its Aux (Core p.70)", () => {
    const state = activated(MAIN_AUX);
    const base = fireTreeFor(state);
    const rifle = weaponOn(base, "mount:0", 0);
    const pistol = weaponOn(base, "mount:0", 1);
    const before = fireOf(fireTreeFor(state, { action: "skirmish", mounts: ["mount:0"] }));
    expect([before.row(rifle).note, before.row(pistol).note]).toEqual([undefined, undefined]);
    const auxFirst = fireOf(fireTreeFor(shot(state, { action: "skirmish", weapon: pistol, mounts: ["mount:0"] })));
    expect(auxFirst.row(rifle).note).toBe(FIRE_PAIRS_RIDER_NOTE);
    const mainFirst = fireOf(fireTreeFor(shot(state, { action: "skirmish", weapon: rifle, mounts: ["mount:0"] })));
    expect(mainFirst.row(pistol).note).toBe(FIRE_RIDER_NOTE);
  });

  test("a mount that fired its pair greys the rest with the pairing reason", () => {
    const state = activated(TWIN_AUX);
    const base = fireTreeFor(state);
    const light = weaponOn(base, "mount:1", 0);
    const pistol = weaponOn(base, "mount:1", 1);
    // A hand-built lock that already fired both, on a mount a third weapon cannot join.
    const both = shot(shot(state, { action: "skirmish", weapon: light, mounts: ["mount:1"] }), { action: "skirmish", weapon: pistol, mounts: ["mount:1"] });
    const { fire, row } = fireOf(fireTreeFor(both));
    expect(fire.fireable).toEqual([]);
    expect(row(light).reason).toBe(FIRE_FIRED);
    expect(FIRE_PAIR_SHORT).toMatch(/pair/);
  });
});

describe("tag chips carry their lancer-data rule text", () => {
  test("every Anti-Materiel Rifle tag has its compendium rule, {VAL} filled", () => {
    const amr = screen(fireTreeFor(activated(LITTLE_RED_BUS)), "skirmish").rows.find((r) => r.id === "mount:2")!.weapons![0]!;
    expect(amr.tags.length).toBeGreaterThan(0);
    for (const t of amr.tags) {
      expect(t.rule).toBeTruthy();
      expect(t.rule).not.toContain("{VAL}");
    }
    expect(amr.tags.find((t) => t.id === "tg_loading")!.rule).toContain("reloaded");
    expect(tagRuleText(compendium, "tg_accurate", 2)).toBe("Attacks made with this weapon receive +2 Accuracy.");
    expect(tagRuleText(compendium, "tg_not_a_tag")).toBeUndefined();
  });
});

describe("the Barrage mount pick", () => {
  const mountRow = (id: string, superheavy = false): CommandMenuRow => ({ id, kind: "mount", label: id, diamonds: 0, protocol: false, free: false, available: true, usedThisTurn: false, protocolBelow: false, superheavy });
  const barrage: CommandMenuScreen = { id: "barrage", title: "Barrage", parent: "attack", rows: [mountRow("a"), mountRow("b"), mountRow("c"), mountRow("sh", true)], pick: { count: 2, repeat: false, confirmLabel: "Confirm mounts", diamonds: 2 } };

  test("two mounts confirm; the newest two are kept", () => {
    expect(pickReady(barrage, ["a"])).toBe(false);
    expect(pickReady(barrage, ["a", "b"])).toBe(true);
    expect(togglePick(barrage, ["a", "b"], mountRow("c"))).toEqual(["b", "c"]);
    expect(togglePick(barrage, ["a", "b"], mountRow("a"))).toEqual(["b"]);
  });

  test("a Superheavy mount is picked alone and fills both slots; another mount replaces it", () => {
    expect(togglePick(barrage, ["a", "b"], mountRow("sh", true))).toEqual(["sh"]);
    expect(pickReady(barrage, ["sh"])).toBe(true);
    expect(togglePick(barrage, ["sh"], mountRow("a"))).toEqual(["a"]);
  });
});
