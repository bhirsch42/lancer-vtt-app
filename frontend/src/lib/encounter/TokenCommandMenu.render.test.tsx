/**
 * The **rendered** token command menu (`projects/token-command-menu.md` 2.2): the v16 card stack
 * over a real {@link commandMenuTree} of Little Red Bus (`commandMenuFixtures.ts`).
 *
 * Assertions read the real DOM: a card's role is its `is-<role>` class (the class
 * `token-command-menu.css` hangs each role's transform and timing on), a row is found by its
 * `data-row-id`, and a pulsing diamond is `.tcm-dot.is-pending`. The motion itself (timings,
 * easing, reduced motion) is CSS and is owed to the browser tier and the developer's eyeball.
 *
 * Mirrors `protocolBadge.render.test.tsx`'s happy-dom discipline: register the DOM globals before
 * any hoisted react import, and unregister in a matched pair.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, jest, test } from "bun:test";
import type { Root } from "react-dom/client";
import { loadedResourceKey } from "@lancer-vtt/domain";
import type { CommandMenuRow, CommandMenuScreenId, CommandMenuTree } from "./commandMenu";
import type { TokenCommandMenuProps } from "./TokenCommandMenu";
import type { ActionDraft } from "./combatInspector";
import type { EscEntry, EscLayers } from "./escLayers";
import { type Build, FLY_RIDER, LITTLE_RED_BUS, PLAYER, STARFIGHTER, activated, activatedGrenadier, afterBoost, apply, chooserTreeFor, fireTreeFor, grappledWith, placed, shot, techShot, treeFor, weaponless, withBackswing, withBoostRider, withUnits } from "./commandMenuFixtures";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { FIRE_SELECTED_SUB, TokenCommandMenu } = await import("./TokenCommandMenu");
const { EscLayersContext, pressEsc, registerEntry, raiseEntry, unregisterEntry } = await import("./escLayers");
const { StabilizeControls, TechAimControls } = await import("./combatWindows/choosers");
const { BoostRiderControls } = await import("./combatWindows/unitActions");

let root: Root | null = null;
let host: HTMLDivElement | null = null;

/** Unmount the menu (between tests, or mid-test to mount a second). */
function cleanupMount() {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
}

afterEach(cleanupMount);

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

type RowKind = "fire" | "target" | "chooser" | "none";

/** COMBAT.app's Esc registry without React: the pure model behind a stable handle. */
function escRegistry(): EscLayers {
  let entries: EscEntry[] = [];
  return {
    register: (e) => void (entries = registerEntry(entries, e)),
    unregister: (id) => void (entries = unregisterEntry(entries, id)),
    raise: (id) => void (entries = raiseEntry(entries, id)),
    dismissTop: () => dismissIn(),
    dismissIn: (layer) => dismissIn(layer),
  };
  function dismissIn(layer?: EscEntry["layer"]) {
    const r = pressEsc(entries, layer);
    if (!r.dismissed) return null;
    entries = r.entries;
    r.dismissed.onDismiss();
    return { layer: r.dismissed.layer, id: r.dismissed.id };
  }
}

/** Mount the menu; `kindOf` says what the host did with a chosen row (default `fire`), `confirmKind` with a confirm (default `none`, the Barrage confirm's). */
function mount(tree: CommandMenuTree, opts: { aiming?: boolean; kindOf?: (row: CommandMenuRow) => RowKind; confirmKind?: RowKind; headline?: string; esc?: EscLayers } = {}) {
  const rows: { row: string; screen: CommandMenuScreenId }[] = [];
  const previews: (string | null)[] = [];
  const confirms: { screen: CommandMenuScreenId; picks: string[] }[] = [];
  const fires: { weapon: string; attack: string }[] = [];
  const exits: string[] = [];
  const fireProps = {
    onFire: (weapon: string, attack: string) => fires.push({ weapon, attack }),
    onFireExit: (exit: string) => exits.push(exit),
  };
  let endTurns = 0;
  let chooserCancels = 0;
  let fullTechEnds = 0;
  const props = (t: CommandMenuTree, aiming: boolean) => ({
    tree: t,
    unitName: "Little Red Bus",
    headline: opts.headline ?? "YOUR TURN",
    aiming,
    onRow: (row: CommandMenuRow, screen: CommandMenuScreenId) => {
      rows.push({ row: row.id, screen });
      return opts.kindOf?.(row) ?? "fire";
    },
    // A mount row's hovered weapon is recorded as `row#weapon`.
    onPreview: (row: CommandMenuRow | null, _screen: CommandMenuScreenId, weaponKey?: string) => previews.push(row ? (weaponKey ? `${row.id}#${weaponKey}` : row.id) : null),
    onConfirm: (screen: CommandMenuScreenId, picks: string[]) => {
      confirms.push({ screen, picks });
      return opts.confirmKind ?? "none";
    },
    ...fireProps,
    onChooserCancel: () => {
      chooserCancels++;
    },
    onFullTechEnd: () => {
      fullTechEnds++;
    },
    onEndTurn: () => {
      endTurns++;
    },
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const withEsc = (menuEl: ReturnType<typeof createElement>) => (opts.esc ? createElement(EscLayersContext.Provider, { value: opts.esc }, menuEl) : menuEl);
  act(() => root!.render(withEsc(createElement(TokenCommandMenu, props(tree, opts.aiming ?? false)))));
  const rerender = (next: CommandMenuTree, arg: boolean | Partial<TokenCommandMenuProps> = opts.aiming ?? false) => {
    const aiming = typeof arg === "boolean" ? arg : (opts.aiming ?? false);
    const extra = typeof arg === "boolean" ? {} : arg;
    act(() => root!.render(withEsc(createElement(TokenCommandMenu, { ...props(next, aiming), ...extra }))));
  };
  return { rows, confirms, previews, fires, exits, rerender, endTurns: () => endTurns, chooserCancels: () => chooserCancels, fullTechEnds: () => fullTechEnds };
}

const menu = () => host!.querySelector<HTMLElement>(".tcm")!;
const card = (id: CommandMenuScreenId) => host!.querySelector<HTMLElement>(`.tcm-card[data-screen="${id}"]`)!;
const role = (id: CommandMenuScreenId) => ["active", "preview", "left", "right"].find((r) => card(id).classList.contains(`is-${r}`));
const rowIn = (screen: CommandMenuScreenId, id: string) => {
  const el = card(screen).querySelector<HTMLElement>(`.tcm-row[data-row-id="${id}"]`);
  if (!el) throw new Error(`no row ${id} on ${screen}`);
  return el;
};
const click = (el: Element) => act(() => (el as HTMLElement).click());
const hover = (el: Element) => act(() => el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: null })));
const unhover = (el: Element, to: Element | null) => act(() => el.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: to })));
const key = (k: string) => act(() => (document.activeElement ?? menu()).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
const pending = () => host!.querySelectorAll(".tcm-dot.is-pending").length;

describe("the header", () => {
  test("two filled diamonds, the turn line, the unit, and the protocol legend at root", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    expect(host!.querySelectorAll(".tcm-dot.is-full").length).toBe(2);
    expect(host!.querySelector(".tcm-turn")!.textContent).toBe("YOUR TURNLITTLE RED BUS");
    expect(card("root").querySelector(".tcm-legend")!.textContent).toBe("START OF TURN: 3PROTOCOLSAVAILABLE");
  });

  test("a spent diamond goes hollow and the legend goes once the unit has acted", () => {
    mount(treeFor(afterBoost(activated(LITTLE_RED_BUS))));
    expect(host!.querySelectorAll(".tcm-dot").length).toBe(2);
    expect(host!.querySelectorAll(".tcm-dot.is-full").length).toBe(1);
    expect(card("root").querySelector(".tcm-legend")).toBeNull();
  });
});

describe("the card stack", () => {
  test("root is active and every other card waits to the right", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    expect(role("root")).toBe("active");
    for (const id of ["attack", "skirmish", "hack", "system"] as const) expect(role(id)).toBe("right");
  });

  test("hovering a group row floats its card in as the preview, and it stays while the pointer travels to it", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    hover(rowIn("root", "attack"));
    expect(role("attack")).toBe("preview");
    expect(role("root")).toBe("active");
    // Leaving the row for the preview card keeps it.
    unhover(rowIn("root", "attack"), card("attack"));
    expect(role("attack")).toBe("preview");
    // Hovering a different group swaps the preview.
    hover(rowIn("root", "hack"));
    expect([role("hack"), role("attack")]).toEqual(["preview", "right"]);
    // Leaving the whole menu clears it.
    unhover(menu(), document.body);
    expect(role("hack")).toBe("right");
  });

  test("clicking the row makes the card active and slides the parent out left; Back reverses it", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    click(rowIn("root", "attack"));
    expect([role("attack"), role("root")]).toEqual(["active", "left"]);
    click(rowIn("attack", "skirmish"));
    expect([role("skirmish"), role("attack"), role("root")]).toEqual(["active", "left", "left"]);
    expect(card("skirmish").querySelector(".tcm-crumbs")!.textContent).toBe("Attack/ Skirmish");
    click(card("skirmish").querySelector(".tcm-back")!);
    expect([role("attack"), role("skirmish"), role("root")]).toEqual(["active", "right", "left"]);
  });

  test("clicking the preview card itself opens it", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    hover(rowIn("root", "system"));
    click(card("system"));
    expect([role("system"), role("root")]).toEqual(["active", "left"]);
  });

  test("the inactive cards are inert; the preview's rows are too", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    hover(rowIn("root", "attack"));
    expect(card("hack").hasAttribute("inert")).toBe(true);
    expect(card("attack").hasAttribute("inert")).toBe(false);
    expect(card("attack").querySelector(".tcm-rows")!.hasAttribute("inert")).toBe(true);
    expect(card("root").querySelector(".tcm-rows")!.hasAttribute("inert")).toBe(false);
  });
});

