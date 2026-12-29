/**
 * The PILOT and MECH pages and SQUAD render the unit sheet's BUILD posture (`decisions/0206`), and
 * who gets which capability is decided by the host, never threaded as a flag:
 *
 *   1. MECH with no mech in the path opens the pilot's ACTIVE mech, not the hangar or the first mech,
 *      and offers `HANGAR · N MECHS`; a mech that is not the active one carries MAKE ACTIVE.
 *   2. A pilot with no mech lands on the hangar. The hangar lists every mech (ACTIVE marked, MAKE
 *      ACTIVE on the others, DELETE behind a confirm) and ＋ NEW MECH (`decisions/0206` point 3).
 *   3. MECH's VIEW mounts the sheet with none of EDIT's write controls, the owner's NOTES textarea
 *      being the one writable control; EDIT is the same sheet with them (`MechSheetEdit.render.test.tsx`
 *      pins each control's command).
 *   4. The owner's PILOT page carries NOTES and the roll buttons; the GM's view of the same pilot
 *      carries neither (both may EDIT); SQUAD (another player's view) carries no EDIT, no NOTES
 *      writer, no roll button and no stepper.
 *   5. SQUAD (`decisions/0205` point 3, F3/F4): a tab per lancer over a board of cards; a teammate
 *      opens as two columns, the pilot left and the ACTIVE mech right, with a mech switcher only
 *      when the pilot has more than one; only pilots owned by a player slot appear, and a deep link
 *      to any other pilot shows the board.
 *   6. The owner's PILOT and MECH roll buttons roll in place (`dice-rework` 3.1): a press posts the
 *      flat `/roll` through the shell's shared flat roll, no DICE page involved.
 *
 * Every absence is paired with the same mount's positive control (the sheet rendered, the name is
 * there), so none is a hollow negative.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `GmSlots.flow.test.tsx`'s header for why (`frontend/src/domRealmContainment.pin.test.ts` enforces it).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import type { PilotData, RosterCommand, RosterUndoState } from "@lancer-vtt/domain";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { LocalRosterController } from "../../lib/roster/localRosterController";
import type { UseRoster } from "../../lib/roster/useRemoteRoster";
import type { GameSession } from "../../lib/game/useGameSession";
import type { SheetPageHost } from "./SheetPages";

// Deferred: `react-dom` feature-detects `window` at module-load time.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CompendiumProvider } = await import("../../lib/CompendiumProvider");
const { GameSessionContext } = await import("../../lib/game/GameSessionProvider");
const { MechPage, PilotPage } = await import("./SheetPages");
const { SquadApp } = await import("./SquadApp");
const { useFlatRoll } = await import("./shell/railDice");

const compendium: Compendium = loadCoreCompendium();
const OWNER = "alice";
/** Every `postChat` the fake session received: the in-place rolls' witness. */
let posted: string[] = [];
const NO_UNDO: RosterUndoState = { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null };

function session(actorId: string, role: "gm" | "player"): GameSession {
  return {
    status: "authenticated",
    reclaiming: false,
    linkDown: false,
    linkStale: false,
    reconnect: () => {},
    slotList: null,
    actorId,
    selectedPilotId: null,
    token: "tok",
    role,
    hostKey: null,
    viewState: null,
    slots: [],
    playerBanner: null,
    tableScene: { kind: "narrative" },
    activeEncounterId: null,
    backdrop: null,
    passwordSet: false,
    savedRulings: [],
    saveRuling: () => true,
    deleteSavedRuling: () => true,
    rejectReason: null,
    kickReason: null,
    feed: [],
    feedBaselineTs: 0,
    decisions: {},
    dismissDecision: () => {},
    postChat: (text) => {
      posted.push(text);
      return true;
    },
    selectPilot: () => {},
    deselectPilot: () => {},
    joinSlot: () => {},
    joinAsGm: () => {},
    setTableScene: () => true,
    setBackdrop: () => true,
    defineSlot: () => null,
    setSlotRole: () => true,
    removeSlot: () => true,
    setRoomPassword: () => true,
    sendFx: () => true,
    setView: () => true,
    forget: () => {},
  };
}

