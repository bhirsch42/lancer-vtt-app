/**
 * The PILOT sheet's EDIT mode (`decisions/0206` point 4, `PilotSheetEdit.tsx`): each control on the
 * sheet dispatches the roster command the desktop editor did, and nothing else; the build line and
 * the section flags read `buildSignals`; a rank gained since EDIT turned on wears `is-gained`; a
 * host that passes `edit={null}` gets no EDIT switch and no edit control.
 *
 * The page is `PilotPage` (the real host) over a pilot built through the real reducer: LL3, Assault
 * I, Ace I, Caliban I, Mount Retrofitting, a Light Hardsuit and the Celebrity origin, with Hull 1.
 * Dispatch is captured, not applied: these pins are about which command a control sends.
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

// Deferred: `react-dom` feature-detects `window` at module-load time.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CompendiumProvider } = await import("../../lib/CompendiumProvider");
const { GameSessionContext } = await import("../../lib/game/GameSessionProvider");
const { PilotPage } = await import("./SheetPages");
const { PilotBuildSheet } = await import("./PilotBuildSheet");

const compendium: Compendium = loadCoreCompendium();
const OWNER = "alice";
const P = { actorId: OWNER, pilotId: "p1" };

function session(actorId: string, role: "gm" | "player"): GameSession {
  return {
    status: "authenticated", reclaiming: false, linkDown: false, linkStale: false, reconnect: () => {}, slotList: null, actorId,
    selectedPilotId: null, token: "tok", role, hostKey: null, viewState: null, slots: [], playerBanner: null, tableScene: { kind: "narrative" },
    activeEncounterId: null, backdrop: null, passwordSet: false, savedRulings: [], saveRuling: () => true, deleteSavedRuling: () => true,
    rejectReason: null, kickReason: null, feed: [], feedBaselineTs: 0, decisions: {}, dismissDecision: () => {}, postChat: () => true,
    selectPilot: () => {}, deselectPilot: () => {}, joinSlot: () => {}, joinAsGm: () => {}, setTableScene: () => true, setBackdrop: () => true,
    defineSlot: () => null, setSlotRole: () => true, removeSlot: () => true, setRoomPassword: () => true, sendFx: () => true,
    setView: () => true, forget: () => {},
  };
}

type Built = { roster: UseRoster; pilot: PilotData; dispatched: RosterCommand[]; undone: string[]; redone: string[] };

function build(extra: RosterCommand[] = []): Built {
  const c = new LocalRosterController(compendium, OWNER);
  const apply = (cmd: RosterCommand) => {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${cmd.type}: ${res.error}`);
  };
  apply({ type: "create_pilot", ...P, callsign: "ROOK", name: "Ada Rook", owner: OWNER });
  apply({ type: "create_pilot", actorId: OWNER, pilotId: "p2", callsign: "WREN", name: "Wren Ito", owner: OWNER });
  apply({ type: "set_level", ...P, level: 3 });
  apply({ type: "set_mech_skill", ...P, skill: "hull", value: 1 });
  apply({ type: "set_skill_trigger", ...P, skillId: "sk_assault", rank: 1 });
  apply({ type: "set_talent_rank", ...P, talentId: "t_ace", rank: 1 });
  apply({ type: "set_license_rank", ...P, licenseId: "caliban", rank: 1 });
  apply({ type: "set_core_bonus", ...P, bonusId: "cb_mount_retrofitting", taken: true });
  apply({ type: "add_pilot_gear", ...P, gearId: "pg_light_hardsuit" });
  apply({ type: "set_pilot_background", ...P, name: "Celebrity", ref: { id: "pbg_celebrity", packId: compendium.getOwned("background", "pbg_celebrity")!.packId } });
  extra.forEach(apply);
  const snap = c.getSnapshot();
  const dispatched: RosterCommand[] = [];
  const undone: string[] = [];
  const redone: string[] = [];
  const undoState: RosterUndoState = { canUndo: true, canRedo: true, undoLabel: null, redoLabel: null };
  const roster: UseRoster = {
    loading: false,
    state: snap.state,
    computed: c.computeAll(),
    dispatch: (cmd) => {
      dispatched.push(cmd);
      return { ok: true, value: undefined };
    },
    undo: (scope) => (undone.push(scope ?? ""), true),
    redo: (scope) => (redone.push(scope ?? ""), true),
    undoState: () => undoState,
  };
  return { roster, pilot: snap.state.pilots["p1"] as PilotData, dispatched, undone, redone };
}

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
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function page(b: Built, mode: "view" | "edit", modes: string[] = []) {
  return (
    <PilotPage
      host={{ roster: b.roster, slotName: () => "Alice", onOpenInCompendium: () => {}, rolls: { load: () => {}, roll: () => true } }}
      pilot={b.pilot}
      mode={mode}
      onMode={(m) => modes.push(m)}
      onOpenMech={() => {}}
    />
  );
}

const byText = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
const byLabel = (label: string) => container.querySelector(`[aria-label="${label}"]`) as HTMLElement | null;
const group = (title: string) => container.querySelector(`section[aria-label="${title}"]`) as HTMLElement;
const click = (el: Element | null | undefined) => {
  if (!el) throw new Error("control not found");
  act(() => (el as HTMLElement).click());
};
function pickInExplorer(name: string) {
  const item = [...container.querySelectorAll(".be-exp-item")].find((i) => i.querySelector(".be-exp-itemname")?.textContent?.includes(name));
  click(item);
  click(container.querySelector(".be-exp-footer button"));
}
function type(el: HTMLElement | null, value: string) {
  if (!el) throw new Error("field not found");
  act(() => {
    el.focus();
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => el.blur());
}
/** Every control EDIT mounts: none may exist on a read-only sheet. */
const EDIT_CONTROL = /^(EDIT|EDITING|UNDO|REDO|DONE|CHANGE ORIGIN|MAKE CUSTOM|CHOOSE ORIGIN|ROLL ORIGIN)$|^(increment |decrement |remove |Add |Callsign|Name$|Bondmate|Custom background|Upload pilot profile image)/;
const editControls = () =>
  [...container.querySelectorAll("button, input, select, textarea")].filter((el) => EDIT_CONTROL.test(el.getAttribute("aria-label") ?? "") || (el.tagName === "BUTTON" && EDIT_CONTROL.test(el.textContent?.trim() ?? "")));

