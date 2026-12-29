/**
 * The MECH sheet's EDIT mode (`decisions/0206` point 4, `MechSheetEdit.tsx`): each control on the
 * sheet dispatches the roster command the desktop editor did, and nothing else; a host that passes
 * `edit={null}` gets no EDIT switch and no edit control.
 *
 * The page is `MechPage` (the real host) over a pilot built through the real reducer: an Everest
 * with an Assault Rifle in its Main mount, a Howitzer in its Heavy mount, the Flex mount empty, and
 * Custom Paint Job installed. The pilot holds Caliban I (so Supermassive Mod is pickable for the
 * Howitzer) and Mount Retrofitting (so RETROFIT shows). Dispatch is captured, not applied: these
 * pins are about which command a control sends; the reducer's own tests own what it does.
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
const { MechPage } = await import("./SheetPages");
const { MechBuildSheet } = await import("./MechBuildSheet");

const compendium: Compendium = loadCoreCompendium();
const OWNER = "alice";
const L = { actorId: OWNER, pilotId: "p1", mechId: "m1", loadoutId: "l1" };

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

function build({ frame = true }: { frame?: boolean } = {}): Built {
  const c = new LocalRosterController(compendium, OWNER);
  const apply = (cmd: RosterCommand) => {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${cmd.type}: ${res.error}`);
  };
  apply({ type: "create_pilot", actorId: OWNER, pilotId: "p1", callsign: "ROOK", name: "Ada Rook", owner: OWNER });
  apply({ type: "set_level", actorId: OWNER, pilotId: "p1", level: 3 });
  apply({ type: "set_license_rank", actorId: OWNER, pilotId: "p1", licenseId: "caliban", rank: 1 });
  apply({ type: "set_core_bonus", actorId: OWNER, pilotId: "p1", bonusId: "cb_mount_retrofitting", taken: true });
  apply({ type: "create_mech", actorId: OWNER, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "First Light" });
  if (frame) {
    apply({ type: "select_frame", ...L, frameId: "mf_standard_pattern_i_everest" });
    apply({ type: "equip_weapon", ...L, mountIdx: 0, slotIdx: 0, weaponId: "mw_assault_rifle" });
    apply({ type: "equip_weapon", ...L, mountIdx: 2, slotIdx: 0, weaponId: "mw_howitzer" });
    apply({ type: "equip_system", ...L, systemId: "ms_custom_paint_job" });
  }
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

type Opened = { mechId: string | undefined; mode?: string }[];
function page(b: Built, mode: "view" | "edit", opened: Opened = []) {
  return (
    <MechPage
      host={{ roster: b.roster, slotName: () => "Alice", onOpenInCompendium: () => {}, rolls: { load: () => {}, roll: () => true } }}
      pilot={b.pilot}
      mechId="m1"
      mode={mode}
      onOpenMech={(id, m) => opened.push({ mechId: id, mode: m })}
      onCreateMech={() => {}}
    />
  );
}

const buttons = () => [...container.querySelectorAll("button")];
const byText = (label: string | RegExp) => buttons().find((b) => (typeof label === "string" ? b.textContent?.trim() === label : label.test(b.textContent?.trim() ?? ""))) as HTMLButtonElement | undefined;
const byLabel = (label: string) => container.querySelector(`[aria-label="${label}"]`) as HTMLElement | null;
const row = (key: string) => container.querySelector(`.unit-sheet-lrow[data-row="${key}"]`) as HTMLElement;
const click = (el: Element | null | undefined) => {
  if (!el) throw new Error("control not found");
  act(() => (el as HTMLElement).click());
};
/** Pick `name` in the open explorer and confirm with its footer button. */
function pickInExplorer(name: string) {
  const item = [...container.querySelectorAll(".be-exp-item")].find((i) => i.querySelector(".be-exp-itemname")?.textContent?.includes(name));
  click(item);
  click(container.querySelector(".be-exp-footer button"));
}
/** Every control EDIT mounts, by accessible name or text: none may exist on a read-only sheet. */
const EDIT_CONTROL = /^(EDIT|EDITING|SWAP|UNDO|REDO|DONE|RETROFIT|CHANGE FRAME|SELECT FRAME|.*EQUIP · .*|.*INSTALL SYSTEM.*|.*MOD)$|^(unequip |uninstall |swap |detach mod|Add system|Mech name|Upload mech portrait image)/;
const editControls = () =>
  [...container.querySelectorAll("button, input, label")].filter((el) => EDIT_CONTROL.test(el.getAttribute("aria-label") ?? "") || (el.tagName === "BUTTON" && EDIT_CONTROL.test(el.textContent?.trim() ?? "")));