/**
 * Two Everests built through the real reducer, the SECOND one made active, so "opens the first
 * mech" and "opens the active mech" disagree. `mechs: 0` builds a pilot with none.
 */
function build(mechs: 0 | 2): { roster: UseRoster; pilot: PilotData; dispatched: RosterCommand[] } {
  const c = new LocalRosterController(compendium, OWNER);
  const apply = (cmd: RosterCommand) => {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${cmd.type}: ${res.error}`);
  };
  apply({ type: "create_pilot", actorId: OWNER, pilotId: "p1", callsign: "ROOK", name: "Ada Rook", owner: OWNER });
  apply({ type: "set_level", actorId: OWNER, pilotId: "p1", level: 2 });
  apply({ type: "set_skill_trigger", actorId: OWNER, pilotId: "p1", skillId: "sk_assault", rank: 1 });
  if (mechs === 2) {
    for (const [id, name] of [["m1", "First Light"], ["m2", "Second Wind"]] as const) {
      apply({ type: "create_mech", actorId: OWNER, pilotId: "p1", mechId: id, loadoutId: `l-${id}`, name });
      apply({ type: "select_frame", actorId: OWNER, pilotId: "p1", mechId: id, frameId: "mf_standard_pattern_i_everest" });
    }
    apply({ type: "equip_system", actorId: OWNER, pilotId: "p1", mechId: "m2", loadoutId: "l-m2", systemId: "ms_custom_paint_job" });
    apply({ type: "set_active_mech", actorId: OWNER, pilotId: "p1", mechId: "m2" });
  }
  const snap = c.getSnapshot();
  const dispatched: RosterCommand[] = [];
  const roster: UseRoster = {
    loading: false,
    state: snap.state,
    computed: c.computeAll(),
    dispatch: (cmd) => {
      dispatched.push(cmd);
      return { ok: true, value: undefined };
    },
    undo: () => false,
    redo: () => false,
    undoState: () => NO_UNDO,
  };
  return { roster, pilot: snap.state.pilots["p1"] as PilotData, dispatched };
}

const host = (roster: UseRoster): SheetPageHost => ({ roster, slotName: () => "Alice", onOpenInCompendium: () => {}, rolls: { load: () => {}, roll: () => true } });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(node: ReactNode, as: { actorId: string; role: "gm" | "player" } = { actorId: OWNER, role: "player" }) {
  await act(async () => {
    root.render(
      <GameSessionContext.Provider value={session(as.actorId, as.role)}>
        <CompendiumProvider>{node}</CompendiumProvider>
      </GameSessionContext.Provider>,
    );
  });
  // The compendium provider's IDB/world-pack settle lands one more update.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const sheetName = () => container.querySelector(".unit-sheet-name")?.textContent;
const editButtons = () => [...container.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "EDIT");
const rollButtons = () => container.querySelectorAll(".unit-sheet-stat-roll");
const steppers = () => [...container.querySelectorAll("[aria-label]")].filter((el) => /^(increment|decrement) /i.test(el.getAttribute("aria-label") ?? ""));
const writerLabels = /^(unequip |detach mod|uninstall |Add system|Mech name|Upload mech portrait image)/i;

type Opened = { mechId: string | undefined; mode?: string }[];

function mechPage(
  { roster, pilot, opened = [], created = [] }: { roster: UseRoster; pilot: PilotData; opened?: Opened; created?: number[] },
  mechId: string | undefined,
  mode: "view" | "edit" | "hangar" = "view",
) {
  return (
    <MechPage
      host={host(roster)}
      pilot={pilot}
      mechId={mechId}
      mode={mode}
      onOpenMech={(id, m) => opened.push({ mechId: id, mode: m })}
      onCreateMech={() => created.push(1)}
    />
  );
}

const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

describe("MECH page", () => {
  test("with no mech in the path it opens the ACTIVE mech (the second), on the BUILD sheet", async () => {
    const { roster, pilot } = build(2);
    await render(mechPage({ roster, pilot }, undefined));
    expect(container.querySelector(".unit-sheet-build.is-mech")).not.toBeNull();
    expect(sheetName()).toBe("Second Wind");
    expect(container.querySelector(".unit-sheet-badge")?.textContent).toBe("ACTIVE");
    // The active mech carries no MAKE ACTIVE band; the picker is one button away, not on the page.
    expect(container.querySelector(".unit-sheet-notactive")).toBeNull();
    expect(container.querySelector(".hangar")).toBeNull();
    const opened: Opened = [];
    await render(mechPage({ roster, pilot, opened }, undefined));
    act(() => button("HANGAR · 2 MECHS")!.click());
    expect(opened).toEqual([{ mechId: "m2", mode: "hangar" }]);
  });

  test("a named mech that is not the active one opens with NOT YOUR ACTIVE MECH · MAKE ACTIVE", async () => {
    const { roster, pilot, dispatched } = build(2);
    await render(mechPage({ roster, pilot }, "m1"));
    expect(sheetName()).toBe("First Light");
    expect(container.querySelector(".unit-sheet-badge")).toBeNull();
    expect(container.querySelector(".unit-sheet-notactive")?.textContent).toContain("NOT YOUR ACTIVE MECH");
    act(() => button("MAKE ACTIVE")!.click());
    expect(dispatched).toEqual([{ type: "set_active_mech", actorId: OWNER, pilotId: "p1", mechId: "m1" }]);
  });

  test("a pilot with no mech lands on the hangar: ＋ NEW MECH and no sheet", async () => {
    const { roster, pilot } = build(0);
    const created: number[] = [];
    await render(mechPage({ roster, pilot, created }, undefined));
    expect(container.querySelector(".hangar")).not.toBeNull();
    expect(container.querySelector(".unit-sheet")).toBeNull();
    expect(container.querySelectorAll(".hangar-tile[data-mech]")).toHaveLength(0);
    act(() => (container.querySelector(".hangar-new") as HTMLButtonElement).click());
    expect(created).toHaveLength(1);
  });

  test("the hangar: a tile per mech, ACTIVE marked, MAKE ACTIVE on the other, DELETE behind a confirm, Back to the mech", async () => {
    const { roster, pilot, dispatched } = build(2);
    const opened: Opened = [];
    await render(mechPage({ roster, pilot, opened }, "m1", "hangar"));
    const tiles = [...container.querySelectorAll(".hangar-tile[data-mech]")];
    expect(tiles.map((t) => t.getAttribute("data-mech"))).toEqual(["m1", "m2"]);
    expect(tiles[1]!.querySelector(".hangar-badge")?.textContent).toBe("ACTIVE");
    expect(tiles[0]!.querySelector(".hangar-badge")).toBeNull();
    expect(tiles.map((t) => [...t.querySelectorAll("button")].some((b) => b.textContent === "MAKE ACTIVE"))).toEqual([true, false]);

    act(() => (tiles[0]!.querySelector('button[aria-label="Delete First Light"]') as HTMLButtonElement).click());
    expect(dispatched).toHaveLength(0);
    act(() => button("CONFIRM DELETE")!.click());
    expect(dispatched).toEqual([{ type: "delete_mech", actorId: OWNER, pilotId: "p1", mechId: "m1" }]);

    act(() => (tiles[1]!.querySelector(".hangar-open") as HTMLButtonElement).click());
    act(() => button("◂ FIRST LIGHT")!.click());
    expect(opened).toEqual([{ mechId: "m2", mode: undefined }, { mechId: "m1", mode: undefined }]);
  });

  test("VIEW has none of EDIT's write controls; EDIT mounts them on the same sheet", async () => {
    const { roster, pilot } = build(2);
    await render(mechPage({ roster, pilot }, "m2"));
    expect(container.textContent).toContain("Custom Paint Job");
    const offenders = [...container.querySelectorAll("[aria-label]")].filter((el) => writerLabels.test(el.getAttribute("aria-label") ?? ""));
    expect(offenders).toHaveLength(0);
    expect(container.querySelectorAll("input")).toHaveLength(0);
    // The owner's NOTES is the one writable control, and EDIT is offered.
    expect(container.querySelector('textarea[aria-label="Mech notes"]')).not.toBeNull();
    expect(editButtons()).toHaveLength(1);

    await render(mechPage({ roster, pilot }, "m2", "edit"));
    expect(container.querySelector('[aria-label="Add system"]')).not.toBeNull();
    expect(container.querySelector(".unit-sheet-build.is-mech")).not.toBeNull();
  });
});

describe("PILOT page and SQUAD: who gets NOTES, rolls and EDIT", () => {
  test("the owner's page: the NOTES writer, roll buttons (GRIT, HASE, the trigger) and EDIT", async () => {
    const { roster, pilot } = build(2);
    await render(<PilotPage host={host(roster)} pilot={pilot} mode="view" onMode={() => {}} onOpenMech={() => {}} />);
    expect(container.querySelector(".unit-sheet-build.is-pilot")).not.toBeNull();
    expect(container.querySelector('textarea[aria-label="Pilot notes"]')).not.toBeNull();
    expect(rollButtons().length).toBe(6);
    expect(editButtons()).toHaveLength(1);
  });

  test("the GM's view of the same pilot: EDIT, but no NOTES writer and no roll buttons", async () => {
    const { roster, pilot } = build(2);
    await render(<PilotPage host={host(roster)} pilot={pilot} mode="view" onMode={() => {}} onOpenMech={() => {}} />, { actorId: "gm", role: "gm" });
    expect(sheetName()).toBe("Ada Rook");
    expect(editButtons()).toHaveLength(1);
    expect(container.querySelector("textarea")).toBeNull();
    expect(rollButtons()).toHaveLength(0);
  });

  test("SQUAD (another player's view): the sheet with no EDIT, no writer, no roll button, no stepper", async () => {
    const { roster, pilot } = build(2);
    await render(
      <div className="unit-sheet-host">
        <SquadApp roster={roster} playerSlotIds={new Set([OWNER])} viewedPilotId={pilot.id} slotName={() => "Alice"} onSelect={() => {}} onOpenInCompendium={() => {}} />
      </div>,
      { actorId: "bob", role: "player" },
    );
    expect(sheetName()).toBe("Ada Rook");
    expect(container.textContent).toContain("Assault");
    expect(editButtons()).toHaveLength(0);
    expect([...container.querySelectorAll("button")].filter((b) => b.textContent?.startsWith("HANGAR"))).toHaveLength(0);
    expect(container.querySelector("textarea")).toBeNull();
    expect(rollButtons()).toHaveLength(0);
    expect(steppers()).toHaveLength(0);
  });
});

/**
 * SQUAD's roster: Alice's ROOK (two Everests, the second active, from {@link build}), Bob's WREN
 * (one mech) and Bob's ZERO (none), plus two pilots that are not lancers: AURELIO (no owner, the
 * GM's NPC) and TESTER (owned by the GM's slot).
 */
function squad(): UseRoster {
  const { roster } = build(2);
  const c = new LocalRosterController(compendium, OWNER);
  const apply = (cmd: RosterCommand) => {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${cmd.type}: ${res.error}`);
  };
  apply({ type: "create_pilot", actorId: "bob", pilotId: "p2", callsign: "WREN", name: "Bea Wren", owner: "bob" });
  apply({ type: "create_mech", actorId: "bob", pilotId: "p2", mechId: "m3", loadoutId: "l-m3", name: "Only Child" });
  apply({ type: "select_frame", actorId: "bob", pilotId: "p2", mechId: "m3", frameId: "mf_standard_pattern_i_everest" });
  apply({ type: "create_pilot", actorId: "bob", pilotId: "p3", callsign: "ZERO", name: "", owner: "bob" });
  apply({ type: "create_pilot", actorId: "gm", pilotId: "p4", callsign: "AURELIO", name: "Principe Aurelio", owner: null });
  apply({ type: "create_pilot", actorId: "gm", pilotId: "p5", callsign: "TESTER", name: "", owner: "gm" });
  const extra = c.getSnapshot().state;
  const extraComputed = c.computeAll();
  return {
    ...roster,
    state: { ...roster.state!, pilots: { ...roster.state!.pilots, ...extra.pilots } },
    computed: { ...roster.computed, ...extraComputed },
  };
}