describe("the strip while the unit panel is expanded (unit-panel F1: A)", () => {
  test("folds to one line naming the unit and its actions; a click calls onStrip, and the menu comes back on its screen", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const m = mount(tree);
    click(rowIn("root", "attack"));
    expect(role("attack")).toBe("active");
    let strips = 0;
    m.rerender(tree, { onStrip: () => strips++ });
    expect(host!.querySelectorAll(".tcm-card").length).toBe(0);
    expect(host!.querySelector(".tcm-strip")?.textContent).toBe("LITTLE RED BUS·ACTIONS▾");
    expect(host!.querySelectorAll(".tcm-strip .tcm-dot.is-full").length).toBe(2);
    click(host!.querySelector(".tcm-strip")!);
    expect(strips).toBe(1);
    m.rerender(tree, {});
    expect(role("attack")).toBe("active");
  });
});

describe("rows", () => {
  test("a Barrage mount row previews on hover, and a weapon inside it previews that weapon (range-hover)", () => {
    const twoAux: Build = { ...LITTLE_RED_BUS, name: "Two Aux", mounts: [{ type: "Flex", slots: [{ weaponId: "mw_pistol" }, { weaponId: "mw_tactical_knife" }] }, ...LITTLE_RED_BUS.mounts.slice(2)] };
    const view = mount(treeFor(activated(twoAux)));
    click(rowIn("root", "attack"));
    click(rowIn("attack", "barrage"));
    expect(role("barrage")).toBe("active");
    const flex = [...card("barrage").querySelectorAll<HTMLElement>(".tcm-row.is-mount")].find((r) => r.querySelectorAll(".tcm-weapon").length === 2)!;
    const id = flex.dataset["rowId"]!;
    const [pistol, knife] = [...flex.querySelectorAll<HTMLElement>(".tcm-weapon")];
    // The pointer moves row → knife → row → pistol → row (React reads a move from the `mouseout`).
    view.previews.length = 0;
    hover(flex);
    unhover(flex, knife!);
    unhover(knife!, flex);
    unhover(flex, pistol!);
    unhover(pistol!, flex);
    unhover(flex, card("barrage"));
    expect(view.previews).toEqual([id, `${id}#${knife!.dataset["weaponKey"]}`, id, `${id}#${pistol!.dataset["weaponKey"]}`, id, null]);
  });

  test("hovering a row pulses the diamonds it would spend", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    click(rowIn("root", "attack"));
    hover(rowIn("attack", "skirmish"));
    expect(pending()).toBe(1);
    hover(rowIn("attack", "barrage"));
    expect(pending()).toBe(2);
    unhover(rowIn("attack", "barrage"), card("attack"));
    expect(pending()).toBe(0);
  });

  test("a greyed drilling row says why and still opens (always explorable, 2c); a greyed leaf is not chosen; a direct row is", () => {
    const view = mount(treeFor(afterBoost(activated(LITTLE_RED_BUS))));
    click(rowIn("root", "attack"));
    const barrage = rowIn("attack", "barrage");
    expect(barrage.classList.contains("is-unavail")).toBe(true);
    expect(barrage.getAttribute("aria-disabled")).toBeNull();
    // Can't afford: no reason line and no tooltip; the diamonds say it (one held, one hollow), and a
    // short accessible label keeps the reason.
    expect(barrage.querySelector(".tcm-sub")).toBeNull();
    expect(barrage.getAttribute("title")).toBeNull();
    expect(barrage.getAttribute("aria-label")).toBe("Barrage · Needs 2 actions, 1 left");
    expect([...barrage.querySelectorAll(".tcm-cost .tcm-cost-dot")].map((d) => d.className)).toEqual(["tcm-cost-dot is-have", "tcm-cost-dot is-short"]);
    expect(barrage.textContent).not.toContain("Needs");
    click(barrage);
    expect(role("barrage")).toBe("active");
    // Its mounts are listed and greyed, and a click on one picks nothing.
    const mountRow = card("barrage").querySelector<HTMLElement>(".tcm-row.is-mount")!;
    expect(mountRow.getAttribute("aria-disabled")).toBe("true");
    click(mountRow);
    expect(mountRow.getAttribute("aria-pressed")).toBe("false");
    expect(view.rows).toEqual([]);

    click(card("barrage").querySelector(".tcm-back")!);
    click(card("attack").querySelector(".tcm-back")!);
    click(rowIn("root", "maneuver"));
    const boost = rowIn("maneuver", "boost");
    // Used: the strike says it, with no line and no tooltip (menu-advisory-diet R4, R6).
    expect(boost.classList.contains("is-used")).toBe(true);
    expect(boost.querySelector(".tcm-sub")).toBeNull();
    expect(boost.getAttribute("title")).toBeNull();
    expect(boost.getAttribute("aria-label")).toBe("Boost · Already used this turn");
    click(boost);
    expect(view.rows).toEqual([]);
    click(rowIn("maneuver", "hide"));
    expect(view.rows).toEqual([{ row: "hide", screen: "maneuver" }]);
    // A fired row lands on the card holding the row it marks used (v19): Hide is on Maneuver.
    expect(role("maneuver")).toBe("active");
  });

  test("an explore-state menu says its reason once, and every screen still opens", () => {
    // A viewer whose first action would not start the turn: the economy stays idle, as it does off-turn.
    mount(treeFor(placed(LITTLE_RED_BUS), { actorId: "someone-else", canControl: true }, { kind: "explore", headline: "WAITING", reason: "Brute's turn" }), { headline: "WAITING" });
    expect(document.querySelector(".tcm-notice")!.textContent).toBe("Brute's turn");
    expect(document.querySelector(".tcm-turn-line")!.textContent).toBe("WAITING");
    const attack = rowIn("root", "attack");
    expect(attack.classList.contains("is-unavail")).toBe(true);
    // Said once: the greyed rows carry no line and no tooltip of their own.
    expect(attack.querySelector(".tcm-sub")).toBeNull();
    expect(attack.getAttribute("title")).toBeNull();
    expect(attack.getAttribute("aria-label")).toBe("Attack · Brute's turn");
    click(attack);
    click(rowIn("attack", "skirmish"));
    expect(role("skirmish")).toBe("active");
    const mountRow = card("skirmish").querySelector<HTMLElement>(".tcm-row.is-mount")!;
    expect(mountRow.querySelector(".tcm-sub")!.textContent).not.toBe("Brute's turn");
    expect(mountRow.querySelectorAll(".tcm-weapon").length).toBeGreaterThan(0);
  });

  test("Overcharge states the heat it costs and carries the FREE chip", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    click(rowIn("root", "system"));
    const overcharge = rowIn("system", "overcharge");
    expect(overcharge.querySelector(".tcm-sub")!.textContent).toBe("Take 1 heat for one more Quick action");
    expect(overcharge.querySelector(".tcm-free")).not.toBeNull();
  });

  test("Barrage picks two mounts, then confirms with them", () => {
    const view = mount(treeFor(activated(LITTLE_RED_BUS)));
    click(rowIn("root", "attack"));
    click(rowIn("attack", "barrage"));
    const confirm = () => rowIn("barrage", "__confirm");
    expect(confirm().querySelector(".tcm-label")!.textContent).toBe("Pick 2 more mounts");
    click(rowIn("barrage", "mount:0"));
    expect(rowIn("barrage", "mount:0").getAttribute("aria-pressed")).toBe("true");
    expect(confirm().querySelector(".tcm-label")!.textContent).toBe("Pick 1 more mount");
    click(confirm());
    expect(view.confirms).toEqual([]);
    click(rowIn("barrage", "mount:2"));
    expect(confirm().querySelector(".tcm-label")!.textContent).toBe("Confirm mounts");
    expect(confirm().querySelector(".tcm-sub")!.textContent).toBe("Shotgun + Anti-Materiel Rifle");
    hover(confirm());
    expect(pending()).toBe(2);
    click(confirm());
    expect(view.confirms).toEqual([{ screen: "barrage", picks: ["mount:0", "mount:2"] }]);
    expect(view.rows).toEqual([]);
  });

  test("END TURN sits under the stack on every screen and reaches onEndTurn", () => {
    const view = mount(treeFor(activated(LITTLE_RED_BUS)));
    expect(card("root").querySelector(".tcm-end")).toBeNull();
    click(rowIn("root", "attack"));
    click(rowIn("attack", "skirmish"));
    const end = menu().querySelector<HTMLElement>(":scope > .tcm-foot .tcm-end")!;
    expect(end.getAttribute("title")).toBeNull();
    click(end);
    click(end);
    expect(view.endTurns()).toBe(1);
  });

  test("END TURN shows on a READY unit and on the ACTIVE one, and the counters with it (Decision 2 A)", () => {
    mount(treeFor(placed(LITTLE_RED_BUS)), { headline: "READY" });
    expect(menu().querySelector(".tcm-end")!.textContent).toBe("END TURN");
    expect(menu().querySelectorAll(".tcm-dot").length).toBe(2);
    cleanupMount();
    mount(treeFor(placed(LITTLE_RED_BUS), { actorId: "gm", canControl: true }, { kind: "explore", headline: "WAITING", reason: "Brute's turn" }), { headline: "WAITING" });
    expect(menu().querySelectorAll(".tcm-dot").length).toBe(0);
    expect(menu().querySelector(".tcm-move")).toBeNull();
  });
});