describe("MECH sheet EDIT switch", () => {
  test("VIEW: an EDIT switch and no edit control; EDIT opens the edit path", async () => {
    const b = build();
    const opened: Opened = [];
    await render(page(b, "view", opened));
    expect(container.textContent).toContain("Assault Rifle");
    expect(editControls().map((e) => e.textContent?.trim())).toEqual(["EDIT"]);
    expect(container.querySelector(".unit-sheet-editbar")).toBeNull();
    click(byText("EDIT"));
    expect(opened).toEqual([{ mechId: "m1", mode: "edit" }]);
    expect(b.dispatched).toEqual([]);
  });

  test("EDIT: the same sheet, with the red bar; UNDO / REDO walk the mech's scope; DONE leaves EDIT", async () => {
    const b = build();
    const opened: Opened = [];
    await render(page(b, "edit", opened));
    expect(container.querySelector(".unit-sheet-build.is-mech")).not.toBeNull();
    expect(container.querySelector(".unit-sheet-editbar")?.textContent).toContain("EDITING · AUTO-SAVED");
    expect(byText("EDITING")?.getAttribute("aria-pressed")).toBe("true");
    click(byText("UNDO"));
    click(byText("REDO"));
    expect(b.undone).toEqual(["mech:m1"]);
    expect(b.redone).toEqual(["mech:m1"]);
    click(byText("DONE"));
    expect(opened).toEqual([{ mechId: "m1", mode: undefined }]);
    expect(b.dispatched).toEqual([]);
  });
});