const PLAYERS = new Set([OWNER, "bob"]);

function squadApp(roster: UseRoster, viewedPilotId: string | undefined, selected: (string | undefined)[] = []) {
  return (
    <div className="unit-sheet-host">
      <SquadApp roster={roster} playerSlotIds={PLAYERS} viewedPilotId={viewedPilotId} slotName={(id) => (id === "bob" ? "Bob" : "Alice")} onSelect={(id) => selected.push(id)} onOpenInCompendium={() => {}} />
    </div>
  );
}

const tabs = () => [...container.querySelectorAll('[role="tab"]')];
const tabLabel = (t: Element) => t.querySelector(".squad-tab-callsign")?.textContent ?? t.textContent;
const selectedTabs = () => tabs().filter((t) => t.getAttribute("aria-selected") === "true").map(tabLabel);
const column = (which: "pilot" | "mech") => container.querySelector(`.squad-col--${which}`);
const mechChips = () => [...container.querySelectorAll(".squad-mech-chip")];

describe("SQUAD: tabs, the board, two columns, the mech switcher", () => {
  test("nothing open: the SQUAD tab is selected over a tab and a card per lancer, by callsign", async () => {
    const selected: (string | undefined)[] = [];
    await render(squadApp(squad(), undefined, selected), { actorId: "bob", role: "player" });
    expect(tabs().map(tabLabel)).toEqual(["SQUAD · 3 PILOTS", "ROOK", "WREN", "ZERO"]);
    expect(selectedTabs()).toEqual(["SQUAD · 3 PILOTS"]);
    const cards = [...container.querySelectorAll(".squad-card")];
    expect(cards.map((c) => c.getAttribute("data-pilot"))).toEqual(["p1", "p2", "p3"]);
    // ROOK's card names the ACTIVE mech, not the first.
    expect(cards[0]!.textContent).toContain("Second Wind");
    expect(container.querySelector(".unit-sheet")).toBeNull();
    act(() => (cards[1] as HTMLButtonElement).click());
    act(() => (tabs()[3] as HTMLButtonElement).click());
    expect(selected).toEqual(["p2", "p3"]);
  });

  test("a teammate open: the pilot sheet left, the ACTIVE mech right, a switcher for two mechs", async () => {
    const selected: (string | undefined)[] = [];
    await render(squadApp(squad(), "p1", selected), { actorId: "bob", role: "player" });
    expect(selectedTabs()).toEqual(["ROOK"]);
    expect(column("pilot")?.querySelector(".unit-sheet-build.is-pilot .unit-sheet-name")?.textContent).toBe("Ada Rook");
    expect(column("mech")?.querySelector(".unit-sheet-build.is-mech .unit-sheet-name")?.textContent).toBe("Second Wind");
    expect(container.querySelector(".squad-board")).toBeNull();

    expect(mechChips().map((c) => [c.textContent, c.getAttribute("aria-pressed")])).toEqual([
      ["First Light", "false"],
      ["Second Wind", "true"],
    ]);
    act(() => (mechChips()[0] as HTMLButtonElement).click());
    expect(column("mech")?.querySelector(".unit-sheet-name")?.textContent).toBe("First Light");
    expect(mechChips().map((c) => c.getAttribute("aria-pressed"))).toEqual(["true", "false"]);

    act(() => (tabs()[0] as HTMLButtonElement).click());
    expect(selected).toEqual([undefined]);
  });

  test("one mech: no switcher; no mech: the mech column says so", async () => {
    const roster = squad();
    await render(squadApp(roster, "p2"), { actorId: "alice", role: "player" });
    expect(column("mech")?.querySelector(".unit-sheet-name")?.textContent).toBe("Only Child");
    expect(mechChips()).toHaveLength(0);

    await render(squadApp(roster, "p3"), { actorId: "alice", role: "player" });
    expect(column("pilot")?.querySelector(".unit-sheet-build.is-pilot")).not.toBeNull();
    expect(column("mech")?.querySelector(".unit-sheet")).toBeNull();
    expect(column("mech")?.textContent).toContain("NO MECH ON FILE");
  });

  test("F4: only player-owned pilots; a deep link to the GM's NPC or the GM's own pilot shows the board", async () => {
    const roster = squad();
    for (const id of ["p4", "p5"]) {
      await render(squadApp(roster, id), { actorId: "alice", role: "player" });
      // Positive control: the board rendered, with the lancers on it.
      expect(container.querySelectorAll(".squad-card")).toHaveLength(3);
      expect(container.querySelector(".unit-sheet")).toBeNull();
      expect(container.textContent).not.toContain("AURELIO");
      expect(container.textContent).not.toContain("TESTER");
    }
  });
});