describe("END TURN's confirm (turn-presence 3.1)", () => {
  const end = () => menu().querySelector<HTMLButtonElement>(":scope > .tcm-foot .tcm-end")!;
  const spent = () => {
    const s = activated(LITTLE_RED_BUS);
    const turn = s.activation.turn;
    if (turn.phase !== "acting") throw new Error("not acting");
    return treeFor({ ...s, activation: { ...s.activation, turn: { ...turn, budget: { ...turn.budget, actions: 0 } } } });
  };

  test("with no actions left one click ends the turn, with no confirm", () => {
    const view = mount(spent());
    expect(end().classList.contains("is-spent")).toBe(true);
    click(end());
    expect(view.endTurns()).toBe(1);
  });

  test("with actions left the first click relabels and ends nothing; the second ends the turn", () => {
    const view = mount(treeFor(activated(LITTLE_RED_BUS)));
    click(end());
    expect(view.endTurns()).toBe(0);
    expect(end().textContent).toBe("ARE YOU SURE? YOU HAVE ACTIONS LEFT");
    expect(end().classList.contains("is-confirm")).toBe(true);
    click(end());
    expect(view.endTurns()).toBe(1);
    expect(end().textContent).toBe("END TURN");
  });

  test("the arm lapses after 4 s", () => {
    jest.useFakeTimers();
    try {
      const view = mount(treeFor(activated(LITTLE_RED_BUS)));
      click(end());
      act(() => jest.advanceTimersByTime(3900));
      expect(end().textContent).toBe("ARE YOU SURE? YOU HAVE ACTIONS LEFT");
      act(() => jest.advanceTimersByTime(200));
      expect(end().textContent).toBe("END TURN");
      click(end());
      expect(view.endTurns()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test("pointer leave and Esc disarm; the armed button holds an Esc layer-1 entry", () => {
    const esc = escRegistry();
    const view = mount(treeFor(activated(LITTLE_RED_BUS)), { esc });
    click(end());
    act(() => end().dispatchEvent(new PointerEvent("pointerout", { bubbles: true })));
    expect(end().textContent).toBe("END TURN");
    expect(esc.dismissIn("popover")).toBeNull();
    click(end());
    let dismissed: ReturnType<EscLayers["dismissIn"]> = null;
    act(() => void (dismissed = esc.dismissIn("popover")));
    expect(dismissed).not.toBeNull();
    expect(end().textContent).toBe("END TURN");
    expect(view.endTurns()).toBe(0);
  });

  test("a change in the unit's AP disarms", () => {
    const view = mount(treeFor(activated(LITTLE_RED_BUS)));
    click(end());
    view.rerender(treeFor(afterBoost(activated(LITTLE_RED_BUS))));
    expect(end().textContent).toBe("END TURN");
    click(end());
    expect(view.endTurns()).toBe(0);
  });
});

describe("advisories: say it once (menu-advisory-diet 2.3)", () => {
  const DONE = { kind: "explore", headline: "DONE", reason: "Acts again next round" } as const;
  const WAITING = { kind: "explore", headline: "WAITING", reason: "Brute's turn" } as const;
  const withStatus = (state: ReturnType<typeof activated>, name: string) => {
    const m = state.combatants["m"]!;
    return { ...state, combatants: { ...state.combatants, m: { ...m, statuses: [...m.statuses, { name, expiry: { kind: "until_removed" as const } }] } } };
  };
  const done = () => apply(activated(LITTLE_RED_BUS), { type: "end_turn", actorId: PLAYER, combatantId: "m" });

  test("a DONE unit renders its line, its reaction line, and no rows, cards or END TURN (F1)", () => {
    mount(treeFor(done(), undefined, DONE), { headline: "DONE" });
    expect(menu().querySelector(".tcm-notice")!.textContent).toBe("Acts again next round");
    expect(menu().querySelector("[data-testid='tcm-reaction']")!.textContent).toBe("REACTION OPEN · Overwatch, Brace, Custom Paint Job");
    expect(menu().querySelectorAll(".tcm-row").length).toBe(0);
    expect(menu().querySelectorAll(".tcm-card").length).toBe(0);
    expect(menu().querySelector(".tcm-end")).toBeNull();
    expect(menu().querySelectorAll(".tcm-dot").length).toBe(0);
  });

  test("a WAITING mech's greyed rows carry no line or tooltip but their own", () => {
    const amrKey = placed(LITTLE_RED_BUS).combatants["m"]!.base.mounts![2]!.slots[0]!.weaponInstanceId;
    mount(treeFor(placed(LITTLE_RED_BUS, { [loadedResourceKey(amrKey)]: 0 }), { actorId: "gm", canControl: true }, WAITING), { headline: "WAITING" });
    const rows = [...menu().querySelectorAll<HTMLElement>(".tcm-row.is-unavail:not(.tcm-confirm)")];
    expect(rows.length).toBeGreaterThan(10);
    const withLine = rows.filter((r) => r.querySelector(".tcm-sub") && !r.querySelector(".tcm-sub.is-reach"));
    // The only lines are the rows' own lasting reasons: the Unloaded rifle's mount (Skirmish and
    // Barrage, its long form the tooltip) and Boot Up's.
    expect(withLine.map((r) => r.querySelector(".tcm-sub")!.textContent)).toEqual(["Unloaded · Stabilize to reload", "Unloaded · Stabilize to reload", "Only while shut down"]);
    expect(withLine.map((r) => r.getAttribute("title"))).toEqual(["unloaded — reload with STABILIZE", "unloaded — reload with STABILIZE", null]);
    expect(rows.filter((r) => !withLine.includes(r) && r.getAttribute("title") !== null)).toEqual([]);
    expect(menu().textContent).not.toContain("Nothing available right now");
  });

  test("across the fixtures, no row's tooltip repeats its own line", () => {
    const amrKey = placed(LITTLE_RED_BUS).combatants["m"]!.base.mounts![2]!.slots[0]!.weaponInstanceId;
    const trees = [
      treeFor(activated(LITTLE_RED_BUS)),
      treeFor(afterBoost(activated(LITTLE_RED_BUS))),
      treeFor(activated(LITTLE_RED_BUS, { [loadedResourceKey(amrKey)]: 0 })),
      treeFor(placed(STARFIGHTER)),
      treeFor(placed(LITTLE_RED_BUS), { actorId: "gm", canControl: true }, WAITING),
      treeFor(withStatus(activated(LITTLE_RED_BUS), "Shut Down")),
    ];
    for (const tree of trees) {
      mount(tree);
      for (const r of menu().querySelectorAll<HTMLElement>(".tcm-row")) {
        const sub = r.querySelector(".tcm-sub")?.textContent;
        if (sub !== undefined) expect(r.getAttribute("title")).not.toBe(sub);
      }
      cleanupMount();
    }
  });

  test("a Stunned mech on its turn renders Dismount, Eject and END TURN only (F3)", () => {
    mount(treeFor(withStatus(activated(LITTLE_RED_BUS), "Stunned")));
    expect(menu().querySelector(".tcm-notice")!.textContent).toBe("Stunned · no actions until it clears");
    expect([...menu().querySelectorAll<HTMLElement>(".tcm-row")].map((r) => r.dataset.rowId)).toEqual(["dismount", "eject"]);
    expect(menu().querySelectorAll(".tcm-card").length).toBe(1);
    expect(menu().querySelector(".tcm-end")).not.toBeNull();
    expect(menu().querySelector("[data-testid='tcm-reaction']")).toBeNull();
  });

  test("an empty group reads Nothing to use, on its row and on its card (R5)", () => {
    mount(treeFor(activated({ ...LITTLE_RED_BUS, systems: [] })));
    const equipment = rowIn("root", "equipment");
    expect(equipment.querySelector(".tcm-sub")!.textContent).toBe("Nothing to use");
    click(equipment);
    expect(card("equipment").querySelector(".tcm-empty")!.textContent).toBe("Nothing to use");
  });
});

describe("board gestures pass through", () => {
  test("a press that begins on the board makes the menu let the pointer through until release; a press on the menu does not", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    const passing = () => menu().classList.contains("is-passthrough");
    expect(passing()).toBe(false);
    act(() => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect(passing()).toBe(true);
    act(() => window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })));
    expect(passing()).toBe(false);
    act(() => rowIn("root", "attack").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect(passing()).toBe(false);
  });
});

describe("keyboard", () => {
  test("arrows move between rows, Right opens a group, Backspace goes back, focus previews", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    act(() => rowIn("root", "attack").focus());
    expect(role("attack")).toBe("preview");
    key("ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.rowId).toBe("hack");
    expect(role("hack")).toBe("preview");
    key("ArrowRight");
    expect([role("hack"), role("root")]).toEqual(["active", "left"]);
    expect((document.activeElement as HTMLElement).dataset.rowId).toBe("quick_tech");
    key("Backspace");
    expect(role("root")).toBe("active");
  });
});

describe("docking and the hover preview (v18, 2c.9)", () => {
  test("the menu carries no notch and never slides away while targeting", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)), { aiming: true });
    expect(host!.querySelector(".tcm-notch")).toBeNull();
    expect(menu().className).toBe("tcm");
  });

  test("while targeting, a tap on a row runs it at once", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const view = mount(tree);
    click(rowIn("root", "maneuver"));
    view.rerender(tree, true);
    click(rowIn("maneuver", "hide"));
    expect(view.rows).toEqual([{ row: "hide", screen: "maneuver" }]);
  });

  test("hovering a leaf row reports it for the board's preview; a group row and leaving report nothing", () => {
    const view = mount(treeFor(activated(LITTLE_RED_BUS)));
    hover(rowIn("root", "attack"));
    click(rowIn("root", "attack"));
    hover(rowIn("attack", "ram"));
    unhover(rowIn("attack", "ram"), card("attack"));
    expect(view.previews).toEqual([null, "ram", null]);
  });
});