describe("MECH sheet EDIT controls dispatch the roster's own commands", () => {
  test("the name input commits one rename_mech on blur", async () => {
    const b = build();
    await render(page(b, "edit"));
    const input = byLabel("Mech name") as HTMLInputElement;
    expect(input.value).toBe("First Light");
    act(() => {
      input.focus();
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, "Dawn Breaker");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => input.blur());
    expect(b.dispatched).toEqual([{ type: "rename_mech", actorId: OWNER, pilotId: "p1", mechId: "m1", name: "Dawn Breaker" }]);
  });

  test("CHANGE FRAME opens SELECT FRAME and sends select_frame", async () => {
    const b = build();
    await render(page(b, "edit"));
    click(byText("CHANGE FRAME"));
    expect(byLabel("SELECT FRAME")).not.toBeNull();
    pickInExplorer("Everest");
    expect(b.dispatched).toEqual([{ type: "select_frame", actorId: OWNER, pilotId: "p1", mechId: "m1", frameId: "mf_standard_pattern_i_everest" }]);
    expect(byLabel("SELECT FRAME")).toBeNull();
  });

  test("a frameless mech offers SELECT FRAME", async () => {
    const b = build({ frame: false });
    await render(page(b, "edit"));
    click(byText("SELECT FRAME"));
    pickInExplorer("Everest");
    expect(b.dispatched).toEqual([{ type: "select_frame", actorId: OWNER, pilotId: "p1", mechId: "m1", frameId: "mf_standard_pattern_i_everest" }]);
  });

  test("＋ EQUIP on the empty Flex slot sends equip_weapon at that composed slot", async () => {
    const b = build();
    await render(page(b, "edit"));
    click(row("1:0").querySelector("button"));
    expect(byLabel("EQUIP · FLEX")).not.toBeNull();
    pickInExplorer("Missile Rack");
    expect(b.dispatched).toEqual([{ type: "equip_weapon", ...L, mountIdx: 1, slotIdx: 0, weaponId: "mw_missile_rack" }]);
  });

  test("SWAP sends one atomic batch: unequip the slot, then equip the pick", async () => {
    const b = build();
    await render(page(b, "edit"));
    click(byLabel("swap Assault Rifle"));
    expect(byLabel("SWAP · MAIN")).not.toBeNull();
    pickInExplorer("Thermal Rifle");
    expect(b.dispatched).toEqual([
      {
        type: "batch",
        commands: [
          { type: "unequip_weapon", ...L, mountIdx: 0, slotIdx: 0 },
          { type: "equip_weapon", ...L, mountIdx: 0, slotIdx: 0, weaponId: "mw_thermal_rifle" },
        ],
      },
    ]);
  });

  test("✕ on a weapon sends unequip_weapon; ＋ MOD sends attach_mod (only where a mod fits)", async () => {
    const b = build();
    await render(page(b, "edit"));
    click(byLabel("unequip Howitzer"));
    click([...row("2:0").querySelectorAll("button")].find((x) => x.textContent?.trim() === "MOD"));
    expect(byLabel("ATTACH MOD")).not.toBeNull();
    pickInExplorer("Supermassive");
    expect(b.dispatched).toEqual([
      { type: "unequip_weapon", ...L, mountIdx: 2, slotIdx: 0 },
      { type: "attach_mod", ...L, mountIdx: 2, slotIdx: 0, modId: "wm_supermassive_mod" },
    ]);
  });

  test("RETROFIT on a native mount sends retrofit_mount for that mount", async () => {
    const b = build();
    await render(page(b, "edit"));
    const heavy = [...container.querySelectorAll(".unit-sheet-lsection")].find((s) => s.textContent?.startsWith("HEAVY MOUNT"));
    click(heavy?.querySelector("button"));
    expect(b.dispatched).toEqual([{ type: "retrofit_mount", ...L, mountIdx: 2 }]);
  });

  test("SYSTEMS: ✕ sends unequip_system, ＋ INSTALL SYSTEM sends equip_system", async () => {
    const b = build();
    await render(page(b, "edit"));
    click(byLabel("uninstall Custom Paint Job"));
    const add = byLabel("Add system");
    expect(add?.textContent).toMatch(/INSTALL SYSTEM · \d+ SP FREE/);
    click(add);
    expect(byLabel("INSTALL SYSTEM")).not.toBeNull();
    pickInExplorer("Pattern-A Smoke");
    expect(b.dispatched).toEqual([
      { type: "unequip_system", ...L, systemId: "ms_custom_paint_job" },
      { type: "equip_system", ...L, systemId: "ms_pattern_a_smoke_charges" },
    ]);
  });
});

describe("read-only hosts never mount EDIT", () => {
  test("edit={null} (SQUAD, another player's view): the sheet, no EDIT switch, no edit control", async () => {
    const b = build();
    const mech = b.pilot.mechs[0]!;
    await render(
      <div className="unit-sheet-host">
        <MechBuildSheet pilot={b.pilot} mech={mech} computed={b.roster.computed["p1"]} onOpenInCompendium={() => {}} onCommitNotes={null} onRoll={null} wear={null} edit={null} />
      </div>,
      { actorId: "bob", role: "player" },
    );
    // Positive witness: the same sheet, with the rows EDIT would decorate.
    expect(container.querySelector(".unit-sheet-name")?.textContent).toBe("First Light");
    expect(row("0:0").textContent).toContain("Assault Rifle");
    expect(editControls()).toHaveLength(0);
    expect(container.querySelector(".unit-sheet-actions")).toBeNull();
  });

  test("the GM's MECH page carries EDIT, as the owner's does", async () => {
    const b = build();
    await render(page(b, "view"), { actorId: "gm", role: "gm" });
    expect(byText("EDIT")).toBeDefined();
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
