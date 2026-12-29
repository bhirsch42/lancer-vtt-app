/**
 * DICE.app, the player's roll sheet (`dice-rework` Phase 2), at its own boundary: a fake
 * `GameSession` pushed through `GameSessionContext` (`GmSlots.flow.test.tsx`'s idiom) around the real
 * `<CompendiumProvider>`, and a pilot built through the real roster reducer.
 *
 * Proves: tapping a row loads it into the ROLLING bar and ROLL posts exactly the preview; a row's
 * die rolls it flat (no accuracy or difficulty) through the shared flat roll; the no-pilot empty
 * state; and the `preselect` entry point. Notation shape itself is `checkNotation.test.ts`'s job.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a matched pair — see the `afterAll` at the bottom. `register()` is
// process-global and permanent, and a whole `bun test` shard is ONE process, so an unpaired
// registration hands happy-DOM's `Response`/`fetch`/`WebSocket` to every file that runs after this
// one. `GmSlots.flow.test.tsx`'s header carries the full mechanism; the pin that enforces it is
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { PilotData, RosterCommand, RosterUndoState } from "@lancer-vtt/domain";
import type { GameSession } from "../../lib/game/useGameSession";
import type { UseRoster } from "../../lib/roster/useRemoteRoster";
import type { Root } from "react-dom/client";
// A type-only import is fully erased at compile time (no runtime module evaluation), so this is
// safe above `GlobalRegistrator.register()` unlike the dynamic imports below. Importing the REAL
// exported type (not a hand-copied shape) means a future signature change on `DiceApp`'s
// `preselect` prop breaks this file's compile rather than silently drifting out of sync with it.
import type { PreselectBonus } from "./DiceApp";

// Deferred: react/react-dom + anything importing
// them must load AFTER GlobalRegistrator.register() runs (react-dom feature-detects `window` at
// module-load time), so these stay dynamic imports below the type-only ones above.
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { GameSessionContext } = await import("../../lib/game/GameSessionProvider");
const { CompendiumProvider } = await import("../../lib/CompendiumProvider");
const { LocalRosterController } = await import("../../lib/roster/localRosterController");
const { DiceApp } = await import("./DiceApp");

const compendium = loadCoreCompendium();
const ACTOR = "player-1";
const NO_UNDO: RosterUndoState = { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null };

/**
 * A pilot built through the REAL `applyRoster` reducer (via `LocalRosterController`), never
 * hand-written JSON — mirrors `skillTriggerBonus.render.test.tsx`'s `buildPilot`. Level 0 (so
 * GRIT and HULL both land on a real, in-budget **+0** — the "zero bonus is a real case" fixture),
 * AGILITY at 1, and one owned trigger (Assault, rank 1 ⇒ +2).
 */
