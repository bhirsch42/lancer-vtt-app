/**
 * COMMS's dice composer (`CommsDice.tsx`, `dice-rework` 1.1) at the `<CommsApp>` boundary, with a fake
 * `GameSession` pushed through `GameSessionContext` (the `DiceApp.flow.test.tsx` idiom). Proves the
 * die button sits left of SEND, the popover's ROLL posts exactly its preview, and Esc / an outside
 * press / a new GM seed (`StageControls.commsDice`) behave, and that `useRailDice` sends the GM's
 * seed there instead of opening a DICE page.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Matched register/unregister pair (`afterAll` at the bottom); `GmSlots.flow.test.tsx`'s header has the mechanism.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { GameSession } from "../../lib/game/useGameSession";
import type { Root } from "react-dom/client";
import type { PreselectBonus } from "./checkComposer";
import type { StageControls } from "./shell/stageContext";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { GameSessionContext } = await import("../../lib/game/GameSessionProvider");
const { StageContext } = await import("./shell/stageContext");
const { CommsApp } = await import("./CommsApp");
const { useRailDice } = await import("./shell/railDice");

function fakeSession(onPostChat: (text: string) => boolean): GameSession {
  return {
    status: "authenticated",
    reclaiming: false,
    linkDown: false,
    linkStale: false,
    reconnect: () => {},
    slotList: null,
    actorId: "gm",
    selectedPilotId: null,
    token: "tok",
    role: "gm",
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
    postChat: onPostChat,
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

function stageWith(commsDice: PreselectBonus | null): StageControls {
  return {
    shown: { kind: "narrative" },
    preview: null,
    peek: () => {},
    endPreview: () => {},
    putOnTable: () => true,
    commsSlot: null,
    openDice: () => {},
    commsDice,
    sceneReady: () => {},
  };
}

describe("<CommsApp> dice composer", () => {
  let container: HTMLDivElement;
  let root: Root;
  let posted: string[];
  let accept: boolean;
  const session = fakeSession((text) => {
    posted.push(text);
    return accept;
  });

  beforeEach(() => {
    posted = [];
    accept = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = (commsDice: PreselectBonus | null = null) =>
    act(() => {
      root.render(
        <GameSessionContext.Provider value={session}>
          <StageContext.Provider value={stageWith(commsDice)}>
            <CommsApp />
          </StageContext.Provider>
        </GameSessionContext.Provider>,
      );
    });

  const toggle = () => container.querySelector('button[aria-label="Roll dice"]') as HTMLButtonElement;
  const popover = () => container.querySelector('[role="dialog"][aria-label="Dice roll"]');
  const click = (label: string) => act(() => (container.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement).click());
  const preview = () => container.querySelector(".comms-dice-preview")?.textContent;
  const rollButton = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "ROLL")!;

  test("the die button sits immediately left of SEND", () => {
    render();
    const send = Array.from(container.querySelectorAll(".comms-input button")).find((b) => b.textContent === "SEND");
    expect(toggle()).not.toBeNull();
    expect(send?.previousElementSibling).toBe(toggle());
  });

  test("ROLL posts exactly the previewed notation, then resets and closes", () => {
    render();
    expect(popover()).toBeNull();
    act(() => toggle().click());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");

    click("Increase Bonus");
    click("Increase Bonus");
    click("Increase Accuracy");
    click("Increase Accuracy");
    click("Increase Difficulty");
    const shown = preview();
    expect(shown).toBe("/roll 1d20+2+1d6kh1");

    act(() => rollButton().click());
    expect(posted).toEqual([shown!]);
    expect(popover()).toBeNull();
    expect(document.activeElement).toBe(toggle());

    act(() => toggle().click());
    expect(preview()).toBe("/roll 1d20");
  });

  test("a refused post keeps the popover and its values open", () => {
    render();
    accept = false;
    act(() => toggle().click());
    click("Increase Difficulty");
    act(() => rollButton().click());
    expect(posted).toEqual(["/roll 1d20-1d6kh1"]);
    expect(popover()).not.toBeNull();
    expect(preview()).toBe("/roll 1d20-1d6kh1");
  });

  test("Esc closes and returns focus to the die button; an outside press closes", () => {
    render();
    act(() => toggle().click());
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(popover()).toBeNull();
    expect(document.activeElement).toBe(toggle());

    act(() => toggle().click());
    act(() => {
      container.querySelector(".comms-feed")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(popover()).toBeNull();
  });

  test("a new GM seed opens the popover pre-filled; the seed present at mount does not", () => {
    const first = { label: "HULL", bonus: 2 };
    render(first);
    expect(popover()).toBeNull();

    render({ label: "AGILITY", bonus: 0 });
    expect(popover()).not.toBeNull();
    expect(preview()).toBe("/roll 1d20 # AGILITY");
    expect(container.querySelector('[aria-label="Bonus · AGILITY value"]')?.textContent).toBe("0");

    render({ label: "SYSTEMS", bonus: 3 });
    expect(preview()).toBe("/roll 1d20+3 # SYSTEMS");
    act(() => rollButton().click());
    expect(posted).toEqual(["/roll 1d20+3 # SYSTEMS"]);
  });
});

describe("useRailDice routes a seed by role", () => {
  for (const role of ["gm", "player"] as const) {
    test(`${role}: ${role === "gm" ? "seeds without opening a rail page" : "opens the DICE page"}`, () => {
      const opened: unknown[] = [];
      let dice!: ReturnType<typeof useRailDice>;
      function Probe() {
        dice = useRailDice((page) => opened.push(page), role);
        return null;
      }
      const container = document.createElement("div");
      const root = createRoot(container);
      act(() => root.render(<Probe />));
      act(() => dice.openDice({ label: "HULL", bonus: 1 }));
      expect(dice.preselect).toEqual({ label: "HULL", bonus: 1 });
      expect(opened).toEqual(role === "gm" ? [] : [{ app: "dice" }]);
      act(() => root.unmount());
    });
  }
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