describe("rolling in place from the home sheets (dice-rework 3.1)", () => {
  /** The shell's own wiring: the host's `rolls.roll` is the real shared flat roll. */
  function WithRealRolls({ page }: { page: (rolls: SheetPageHost["rolls"]) => ReactNode }) {
    const roll = useFlatRoll();
    return <>{page({ load: () => {}, roll })}</>;
  }
  const rollBtn = (label: string) => {
    const btn = container.querySelector(`button[aria-label="roll ${label}"]`) as HTMLButtonElement | null;
    if (!btn) throw new Error(`roll ${label} not found`);
    return btn;
  };

  beforeEach(() => {
    posted = [];
  });

  test("PILOT: a trigger, GRIT and a HASE cell each post their flat roll", async () => {
    const { roster, pilot } = build(0);
    await render(
      <WithRealRolls page={(rolls) => <PilotPage host={{ ...host(roster), rolls }} pilot={pilot} mode="view" onMode={() => {}} onOpenMech={() => {}} />} />,
    );
    act(() => rollBtn("Assault").click());
    act(() => rollBtn("GRIT").click());
    act(() => rollBtn("HULL").click());
    // Assault rank 1 is +2; GRIT at level 2 is +1; HULL is a real +0.
    expect(posted).toEqual(["/roll 1d20+2 # Assault", "/roll 1d20+1 # GRIT", "/roll 1d20 # HULL"]);
  });

  test("MECH: a HASE cell posts its flat roll", async () => {
    const { roster, pilot } = build(2);
    await render(<WithRealRolls page={(rolls) => mechPageWith({ ...host(roster), rolls }, pilot)} />);
    expect(sheetName()).toBe("Second Wind");
    act(() => rollBtn("SYSTEMS").click());
    expect(posted).toEqual(["/roll 1d20 # SYSTEMS"]);
  });

  function mechPageWith(h: SheetPageHost, pilot: PilotData) {
    return <MechPage host={h} pilot={pilot} mechId={undefined} mode="view" onOpenMech={() => {}} onCreateMech={() => {}} />;
  }
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