describe("weapon tags inside a mount row (combat-glossary follow-up)", () => {
  /** A tag the glossary explains (mount:2 carries the anti-materiel rifle: ACCURATE, AP, LOADING, ORDNANCE). */
  const tagIn = (row: HTMLElement) => {
    const tag = row.querySelector<HTMLElement>(".tcm-tag[data-term]");
    if (!tag) throw new Error("the mount row has no explained tag");
    return tag;
  };

  test("a click on a tag arms the weapon: the row takes it and no popover pins", () => {
    const view = mount(treeFor(activated(LITTLE_RED_BUS)), { kindOf: (r) => (r.kind === "mount" ? "target" : "fire") });
    click(rowIn("root", "attack"));
    click(rowIn("attack", "skirmish"));
    click(tagIn(rowIn("skirmish", "mount:2")));
    expect(view.rows).toEqual([{ row: "mount:2", screen: "skirmish" }]);
    expect(document.body.querySelector(".term-pop")).toBeNull();
  });

  test("the row's (i) reads the tags' rules on a click (the touch path) without arming the row", () => {
    const view = mount(treeFor(activated(LITTLE_RED_BUS)), { kindOf: (r) => (r.kind === "mount" ? "target" : "fire") });
    click(rowIn("root", "attack"));
    click(rowIn("attack", "skirmish"));
    const row = rowIn("skirmish", "mount:2");
    const tagTitle = tagIn(row).textContent!;
    click(row.querySelector(".tcm-trail .tcm-info")!);
    expect(view.rows).toEqual([]);
    const pop = document.body.querySelector(".term-pop");
    expect(pop?.querySelector(".term-pop-kind")?.textContent).toBe("Weapon tags");
    expect(pop?.textContent).toContain(tagTitle.split(" ")[0]!);
  });
});

describe("landing after an action resolves (v19)", () => {
  test("a targeted Skirmish keeps its card while armed, then lands on Attack with Skirmish struck", () => {
    const before = activated(LITTLE_RED_BUS);
    const view = mount(treeFor(before), { kindOf: (r) => (r.kind === "mount" ? "target" : "fire") });
    click(rowIn("root", "attack"));
    click(rowIn("attack", "skirmish"));
    click(rowIn("skirmish", "mount:0"));
    expect(view.rows).toEqual([{ row: "mount:0", screen: "skirmish" }]);
    expect(role("skirmish")).toBe("active");
    // The shot resolves: a real Quick action spent (a Boost stands in for the Skirmish ledger here),
    // then the tree marks Skirmish used as the server would.
    const after = treeFor(afterBoost(before));
    const skirmish = after.screens.attack.rows.find((r) => r.id === "skirmish")!;
    skirmish.usedThisTurn = true;
    view.rerender(after);
    expect([role("attack"), role("skirmish")]).toEqual(["active", "right"]);
    expect(rowIn("attack", "skirmish").classList.contains("is-used")).toBe(true);
  });

  test("a pilot's Sidearm Fight: the fire card, then the spent diamond lands on Attack though Fight stays live (pilot-command-menu 2.3)", () => {
    const before = activatedGrenadier();
    const view = mount(treeFor(before), { kindOf: (r) => (r.kind === "mount" ? "target" : "fire") });
    click(rowIn("root", "attack"));
    click(rowIn("attack", "fight"));
    click(rowIn("skirmish", "pilotgear:0"));
    // The host commits the fire card to the Light Signature.
    view.rerender(fireTreeFor(before, { action: "skirmish", mounts: ["pilotgear:0"], ledger: { key: "fight", at: 0 } }));
    expect(role("fire")).toBe("active");
    // The shot lands: one Fight and one diamond spent, the commit dropped. Fight is still live.
    const after = apply(before, { type: "spend_action", actorId: PLAYER, points: 1, actionId: "fight" });
    const tree = treeFor(after);
    expect(tree.screens.attack.rows.find((r) => r.id === "fight")).toMatchObject({ available: true, usedThisTurn: false });
    view.rerender(tree);
    expect(role("attack")).toBe("active");
  });

  test("Full Tech's Run both keeps its card through both picks, then lands on Hack with Full Tech struck", () => {
    const before = activated(LITTLE_RED_BUS);
    const view = mount(treeFor(before), { confirmKind: "target" });
    click(rowIn("root", "hack"));
    click(rowIn("hack", "full_tech"));
    click(rowIn("full_tech", "scan"));
    click(rowIn("full_tech", "invade"));
    click(rowIn("full_tech", "__confirm"));
    expect(view.confirms).toEqual([{ screen: "full_tech", picks: ["scan", "invade"] }]);
    // Pick 1 fired: the Full action is spent, but pick 2 is armed (targeting): no landing yet.
    const spent = { ...treeFor(before), diamondsLeft: 0 };
    view.rerender(spent, true);
    expect(role("full_tech")).toBe("active");
    // Pick 2 fired: the aim clears  and Full Tech reads used.
    spent.screens.hack.rows.find((r) => r.id === "full_tech")!.usedThisTurn = true;
    view.rerender(spent, false);
    expect(role("hack")).toBe("active");
    expect(rowIn("hack", "full_tech").classList.contains("is-used")).toBe(true);
  });
});