describe("PILOT sheet EDIT switch", () => {
  test("VIEW: an EDIT switch and no edit control; EDIT turns it on", async () => {
    const b = build();
    const modes: string[] = [];
    await render(page(b, "view", modes));
    expect(container.textContent).toContain("Assault");
    expect(editControls().map((e) => e.textContent?.trim())).toEqual(["EDIT"]);
    click(byText("EDIT"));
    expect(modes).toEqual(["edit"]);
  });

  test("EDIT: the red bar; UNDO / REDO walk the pilot's scope; DONE leaves EDIT", async () => {
    const b = build();
    const modes: string[] = [];
    await render(page(b, "edit", modes));
    expect(container.querySelector(".unit-sheet-build.is-pilot .unit-sheet-editbar")).not.toBeNull();
    click(byText("UNDO"));
    click(byText("REDO"));
    click(byText("DONE"));
    expect(b.undone).toEqual(["pilot:p1"]);
    expect(b.redone).toEqual(["pilot:p1"]);
    expect(modes).toEqual(["view"]);
    expect(b.dispatched).toEqual([]);
  });
});

describe("PILOT sheet EDIT controls dispatch the roster's own commands", () => {
  test("identity: callsign and name commit set_pilot_text on blur; LICENSE LEVEL steps set_level", async () => {
    const b = build();
    await render(page(b, "edit"));
    type(byLabel("Callsign") as HTMLInputElement, "CROW");
    type(byLabel("Name") as HTMLInputElement, "Ada Crow");
    click(byLabel("increment License Level"));
    expect(b.dispatched).toEqual([
      { type: "set_pilot_text", ...P, field: "callsign", value: "CROW" },
      { type: "set_pilot_text", ...P, field: "name", value: "Ada Crow" },
      { type: "set_level", ...P, level: 4 },
    ]);
  });

  test("HASE −/+ sends set_mech_skill (pick (j): HASE edits on the PILOT sheet)", async () => {
    const b = build();
    await render(page(b, "edit"));
    click(byLabel("increment Agility"));
    click(byLabel("decrement Hull"));
    expect(b.dispatched).toEqual([
      { type: "set_mech_skill", ...P, skill: "agi", value: 1 },
      { type: "set_mech_skill", ...P, skill: "hull", value: 0 },
    ]);
  });

  test("skill triggers: + steps the rank, ✕ removes, ＋ ADD TRIGGER adds at rank I", async () => {
    const b = build();
    await render(page(b, "edit"));
    click(byLabel("increment Assault"));
    click(byLabel("remove Assault"));
    click(byLabel("Add skill trigger"));
    pickInExplorer("Blow Something Up");
    expect(b.dispatched).toEqual([
      { type: "set_skill_trigger", ...P, skillId: "sk_assault", rank: 2 },
      { type: "set_skill_trigger", ...P, skillId: "sk_assault", rank: 0 },
      { type: "set_skill_trigger", ...P, skillId: "sk_blow_something_up", rank: 1 },
    ]);
  });

  test("talents and licenses: + steps, ✕ removes, ＋ ADD adds at rank I", async () => {
    const b = build();
    await render(page(b, "edit"));
    click(byLabel("increment Ace"));
    click(byLabel("remove Ace"));
    click(byLabel("Add talent"));
    pickInExplorer("Brawler");
    click(byLabel("increment Caliban"));
    click(byLabel("remove Caliban"));
    click(byLabel("Add license"));
    pickInExplorer("Atlas");
    expect(b.dispatched).toEqual([
      { type: "set_talent_rank", ...P, talentId: "t_ace", rank: 2 },
      { type: "set_talent_rank", ...P, talentId: "t_ace", rank: 0 },
      { type: "set_talent_rank", ...P, talentId: "t_brawler", rank: 1 },
      { type: "set_license_rank", ...P, licenseId: "caliban", rank: 2 },
      { type: "set_license_rank", ...P, licenseId: "caliban", rank: 0 },
      { type: "set_license_rank", ...P, licenseId: "atlas", rank: 1 },
    ]);
  });

  test("core bonuses and pilot gear: ✕ removes; ＋ ADD is disabled at the budget or limit, and adds below it", async () => {
    const b = build();
    await render(page(b, "edit"));
    expect((byLabel("Add core bonus") as HTMLButtonElement).disabled).toBe(true); // LL3: one bonus, taken
    expect((byLabel("Add armor") as HTMLButtonElement).disabled).toBe(true); // one armor, carried
    expect(group("armor").textContent).toContain("GRANTS HP +3");
    click(byLabel("remove Mount Retrofitting"));
    click(byLabel("remove Light Hardsuit"));
    click(byLabel("Add weapon"));
    pickInExplorer("Archaic Melee");
    expect(b.dispatched).toEqual([
      { type: "set_core_bonus", ...P, bonusId: "cb_mount_retrofitting", taken: false },
      { type: "remove_pilot_gear", ...P, gearId: "pg_light_hardsuit" },
      { type: "add_pilot_gear", ...P, gearId: "pg_archaic_melee" },
    ]);
  });

  test("background: CHANGE ORIGIN picks a registered origin; MAKE CUSTOM keeps the name; a custom one is typed", async () => {
    const b = build();
    await render(page(b, "edit"));
    click(byText("CHANGE ORIGIN"));
    pickInExplorer("Colonist");
    click(byText("MAKE CUSTOM"));
    const packId = compendium.getOwned("background", "pbg_colonist")!.packId;
    expect(b.dispatched).toEqual([
      { type: "set_pilot_background", ...P, name: "Colonist", ref: { id: "pbg_colonist", packId } },
      { type: "set_pilot_background", ...P, name: "Celebrity" },
    ]);
    const custom = build([{ type: "set_pilot_background", ...P, name: "Dockhand" }]);
    await render(page(custom, "edit"));
    type(byLabel("Custom background"), "Dock boss");
    expect(custom.dispatched).toEqual([{ type: "set_pilot_background", ...P, name: "Dock boss" }]);
  });

  test("BONDMATE shows once Bonded is held and sends set_pilot_bondmate", async () => {
    const b = build();
    await render(page(b, "edit"));
    expect(byLabel("Bondmate")).toBeNull();
    const bonded = build([{ type: "set_talent_rank", ...P, talentId: "t_bonded", rank: 1 }]);
    await render(page(bonded, "edit"));
    const select = byLabel("Bondmate") as HTMLSelectElement;
    act(() => {
      select.value = "p2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(bonded.dispatched).toEqual([{ type: "set_pilot_bondmate", ...P, bondmate: "p2" }]);
  });
});

describe("the build line, the section flags and the level-up diff", () => {
  test("the line counts the advisor's open sections; each flagged head carries its reasons", async () => {
    const b = build();
    await render(page(b, "edit"));
    const chips = [...container.querySelectorAll(".unit-sheet-buildchip")].map((c) => c.textContent);
    expect(chips).toEqual([expect.stringMatching(/^\d+ UNSPENT$/)]);
    const hase = group("mech skills · hase").querySelector(".unit-sheet-lgroup-head")!;
    expect(hase.className).toContain("is-flag-todo");
    expect(hase.getAttribute("title")).toBe("▲ 4 unspent mech-skill points");
    const licenses = group("licenses").querySelector(".unit-sheet-lgroup-head")!;
    expect(licenses.getAttribute("title")).toBe("▲ 2 unspent license ranks");
    // Core bonuses are full at LL3: no flag on that head.
    expect(group("core bonuses").querySelector(".unit-sheet-lgroup-head")!.className).not.toContain("is-flag");
  });

  test("a rank gained while EDIT is on wears is-gained; one held before does not", async () => {
    const before = build();
    await render(page(before, "edit"));
    expect(container.querySelectorAll(".is-gained")).toHaveLength(0);
    const after = build([{ type: "set_skill_trigger", ...P, skillId: "sk_assault", rank: 2 }, { type: "set_mech_skill", ...P, skill: "agi", value: 1 }]);
    await render(page(after, "edit"));
    const gained = [...container.querySelectorAll(".is-gained")];
    expect(gained.map((el) => el.getAttribute("data-row") ?? el.querySelector(".unit-sheet-label")?.textContent)).toEqual(["AGILITY", "sk_assault"]);
  });
});

describe("read-only hosts never mount EDIT", () => {
  test("edit={null} (SQUAD): the sheet, no EDIT switch, no edit control", async () => {
    const b = build();
    await render(
      <div className="unit-sheet-host">
        <PilotBuildSheet pilot={b.pilot} computed={b.roster.computed["p1"]} onOpenInCompendium={() => {}} onCommitNotes={null} onRoll={null} showCarried={false} edit={null} />
      </div>,
      { actorId: "bob", role: "player" },
    );
    expect(container.querySelector(".unit-sheet-name")?.textContent).toBe("Ada Rook");
    expect(container.textContent).toContain("Assault");
    expect(editControls()).toHaveLength(0);
    expect(container.querySelector(".unit-sheet-actions")).toBeNull();
  });

  test("the GM's PILOT page carries EDIT; in EDIT the GM may write NOTES", async () => {
    const b = build();
    await render(page(b, "view"), { actorId: "gm", role: "gm" });
    expect(byText("EDIT")).toBeDefined();
    expect(container.querySelector("textarea")).toBeNull();
    await render(page(b, "edit"), { actorId: "gm", role: "gm" });
    type(byLabel("Pilot notes"), "Watch the Ace.");
    expect(b.dispatched).toEqual([{ type: "set_pilot_text", actorId: "gm", pilotId: "p1", field: "notes", value: "Watch the Ace." }]);
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