function buildPilot(): PilotData {
  const c = new LocalRosterController(compendium, ACTOR);
  const apply = (cmd: RosterCommand) => {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${cmd.type}: ${res.error}`);
  };
  apply({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "", owner: ACTOR });
  apply({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "hull", value: 0 });
  apply({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "agi", value: 1 });
  apply({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: "sk_assault", rank: 1 });
  return c.getSnapshot().state.pilots["p1"] as PilotData;
}

/** A minimal `UseRoster` — read-only for DiceApp's purposes, so `dispatch`/`undo`/`redo` are inert. */
function rosterWith(pilot: PilotData): UseRoster {
  return {
    loading: false,
    state: { schemaVersion: 1, pilots: { [pilot.id]: pilot } },
    computed: {},
    dispatch: () => ({ ok: true, value: undefined }),
    undo: () => false,
    redo: () => false,
    undoState: () => NO_UNDO,
  };
}

/** A minimal but type-complete fake `GameSession`, authenticated, all counters idle. */
function fakeSession(overrides: Partial<GameSession> & { onPostChat?: (text: string) => void }): GameSession {
  const { onPostChat, ...rest } = overrides;
  return {
    status: "authenticated",
    reclaiming: false,
    linkDown: false,
    linkStale: false,
    reconnect: () => {},
    slotList: null,
    actorId: "player-1",
    selectedPilotId: null,
    token: "tok",
    role: "player",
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
      onPostChat?.(text);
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
    ...rest,
  };
}

let setSessionExternal!: (updater: (s: GameSession) => GameSession) => void;

function Harness({
  initial,
  roster,
  preselect,
}: {
  initial: GameSession;
  roster?: UseRoster;
  preselect?: PreselectBonus | null;
}) {
  const [session, setSession] = useState(initial);
  setSessionExternal = setSession;
  return (
    // The real provider (not a fake pushed context): DiceApp reads `useCompendiumContext()`
    // unconditionally now (trigger-name resolution), and there's no prop seam to fake it —
    // mirrors `skillTriggerBonus.render.test.tsx`'s `renderLicense`.
    <CompendiumProvider>
      <GameSessionContext.Provider value={session}>
        <DiceApp roster={roster} preselect={preselect} />
      </GameSessionContext.Provider>
    </CompendiumProvider>
  );
}

describe("<DiceApp> — the roll sheet", () => {
  let container: HTMLDivElement;
  let root: Root;
  let posted: string[];

  beforeEach(() => {
    posted = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const pilot = buildPilot();
  const withPilot = (over: Partial<GameSession> = {}) => fakeSession({ selectedPilotId: "p1", onPostChat: (t) => posted.push(t), ...over });

  async function mount(initial: GameSession, opts: { roster?: UseRoster; preselect?: PreselectBonus | null } = {}) {
    await act(async () => {
      root.render(<Harness initial={initial} roster={opts.roster ?? rosterWith(pilot)} preselect={opts.preselect} />);
    });
    // Flush `CompendiumProvider`'s settle effect.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  const text = (sel: string) => container.querySelector(sel)?.textContent ?? null;
  const preview = () => text(".dice-preview");
  const button = (label: string) => {
    const btn = container.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;
    if (!btn) throw new Error(`button "${label}" not found`);
    return btn;
  };
  const press = (btn: HTMLButtonElement) => act(() => btn.click());
  const row = (name: string) => {
    const btn = Array.from(container.querySelectorAll<HTMLButtonElement>("button.dice-pick")).find((b) => b.querySelector(".dice-pick-name, .dice-tile-name")?.textContent === name);
    if (!btn) throw new Error(`row "${name}" not found`);
    return btn;
  };
  const rollButton = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "ROLL") as HTMLButtonElement;

  test("PILOT lists the owned trigger with its compendium description, then GRIT; MECH tiles all four HASE axes", async () => {
    await mount(withPilot());
    const pilotNames = Array.from(container.querySelectorAll(".dice-list .dice-pick-name")).map((e) => e.textContent);
    expect(pilotNames).toEqual(["Assault", "GRIT"]);
    expect(row("Assault").textContent).toContain("Take part in direct and overt combat.");
    expect(row("Assault").textContent).toContain("+2");
    const tiles = Array.from(container.querySelectorAll(".dice-tile-name")).map((e) => e.textContent);
    expect(tiles).toEqual(["HULL", "AGILITY", "SYSTEMS", "ENGINEERING"]);
    expect(container.querySelector(".dice-empty")).toBeNull();
  });

  test("tapping a row loads it into the bar, and ROLL posts exactly the preview with accuracy", async () => {
    await mount(withPilot());
    expect(preview()).toBe("/roll 1d20");

    press(row("Assault"));
    expect(row("Assault").getAttribute("aria-pressed")).toBe("true");
    expect(text(".dice-bar-name")).toBe("Assault");
    expect(text(".dice-bar-bonus")).toBe("+2");
    expect(text(".dice-bar-kind")).toBe("PILOT TRIGGER");

    press(button("Increase Accuracy"));
    press(button("Increase Accuracy"));
    press(button("Increase Difficulty"));
    const shown = preview();
    expect(shown).toBe("/roll 1d20+2+1d6kh1 # Assault");
    press(rollButton());
    expect(posted).toEqual([shown!]);
    expect(text(".dice-bar-sent")).toBe("> sent to COMMS · /roll 1d20+2+1d6kh1 # Assault");
  });

  test("a row's die rolls it flat at once, ignoring and clearing the bar's accuracy", async () => {
    await mount(withPilot());
    press(button("Increase Accuracy"));
    expect(preview()).toBe("/roll 1d20+1d6kh1");

    press(button("Roll AGILITY now, +1"));
    expect(posted).toEqual(["/roll 1d20+1 # AGILITY"]);
    expect(text(".dice-bar-name")).toBe("AGILITY");
    expect(text(".dice-bar-kind")).toBe("MECH SKILL");
    expect(text('[aria-label="Accuracy value"]')).toBe("0");
    expect(preview()).toBe("/roll 1d20+1 # AGILITY");

    // A real +0 rolls the bare d20; the trigger's die rolls its +2.
    press(button("Roll HULL now, +0"));
    press(button("Roll Assault now, +2"));
    expect(posted).toEqual(["/roll 1d20+1 # AGILITY", "/roll 1d20 # HULL", "/roll 1d20+2 # Assault"]);
  });

  test("ACC and DIFF floor at zero", async () => {
    await mount(withPilot());
    expect(button("Decrease Accuracy").disabled).toBe(true);
    expect(button("Decrease Difficulty").disabled).toBe(true);
  });

  test("a refused post shows the not-sent note and claims nothing was sent", async () => {
    await mount(fakeSession({ selectedPilotId: "p1", postChat: () => false }));
    press(button("Roll HULL now, +0"));
    expect(container.querySelector(".lvtt-link-note")).not.toBeNull();
    expect(text(".dice-bar-sent")).not.toContain("sent to COMMS");
  });

  test("no pilot selected: a clear empty state, and the bar still rolls a flat d20", async () => {
    await mount(fakeSession({ onPostChat: (t) => posted.push(t) }));
    expect(text(".dice-empty-title")).toBe("NO PILOT SELECTED");
    expect(container.querySelector(".dice-list")).toBeNull();
    press(rollButton());
    expect(posted).toEqual(["/roll 1d20"]);
  });

  test("ROLL and the dice are disabled with no authenticated actor", async () => {
    await mount(withPilot({ actorId: null }));
    expect(rollButton().disabled).toBe(true);
    expect(button("Roll HULL now, +0").disabled).toBe(true);
    act(() => setSessionExternal((s) => ({ ...s, actorId: "player-1" })));
    expect(rollButton().disabled).toBe(false);
  });

  test("a preselect loads on the first render, a bonus: 0 included, and a new one re-loads keeping ACC", async () => {
    await mount(withPilot(), { preselect: { label: "HULL", bonus: 0 } });
    expect(text(".dice-bar-name")).toBe("HULL");
    expect(row("HULL").getAttribute("aria-pressed")).toBe("true");
    expect(preview()).toBe("/roll 1d20 # HULL");

    press(button("Increase Accuracy"));
    await act(async () => {
      root.render(<Harness initial={withPilot()} roster={rosterWith(pilot)} preselect={{ label: "ATK", bonus: 3 }} />);
    });
    expect(text(".dice-bar-name")).toBe("ATK");
    expect(text(".dice-bar-kind")).toBe("CHECK");
    expect(preview()).toBe("/roll 1d20+3+1d6kh1 # ATK");
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