describe("row anatomy (dev feedback): rendered rules text behind an (i), one cost slot", () => {
  const COVERING_FIRE = "Gain the <b>Covering Fire</b> Quick Action.";
  /** A tree whose Stabilize row carries a lancer-data HTML blurb, as a talent grant's does. */
  const withHtmlBlurb = () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    tree.screens.system.rows.find((r) => r.id === "stabilize")!.blurb = COVERING_FIRE;
    return tree;
  };

  test("lancer-data HTML never reaches the row as literal text: the (i) panel renders it, the description is plain", () => {
    mount(withHtmlBlurb());
    click(rowIn("root", "system"));
    const row = rowIn("system", "stabilize");
    expect(row.textContent).not.toContain("<b>");
    // No inline blurb on an available row: its name, the (i), the cost.
    expect(row.querySelector(".tcm-sub")).toBeNull();
    expect(row.getAttribute("aria-description")).toBe("Gain the Covering Fire Quick Action.");
    expect(row.getAttribute("title")).toBeNull();
    act(() => row.querySelector(".tcm-info")!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse", relatedTarget: null })));
    const tip = document.body.querySelector<HTMLElement>(".term-pop")!;
    expect(tip).not.toBeNull();
    expect(tip.querySelector("strong")!.textContent).toBe("Covering Fire");
    expect(tip.textContent).not.toContain("<b>");
    expect(tip.querySelector(".term-pop-title")!.textContent).toBe("Stabilize");
    act(() => row.querySelector(".tcm-info")!.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body })));
    expect(document.body.querySelector(".term-pop")).toBeNull();
  });

  test("keyboard focus on the row shows its (i) panel; leaving hides it", () => {
    mount(withHtmlBlurb());
    click(rowIn("root", "system"));
    act(() => rowIn("system", "stabilize").focus());
    expect(document.body.querySelector(".term-pop strong")?.textContent).toBe("Covering Fire");
    act(() => rowIn("system", "stabilize").blur());
    expect(document.body.querySelector(".term-pop")).toBeNull();
  });

  test("the (i) sits at the row's right end, before the cost, out of the label's click area; a click on the label takes the row", () => {
    const view = mount(withHtmlBlurb());
    click(rowIn("root", "system"));
    const row = rowIn("system", "stabilize");
    const info = row.querySelector(".tcm-info")!;
    expect(info.closest(".tcm-trail")).not.toBeNull();
    expect(info.nextElementSibling?.classList.contains("tcm-cost")).toBe(true);
    expect(row.querySelector(".tcm-row-main .tcm-info")).toBeNull();
    // The row's own body (its label, where a centre click lands) chooses the row.
    click(row.querySelector(".tcm-label")!);
    expect(view.rows).toEqual([{ row: "stabilize", screen: "system" }]);
  });

  test("a click on the (i) does not choose the row", () => {
    const view = mount(withHtmlBlurb());
    click(rowIn("root", "system"));
    click(rowIn("system", "stabilize").querySelector(".tcm-info")!);
    expect(view.rows).toEqual([]);
  });

  test("with no actions left a Quick row is can't-afford: one hollow diamond, no line, a short label", () => {
    mount(treeFor(apply(activated(LITTLE_RED_BUS), { type: "spend_action", actorId: PLAYER, points: 2 })));
    click(rowIn("root", "attack"));
    const skirmish = rowIn("attack", "skirmish");
    expect(skirmish.classList.contains("is-unavail")).toBe(true);
    expect(skirmish.querySelector(".tcm-sub")).toBeNull();
    expect(skirmish.getAttribute("aria-label")).toBe("Skirmish · No actions left this turn");
    expect([...skirmish.querySelectorAll(".tcm-cost-dot")].map((d) => d.className)).toEqual(["tcm-cost-dot is-short"]);
  });

  test("a greyed row keeps its reason line visible", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    click(rowIn("root", "system"));
    expect(rowIn("system", "boot_up").querySelector(".tcm-sub")!.textContent).toBe("Only while shut down");
  });

  test("every row on every screen renders exactly one cost slot, and FREE, the Protocol glyph and the diamonds live only in it", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    const rows = Array.from(host!.querySelectorAll<HTMLElement>(".tcm-row"));
    expect(rows.length).toBeGreaterThan(20);
    const kinds = new Set<string>();
    for (const row of rows) {
      const slots = row.querySelectorAll(".tcm-cost");
      expect(slots.length).toBe(1);
      const slot = slots[0]!;
      expect(slot.parentElement!.classList.contains("tcm-trail")).toBe(true);
      for (const el of row.querySelectorAll(".tcm-free, .tcm-cost-dot, .tcm-trail .tcm-proto")) expect(slot.contains(el)).toBe(true);
      if (slot.querySelector(".tcm-free")) kinds.add("free");
      if (slot.querySelector(".tcm-proto")) kinds.add("protocol");
      const dots = slot.querySelectorAll(".tcm-cost-dot").length;
      if (dots > 0) kinds.add(`dots:${dots}`);
    }
    // The fixture exercises every kind the slot holds.
    expect([...kinds].sort()).toEqual(["dots:1", "dots:2", "free", "protocol"]);
  });
});

describe("the Barrage fire card (3.2, R7)", () => {
  const state = activated(LITTLE_RED_BUS);
  const base = fireTreeFor(state);
  const key = (mount: string) => base.screens.skirmish.rows.find((r) => r.id === mount)!.weapons![0]!.key;
  const committed = fireTreeFor(state, { action: "barrage", mounts: ["mount:0", "mount:1"] });
  const foot = () => card("fire").querySelector<HTMLElement>(".tcm-fire-foot")!;
  const stopBtn = () => foot().querySelector<HTMLElement>(".tcm-stop-btn")!;

  test("pick two mounts, confirm: the fire card slides in, first fireable selected, CANCEL, no FIRE button", () => {
    const view = mount(base);
    click(rowIn("root", "attack"));
    click(rowIn("attack", "barrage"));
    const confirmRow = () => card("barrage").querySelector<HTMLElement>(".tcm-confirm")!;
    click(rowIn("barrage", "mount:0"));
    expect(confirmRow().textContent).toContain("Pick 1 more mount");
    click(rowIn("barrage", "mount:1"));
    expect(confirmRow().textContent).toContain("Confirm mounts");
    click(confirmRow());
    expect(view.confirms).toEqual([{ screen: "barrage", picks: ["mount:0", "mount:1"] }]);
    // The host commits the mounts; the tree grows the fire card and the menu goes to it.
    view.rerender(committed);
    expect(role("fire")).toBe("active");
    expect(card("fire").querySelector(".tcm-crumbs")!.textContent).toBe("Attack/ Barrage/ Fire");
    expect([...card("fire").querySelectorAll(".tcm-fire-head")].map((h) => h.textContent)).toEqual(["Main mount", "Flex mount"]);
    expect(rowIn("fire", key("mount:0")).classList.contains("is-selected")).toBe(true);
    // Barrage fires from targeting mode: no FIRE button, the bottom button alone.
    expect(foot().querySelectorAll("button").length).toBe(1);
    expect(card("fire").textContent).not.toContain("FIRE ");
    expect(stopBtn().textContent).toBe("CANCEL");
    // Hovering a weapon before the first shot pulses both diamonds.
    hover(rowIn("fire", key("mount:0")));
    expect(pending()).toBe(2);
  });

  test("an armed shot targets from the fire card: a menu screen in the stack, with the shot's controls and progress", () => {
    const view = mount(base);
    view.rerender(committed);
    const controls = createElement("div", { className: "shot-controls" }, "ACC");
    view.rerender(committed, { armedWeapon: key("mount:0"), panels: { fire: controls } });
    // The card took the menu's place like any screen: its ancestors slid left.
    expect(role("fire")).toBe("active");
    expect(role("barrage")).toBe("left");
    expect(card("fire").querySelector(".tcm-panel .shot-controls")).not.toBeNull();
    expect(card("fire").querySelector(".tcm-fire-progress")!.textContent).toBe("0 FIRED · 2 LEFT");
    expect(rowIn("fire", key("mount:0")).textContent).toContain(FIRE_SELECTED_SUB);
    expect(document.querySelector(".tcm-fseq")).toBeNull();
  });

  test("the menu reports its active screen, so the host can drop the banner's CANCEL while the fire card holds one", () => {
    const screens: (CommandMenuScreenId | null)[] = [];
    const onActiveScreen = (s: CommandMenuScreenId | null) => void screens.push(s);
    const view = mount(base);
    view.rerender(base, { onActiveScreen });
    view.rerender(committed, { onActiveScreen });
    expect(screens.at(-1)).toBe("fire");
    click(stopBtn());
    expect(screens.at(-1)).toBe("barrage");
    act(() => root!.unmount());
    root = null;
    expect(screens.at(-1)).toBeNull();
  });

  test("picking a weapon arms its shot at once", () => {
    const view = mount(base);
    view.rerender(committed);
    click(rowIn("fire", key("mount:1")));
    expect(view.fires).toEqual([{ weapon: key("mount:1"), attack: "barrage" }]);
  });

  test("CANCEL before the first shot goes back to the mount card", () => {
    const view = mount(base);
    view.rerender(committed);
    click(stopBtn());
    expect(view.exits).toEqual(["cancel"]);
    expect(role("barrage")).toBe("active");
  });

  test("after one mount fires: back locks, STOP FIRING converts to Skirmish; the lock closing lands on Attack", () => {
    const view = mount(base);
    view.rerender(committed);
    const one = shot(state, { action: "barrage", weapon: key("mount:0"), mounts: ["mount:0", "mount:1"] });
    view.rerender(fireTreeFor(one, { action: "barrage", mounts: ["mount:0", "mount:1"] }));
    expect(rowIn("fire", key("mount:0")).classList.contains("is-used")).toBe(true);
    expect(rowIn("fire", key("mount:1")).classList.contains("is-selected")).toBe(true);
    const back = card("fire").querySelector<HTMLElement>(".tcm-back")!;
    expect(back.getAttribute("aria-disabled")).toBe("true");
    click(back);
    expect(role("fire")).toBe("active");
    expect(stopBtn().textContent).toBe("STOP FIRING" + "CONVERTS TO SKIRMISH" + "+");
    // One line: the label, the note, and the refund's +◆ in the rows' one fixed cost slot.
    expect([...stopBtn().children].map((c) => c.className)).toEqual(["tcm-stop-label", "tcm-stop-note", "tcm-cost"]);
    expect(stopBtn().classList.contains("tcm-one-line")).toBe(true);
    expect(stopBtn().querySelectorAll(".tcm-cost").length).toBe(1);
    expect(stopBtn().querySelector(".tcm-cost .tcm-cost-dot.is-refund")).not.toBeNull();
    click(stopBtn());
    expect(view.exits).toEqual(["stop_as_skirmish"]);
    // The room closes the lock: the card goes and the menu lands where the struck row is.
    view.rerender(fireTreeFor(afterBoost(state)));
    expect(role("attack")).toBe("active");
  });

  test("reopened mid-Barrage (a lock and no local commit), the menu opens on the fire card", () => {
    const one = shot(state, { action: "barrage", weapon: key("mount:0"), mounts: ["mount:0", "mount:1"] });
    mount(fireTreeFor(one));
    expect(role("fire")).toBe("active");
  });

  test("an armed shot: the selection follows it and says to click a target; unarmed it is only the next up", () => {
    const view = mount(base);
    view.rerender(committed);
    expect(rowIn("fire", key("mount:0")).classList.contains("is-selected")).toBe(true);
    expect(rowIn("fire", key("mount:0")).textContent).not.toContain("click a target");
    view.rerender(committed, { armedWeapon: key("mount:1") });
    expect(rowIn("fire", key("mount:1")).classList.contains("is-selected")).toBe(true);
    expect(rowIn("fire", key("mount:1")).textContent).toContain("Selected · click a target on the map");
    // A pick while armed re-aims at once.
    click(rowIn("fire", key("mount:0")));
    expect(view.fires).toEqual([{ weapon: key("mount:0"), attack: "barrage" }]);
  });
});

describe("bottom buttons never wrap (dev feedback, B3)", () => {
  const state = activated(LITTLE_RED_BUS);
  const weaponOn = (mount: string) => treeFor(state).screens.skirmish.rows.find((r) => r.id === mount)!.weapons![0]!.key;
  test("the one-line class carries nowrap in the menu's stylesheet", async () => {
    const css = await Bun.file(new URL("./token-command-menu.css", import.meta.url)).text();
    expect(css).toMatch(/\.tcm-one-line\s*\{[^}]*white-space:\s*nowrap/);
  });
  test("CANCEL, STOP FIRING, END BARRAGE EARLY and END FULL TECH are one-line buttons with at most one cost slot", () => {
    const k0 = weaponOn("mount:0");
    const k1 = weaponOn("mount:1");
    const both = shot(shot(state, { action: "barrage", weapon: k0, mounts: ["mount:0", "mount:1"] }), { action: "barrage", weapon: k1, mounts: ["mount:0", "mount:1"] });
    const trees = [
      fireTreeFor(state, { action: "barrage", mounts: ["mount:0", "mount:1"] }),
      fireTreeFor(shot(state, { action: "skirmish", weapon: k0, mounts: ["mount:0"] })),
      fireTreeFor(both),
      fireTreeFor(techShot(state, "scan")),
    ];
    const labels: string[] = [];
    for (const t of trees) {
      mount(t);
      const btn = host!.querySelector<HTMLElement>(".tcm-card.is-active .tcm-stop-btn")!;
      expect(btn.classList.contains("tcm-one-line")).toBe(true);
      expect(btn.querySelectorAll(".tcm-cost").length).toBeLessThanOrEqual(1);
      labels.push(btn.querySelector(".tcm-stop-label")!.textContent!);
      act(() => root?.unmount());
      host?.remove();
    }
    expect(labels).toEqual(["CANCEL", "STOP FIRING", "END BARRAGE EARLY", "END FULL TECH"]);
  });
});

describe("hosted controls on the Quick Tech and Full Tech cards (3.2)", () => {
  const state = activated(LITTLE_RED_BUS);
  const unit = state.combatants["m"]!;
  const tech = (mode: "quick_tech" | "full_tech", optionId: string): Extract<ActionDraft, { mode: "quick_tech" | "full_tech" }> => ({ attackerId: "m", mode, optionId, accuracy: 1 });
  const stepper = (screen: CommandMenuScreenId) => card(screen).querySelector(".tcm-panel .skirmish-hud-acc");

  test("an armed Invade shows the sheet's ACC / DIFF stepper on the Quick Tech card; its buttons edit the aim", () => {
    const view = mount(treeFor(state), { kindOf: () => "target" });
    click(rowIn("root", "hack"));
    click(rowIn("hack", "quick_tech"));
    click(rowIn("quick_tech", "invade"));
    const aims: (ActionDraft | null)[] = [];
    view.rerender(treeFor(state), { aiming: true, panels: { quick_tech: createElement(TechAimControls, { combatant: unit, aim: tech("quick_tech", "invade"), setAim: (a) => aims.push(a) }) } });
    expect(stepper("quick_tech")!.querySelector(".skirmish-hud-acc-val")!.textContent).toBe("+1");
    click(stepper("quick_tech")!.querySelector('[aria-label="increase accuracy"]')!);
    expect(aims).toEqual([{ ...tech("quick_tech", "invade"), accuracy: 2 }]);
  });

  test("an option that does not roll renders no stepper, and the Full Tech card takes Invade's the same way", () => {
    expect(TechAimControls({ combatant: unit, aim: tech("quick_tech", "scan"), setAim: () => {} })).toBeNull();
    const view = mount(treeFor(state), { confirmKind: "target" });
    click(rowIn("root", "hack"));
    click(rowIn("hack", "full_tech"));
    view.rerender(treeFor(state), { aiming: true, panels: { full_tech: createElement(TechAimControls, { combatant: unit, aim: tech("full_tech", "invade"), setAim: () => {} }) } });
    expect(stepper("full_tech")).not.toBeNull();
    expect(stepper("quick_tech")).toBeNull();
  });
});

describe("hosted choosers (3.2): Stabilize, Search, Self-Destruct and Prepare on their own card", () => {
  const state = activated(LITTLE_RED_BUS);
  const unit = state.combatants["m"]!;
  const stabilize = (onFire: (...a: unknown[]) => void = () => {}) => ({ panels: { stabilize: createElement(StabilizeControls, { combatant: unit, repairsLeft: 2, onFire }) } });

  test("choosing the row arms it; the armed chooser's card slides in with the sheet chooser's form; firing lands on its group", () => {
    const view = mount(treeFor(state), { kindOf: (r) => (r.id === "stabilize" ? "chooser" : "fire") });
    click(rowIn("root", "system"));
    click(rowIn("system", "stabilize"));
    expect(view.rows).toEqual([{ row: "stabilize", screen: "system" }]);
    const fired: unknown[][] = [];
    view.rerender(chooserTreeFor(state, "stabilize"), stabilize((...a) => fired.push(a)));
    expect(role("stabilize")).toBe("active");
    expect(card("stabilize").querySelector(".tcm-crumbs")!.textContent).toBe("Mech System/ Stabilize");
    click(card("stabilize").querySelector('.tcm-panel [aria-label="fire stabilize"]')!);
    expect(fired).toEqual([["cool", undefined, undefined]]);
    // The model's fire clears the aim: the card goes and the menu lands where the row is struck.
    view.rerender(treeFor(state));
    expect(role("system")).toBe("active");
  });

  test("Back on the card cancels the chooser (the host disarms it) and goes to the group", () => {
    const view = mount(chooserTreeFor(state, "search"), { kindOf: () => "chooser" });
    expect(role("search")).toBe("active");
    click(card("search").querySelector(".tcm-back")!);
    expect(view.chooserCancels()).toBe(1);
    view.rerender(treeFor(state));
    expect(role("maneuver")).toBe("active");
  });

  test("a greyed commit says why inline: a condition secondary with nothing picked", () => {
    const view = mount(chooserTreeFor(state, "stabilize"));
    view.rerender(chooserTreeFor(state, "stabilize"), stabilize());
    const panel = card("stabilize").querySelector(".tcm-panel")!;
    expect(panel.querySelector(".skirmish-hud-foot .skirmish-hud-note")).toBeNull();
    click(panel.querySelector('input[aria-label="clear_condition"]')!);
    expect(panel.querySelector<HTMLButtonElement>('[aria-label="fire stabilize"]')!.disabled).toBe(true);
    expect(panel.querySelector(".skirmish-hud-foot .skirmish-hud-note")!.textContent).toBe("Pick the condition to clear");
  });
});

describe("live, server-synced states (3.3): a fresh mount lands on the live card", () => {
  const state = activated(LITTLE_RED_BUS);
  const weaponOn = (mount: string) => treeFor(state).screens.skirmish.rows.find((r) => r.id === mount)!.weapons![0]!.key;
  const backOf = (id: CommandMenuScreenId) => card(id).querySelector<HTMLElement>(".tcm-back")!;

  test("an open Skirmish lock: the fire card, its weapon struck, Back locked, STOP FIRING", () => {
    const k = weaponOn("mount:0");
    mount(fireTreeFor(shot(state, { action: "skirmish", weapon: k, mounts: ["mount:0"] })));
    expect(role("fire")).toBe("active");
    expect(card("fire").querySelector(".tcm-crumbs")!.textContent).toBe("Attack/ Skirmish/ Fire");
    expect(rowIn("fire", k).classList.contains("is-used")).toBe(true);
    expect(backOf("fire").getAttribute("aria-disabled")).toBe("true");
    click(backOf("fire"));
    expect(role("fire")).toBe("active");
    expect(card("fire").querySelector(".tcm-stop-btn")!.textContent).toBe("STOP FIRING");
  });

  test("an open Barrage lock (the second client, or a reload): the fired weapon struck, the other selected, Back locked", () => {
    const k0 = weaponOn("mount:0");
    const k1 = weaponOn("mount:1");
    // The second mount fired first (R7: any order).
    mount(fireTreeFor(shot(state, { action: "barrage", weapon: k1, mounts: ["mount:0", "mount:1"] })));
    expect(role("fire")).toBe("active");
    expect(rowIn("fire", k1).classList.contains("is-used")).toBe(true);
    expect(rowIn("fire", k0).classList.contains("is-selected")).toBe(true);
    expect(backOf("fire").getAttribute("aria-disabled")).toBe("true");
  });

  test("an open Full Tech lock: the live Full Tech card, its progress, direct picks, Back locked, END FULL TECH", () => {
    const view = mount(fireTreeFor(techShot(state, "scan")), { kindOf: () => "target" });
    expect(role("full_tech")).toBe("active");
    expect(card("full_tech").querySelector(".tcm-crumbs")!.textContent).toBe("Hack/ Full Tech");
    expect(card("full_tech").textContent).toContain("1 of 2 fired");
    expect(card("full_tech").querySelector(".tcm-confirm")).toBeNull();
    expect(backOf("full_tech").getAttribute("aria-disabled")).toBe("true");
    click(backOf("full_tech"));
    expect(role("full_tech")).toBe("active");
    // A pick arms at once (the host's `continuation` aim), no toggle.
    click(rowIn("full_tech", "bolster"));
    expect(view.rows).toEqual([{ row: "bolster", screen: "full_tech" }]);
    click(card("full_tech").querySelector<HTMLElement>(".tcm-stop-btn")!);
    expect(view.fullTechEnds()).toBe(1);
    // The room closes the lock: the menu lands on Hack.
    view.rerender(fireTreeFor(afterBoost(state)));
    expect(role("hack")).toBe("active");
  });

  test("Run both from the menu: the first pick opens the lock and the card goes live; the lock closing lands on Hack", () => {
    const view = mount(fireTreeFor(state), { confirmKind: "target" });
    click(rowIn("root", "hack"));
    click(rowIn("hack", "full_tech"));
    click(rowIn("full_tech", "scan"));
    click(rowIn("full_tech", "invade"));
    click(rowIn("full_tech", "__confirm"));
    // Pick 1 lands (the second is armed, so targeting is on).
    view.rerender(fireTreeFor(techShot(state, "scan")), true);
    expect(role("full_tech")).toBe("active");
    expect(card("full_tech").textContent).toContain("1 of 2 fired");
    // Pick 2 lands and the lock closes.
    view.rerender(fireTreeFor(afterBoost(state)), false);
    expect(role("hack")).toBe("active");
  });

  test("a held grapple: the follow-up is the root's first row, and choosing it reaches the host", () => {
    const grappled = grappledWith(state, { attacker: true, size: 0.5 });
    const view = mount(fireTreeFor(grappled));
    const first = card("root").querySelector<HTMLElement>(".tcm-row")!;
    expect(first.dataset.rowId).toBe("grapple_release");
    expect(first.textContent).toContain("Release Grapple");
    expect(first.textContent).toContain("Grappled with Pegasus");
    click(first);
    expect(view.rows).toEqual([{ row: "grapple_release", screen: "root" }]);
    // Released: the row goes and the root is the five groups again.
    view.rerender(fireTreeFor(state));
    expect(card("root").querySelector<HTMLElement>(".tcm-row")!.dataset.rowId).toBe("attack");
  });
});

describe("Boost's form card (opt-in riders)", () => {
  const state = activated(LITTLE_RED_BUS);
  const form = (onBoost: (choices: Record<string, string>) => void, blockReason?: string) => ({
    panels: { boost: createElement(BoostRiderControls, { riders: [FLY_RIDER], blockReason, onBoost }) },
  });

  test("the Boost row opens its card; ticking the rider and BOOST sends it, and the card lands on Maneuver once Boost is used", () => {
    const boosts: Record<string, string>[] = [];
    const view = mount(treeFor(withBoostRider(state)));
    view.rerender(treeFor(withBoostRider(state)), form((c) => boosts.push(c)));
    click(rowIn("root", "maneuver"));
    click(rowIn("maneuver", "boost"));
    expect(role("boost")).toBe("active");
    // Drilling reaches the card, not the host: nothing was taken yet.
    expect(view.rows).toEqual([]);
    const box = card("boost").querySelector<HTMLInputElement>('input[aria-label="Rapid Burst Jump Jet Fly"]')!;
    expect(box.checked).toBe(false);
    click(box);
    click(card("boost").querySelector('[aria-label="fire boost"]')!);
    expect(boosts).toEqual([{ [FLY_RIDER.key]: "true" }]);
    // The Boost resolves: its row turns used and the menu lands on Maneuver.
    view.rerender(treeFor(withBoostRider(afterBoost(state))), form(() => {}));
    expect(role("maneuver")).toBe("active");
  });

  test("left at the default, BOOST sends the authored default; a used Boost's card opens and stays, its BOOST disabled", () => {
    const boosts: Record<string, string>[] = [];
    const view = mount(treeFor(withBoostRider(state)));
    view.rerender(treeFor(withBoostRider(state)), form((c) => boosts.push(c)));
    click(rowIn("root", "maneuver"));
    click(rowIn("maneuver", "boost"));
    click(card("boost").querySelector('[aria-label="fire boost"]')!);
    expect(boosts).toEqual([{ [FLY_RIDER.key]: "false" }]);

    // Always explorable: the card of a Boost already used opens and does not bounce back.
    act(() => root?.unmount());
    host?.remove();
    const used = treeFor(withBoostRider(afterBoost(state)));
    const again = mount(used);
    again.rerender(used, form(() => {}, "Already used this turn"));
    click(rowIn("root", "maneuver"));
    click(rowIn("maneuver", "boost"));
    expect(role("boost")).toBe("active");
    expect(card("boost").querySelector<HTMLButtonElement>('[aria-label="fire boost"]')!.disabled).toBe(true);
    expect(card("boost").textContent).toContain("Already used this turn");
  });
});

describe("a weaponless mech's Skirmish card", () => {
  test("lists the Unarmed strike with its damage line; choosing it reaches the host as a targeted row", () => {
    const view = mount(treeFor(weaponless(activated(LITTLE_RED_BUS))), { kindOf: () => "target" });
    click(rowIn("root", "attack"));
    click(rowIn("attack", "skirmish"));
    expect(role("skirmish")).toBe("active");
    const unarmed = rowIn("skirmish", "unarmed_strike");
    expect(unarmed.getAttribute("aria-disabled")).toBeNull();
    expect(unarmed.textContent).toContain("Unarmed strike");
    expect(unarmed.querySelector(".tcm-sub")!.textContent).toBe("1d6 KIN");
    expect(card("skirmish").querySelectorAll(".tcm-row.is-mount").length).toBe(0);
    click(unarmed);
    expect(view.rows).toEqual([{ row: "unarmed_strike", screen: "skirmish" }]);
  });
});

describe("a live Backswing Cut follow-up", () => {
  test("the re-lit Skirmish row reads FREE, not a diamond; the reserved mount opens the follow-up", () => {
    const view = mount(treeFor(withBackswing(activated(LITTLE_RED_BUS))), { kindOf: () => "target" });
    click(rowIn("root", "attack"));
    const skirmish = rowIn("attack", "skirmish");
    expect(skirmish.classList.contains("is-used")).toBe(false);
    expect(skirmish.querySelector(".tcm-free")!.textContent).toBe("FREE");
    expect(skirmish.querySelectorAll(".tcm-cost-dot").length).toBe(0);
    click(skirmish);
    expect(rowIn("skirmish", "mount:0").getAttribute("aria-disabled")).toBe("true");
    click(rowIn("skirmish", "mount:1"));
    expect(view.rows).toEqual([{ row: "mount:1", screen: "skirmish" }]);
  });
});

describe("a unit without every drill-down", () => {
  test("a tree with no Full Tech or Maneuver screen still renders (the e2e ghost-drag crash)", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const { full_tech: _ft, ...screens } = tree.screens;
    // A unit whose actions lack the Full Tech descriptor builds no `full_tech` screen.
    const partial: CommandMenuTree = { ...tree, screens: screens as CommandMenuTree["screens"] };
    mount(partial);
    expect(document.querySelector(".tcm[role='dialog']")).not.toBeNull();
  });
});

describe("sections (command-menu-sections 2.1, decisions/0186 item 2)", () => {
  /** A card's rows as read top to bottom: `§<heading>` for a section line, `|` for the rule above the Quick and Full rows, else the row's label. */
  const sequence = (id: CommandMenuScreenId) =>
    [...card(id).querySelector(".tcm-rows")!.children].map((el) =>
      el.classList.contains("tcm-section") ? `§${el.textContent}` : el.classList.contains("tcm-section-break") ? "|" : (el.querySelector(".tcm-label")?.textContent ?? ""),
    );

  const rowIdOf = (label: string) => treeFor(activated(LITTLE_RED_BUS)).screens.system.rows.find((r) => r.label === label)!.id;

  test("Mech System: Start of turn over Power Up, Free over Initiative and Overcharge, then a bare rule over the rest", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    expect(sequence("system")).toEqual(["§Start of turn", "Power Up", "§Free", "Initiative", "Overcharge", "|", "Stabilize", "Shut Down", "Boot Up", "Dismount", "Self-Destruct", "Eject"]);
    expect(sequence("equipment")).toEqual(["§Start of turn", "Engage COMP/CON", "Project Shield"]);
    // A group with only Quick and Full rows has no heading at all.
    expect(sequence("attack")).toEqual(["Skirmish", "Barrage", "Ram", "Grapple", "Improvised Attack"]);
    // The heading's term sits in its own span (the combat-glossary seam), and is no row.
    const heading = card("system").querySelector<HTMLElement>(".tcm-section[data-section='start']")!;
    expect(heading.querySelector(".tcm-section-term")!.textContent).toBe("Start of turn");
    expect(heading.classList.contains("tcm-row")).toBe(false);
  });

  test("Starfighter's Use Equipment: its Protocol, then Free over the Flight System", () => {
    mount(treeFor(activated(STARFIGHTER)));
    expect(sequence("equipment")).toEqual(["§Start of turn", "Engage COMP/CON", "§Free", "Type-I Flight System"]);
  });

  test("once the unit has acted, the Start of turn section collapses to one muted line; the Free section stays", () => {
    mount(treeFor(afterBoost(activated(LITTLE_RED_BUS))));
    expect(sequence("system")).toEqual(["§Start of turn: back next turn", "§Free", "Initiative", "Overcharge", "|", "Stabilize", "Shut Down", "Boot Up", "Dismount", "Self-Destruct", "Eject"]);
    expect(sequence("equipment")).toEqual(["§Start of turn: back next turn"]);
    const closed = card("system").querySelector<HTMLElement>(".tcm-section.is-closed")!;
    expect(closed.dataset.section).toBe("start");
    // The greyed Protocol rows are gone with their per-row "Start of turn only".
    expect(card("equipment").querySelector(".tcm-row")).toBeNull();
    for (const g of ["system", "equipment"] as const) expect(card(g).textContent).not.toContain("Start of turn only");
  });

  test("a ready unit reads through the fold: its Protocols stay listed, not collapsed", () => {
    mount(treeFor(placed(LITTLE_RED_BUS)));
    expect(sequence("system").slice(0, 3)).toEqual(["§Start of turn", "Power Up", "§Free"]);
    expect(host!.querySelector(".tcm-section.is-closed")).toBeNull();
  });

  test("keyboard arrows walk rows only, stepping over the headings", () => {
    mount(treeFor(activated(LITTLE_RED_BUS)));
    click(rowIn("root", "system"));
    act(() => rowIn("system", rowIdOf("Power Up")).focus());
    key("ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.rowId).toBe(rowIdOf("Initiative"));
  });

});

describe("mount rows say how many hostiles they reach (2.2)", () => {
  const board = (state: ReturnType<typeof activated>) => withUnits(state, { hostiles: [[2, 0], [4, 0], [9, 0], [14, 0], [40, 0]] });
  const reachLine = (screen: CommandMenuScreenId, id: string) => rowIn(screen, id).querySelector<HTMLElement>(".tcm-sub.is-reach");

  test("N in reach, or a muted none in reach, on the Skirmish and Barrage cards", () => {
    mount(treeFor(board(activated(LITTLE_RED_BUS))));
    for (const s of ["skirmish", "barrage"] as const) {
      expect(reachLine(s, "mount:0")!.textContent).toBe("2 in reach");
      expect(reachLine(s, "mount:0")!.classList.contains("is-none")).toBe(false);
      expect(reachLine(s, "mount:1")!.textContent).toBe("none in reach");
      expect(reachLine(s, "mount:1")!.classList.contains("is-none")).toBe(true);
      expect(reachLine(s, "mount:2")!.textContent).toBe("4 in reach");
    }
  });

  test("a blocked mount shows its reason instead", () => {
    const state = placed(LITTLE_RED_BUS);
    const amrKey = state.combatants["m"]!.base.mounts![2]!.slots[0]!.weaponInstanceId;
    mount(treeFor(board(activated(LITTLE_RED_BUS, { [loadedResourceKey(amrKey)]: 0 }))));
    expect(reachLine("skirmish", "mount:2")).toBeNull();
    expect(rowIn("skirmish", "mount:2").querySelector(".tcm-sub")!.textContent).toBe("Unloaded · Stabilize to reload");
    expect(reachLine("skirmish", "mount:0")!.textContent).toBe("2 in reach");
  });
});

describe("Esc steps the menu back one screen (decisions/0189 point 3)", () => {
  const state = activated(LITTLE_RED_BUS);
  /** One Esc through the registry; the layer it dismissed, or `null` when it fell through to the floor. */
  const escPress = (esc: EscLayers): string | null => {
    const hit: { layer: string | null } = { layer: null };
    act(() => {
      hit.layer = esc.dismissTop()?.layer ?? null;
    });
    return hit.layer;
  };

  test("from a drill-down, Esc goes to the parent screen, then the root, then falls through", () => {
    const esc = escRegistry();
    mount(treeFor(state), { esc });
    click(rowIn("root", "attack"));
    click(rowIn("attack", "skirmish"));
    expect(escPress(esc)).toBe("menuScreen");
    expect(role("attack")).toBe("active");
    expect(escPress(esc)).toBe("menuScreen");
    expect(role("root")).toBe("active");
    expect(escPress(esc)).toBeNull(); // the root holds no entry: the floor hides the menu
  });

  test("Esc on the fire card before the first shot is BACK's local cancel", () => {
    const esc = escRegistry();
    const base = fireTreeFor(state);
    const view = mount(base, { esc });
    view.rerender(fireTreeFor(state, { action: "barrage", mounts: ["mount:0", "mount:1"] }));
    expect(role("fire")).toBe("active");
    expect(escPress(esc)).toBe("menuScreen");
    expect(view.exits).toEqual(["cancel"]);
    expect(role("barrage")).toBe("active");
  });

  test("a back-locked fire card counts as the root: Esc falls through and the lock stays open", () => {
    const esc = escRegistry();
    const k = treeFor(state).screens.skirmish.rows.find((r) => r.id === "mount:0")!.weapons![0]!.key;
    const view = mount(fireTreeFor(shot(state, { action: "skirmish", weapon: k, mounts: ["mount:0"] })), { esc });
    expect(role("fire")).toBe("active");
    expect(escPress(esc)).toBeNull();
    expect(role("fire")).toBe("active");
    expect(view.exits).toEqual([]);
  });

  test("a live Full Tech card counts as the root", () => {
    const esc = escRegistry();
    mount(fireTreeFor(techShot(state, "scan")), { esc, kindOf: () => "target" });
    expect(role("full_tech")).toBe("active");
    expect(escPress(esc)).toBeNull();
  });
});

describe("an NPC's row states (npc-command-menu)", () => {
  test("a charged Recharge row carries its `5+` chip, a discharged one only its reason; a ranged-or-melee weapon states its mode", () => {
    const tree = treeFor(activated(LITTLE_RED_BUS));
    const [first, second] = tree.screens.equipment.rows;
    const skirmish = tree.screens.skirmish.rows[0]!;
    const withStates: CommandMenuTree = {
      ...tree,
      screens: {
        ...tree.screens,
        equipment: {
          ...tree.screens.equipment,
          rows: [
            { ...first!, recharge: { on: 5, charged: true } },
            { ...second!, available: false, reason: "Discharged · recharges on a 6+", recharge: { on: 6, charged: false } },
          ],
        },
        skirmish: { ...tree.screens.skirmish, rows: [{ ...skirmish, weapons: [{ ...skirmish.weapons![0]!, mode: "Melee this turn" }] }] },
      },
    };
    mount(withStates);
    expect(rowIn("equipment", first!.id).querySelector(".tcm-recharge")?.textContent).toBe("5+");
    expect(rowIn("equipment", second!.id).querySelector(".tcm-recharge")).toBeNull();
    expect(rowIn("equipment", second!.id).querySelector(".tcm-sub")?.textContent).toBe("Discharged · recharges on a 6+");
    expect(rowIn("skirmish", skirmish.id).querySelector(".tcm-wmode")?.textContent).toBe("Melee this turn");
  });
});
