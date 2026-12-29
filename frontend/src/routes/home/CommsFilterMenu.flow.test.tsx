/**
 * COMMS's feed filter menu (`CommsFilterMenu.tsx`, `comms-redesign` Phase 1) mounted the way the shell
 * mounts it: the menu and a `<CommsApp>` under one `CommsFilterProvider`, with a fake `GameSession`
 * carrying a real mixed feed. Proves the checkboxes filter the feed, the icon's dot and hidden-count
 * label, RESET, Esc / outside press / focus return, and the empty feed's way back.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Matched register/unregister pair (`afterAll` at the bottom); `GmSlots.flow.test.tsx`'s header has the mechanism.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { FeedEntry } from "@lancer-vtt/shared";
import type { GameSession } from "../../lib/game/useGameSession";
import type { Root } from "react-dom/client";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { GameSessionContext } = await import("../../lib/game/GameSessionProvider");
const { CommsApp } = await import("./CommsApp");
const { CommsFilterMenu, CommsFilterProvider } = await import("./CommsFilterMenu");

const CHAT: FeedEntry = { id: "c1", authorSlotId: "gm", ts: 1, kind: "chat", text: "moving up" };
const ROLL: FeedEntry = { id: "r1", authorSlotId: "gm", ts: 2, kind: "roll", notation: "1d20", groups: [{ sides: 20, draws: [9], kept: [true], sign: 1 }], total: 9 };
const MOVE: FeedEntry = { id: "s1", authorSlotId: "gm", ts: 3, kind: "system", event: "command", text: "GM: Moved unit — Nomad" };

function fakeSession(feed: FeedEntry[]): GameSession {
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
    backdrop: null,
    activeEncounterId: null,
    passwordSet: false,
    savedRulings: [],
    saveRuling: () => true,
    deleteSavedRuling: () => true,
    rejectReason: null,
    kickReason: null,
    feed,
    feedBaselineTs: 0,
    decisions: {},
    dismissDecision: () => {},
    postChat: () => true,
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

describe("COMMS feed filter menu", () => {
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

  const render = (feed: FeedEntry[] = [CHAT, ROLL, MOVE]) =>
    act(() => {
      root.render(
        <GameSessionContext.Provider value={fakeSession(feed)}>
          <CommsFilterProvider>
            <div className="shell-comms-head">
              <CommsFilterMenu />
            </div>
            <CommsApp />
          </CommsFilterProvider>
        </GameSessionContext.Provider>,
      );
    });

  const icon = () => container.querySelector(".comms-filter-toggle") as HTMLButtonElement;
  const menu = () => container.querySelector('[role="menu"]');
  const option = (label: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')).find((b) => b.querySelector(".comms-filter-label")?.textContent === label)!;
  const resetBtn = () => container.querySelector('[role="menuitem"]') as HTMLButtonElement;
  const badge = () => container.querySelector(".comms-filter-badge")?.textContent ?? null;
  const dot = () => container.querySelector(".comms-filter-dot");
  const lines = (cls: string) => container.querySelectorAll(`.comms-feed .${cls}`).length;
  const press = (key: string) => act(() => void document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));

  test("the icon opens a menu of four described checkboxes; the chip row is gone", () => {
    render();
    expect(container.querySelector(".comms-filters")).toBeNull();
    expect(icon().getAttribute("aria-haspopup")).toBe("menu");
    expect(icon().getAttribute("aria-expanded")).toBe("false");
    expect(menu()).toBeNull();

    act(() => icon().click());
    expect(icon().getAttribute("aria-expanded")).toBe("true");
    expect(menu()?.textContent).toContain("SHOW IN THE FEED");
    expect(menu()?.textContent).toContain("Only changes your screen.");
    expect(menu()?.textContent).toContain("Errors meant for you always show.");
    const rows = Array.from(container.querySelectorAll('[role="menuitemcheckbox"]'), (b) => [
      b.querySelector(".comms-filter-label")?.textContent,
      b.getAttribute("aria-checked"),
    ]);
    expect(rows).toEqual([
      ["Messages", "true"],
      ["Dice rolls", "true"],
      ["Combat results", "true"],
      ["Activity log", "false"],
    ]);
    expect(option("Activity log").querySelector(".comms-filter-desc")?.textContent).toContain("moves");
    // Focus lands on the first item.
    expect(document.activeElement).toBe(option("Messages"));
  });

  test("toggling an option filters the feed and marks the icon; RESET returns to the defaults", () => {
    render();
    expect(lines("comms-line-chat")).toBe(1);
    expect(badge()).toBeNull();
    expect(dot()).toBeNull();

    act(() => icon().click());
    expect(resetBtn().disabled).toBe(true);
    act(() => option("Messages").click());
    expect(option("Messages").getAttribute("aria-checked")).toBe("false");
    expect(lines("comms-line-chat")).toBe(0);
    expect(badge()).toBe("2 TYPES HIDDEN");
    expect(dot()).not.toBeNull();
    expect(icon().getAttribute("aria-label")).toBe("Filter the feed, 2 types hidden");
    // Multi-select: the menu stays open.
    expect(menu()).not.toBeNull();

    act(() => option("Messages").click());
    act(() => option("Activity log").click());
    expect(badge()).toBe("SHOWING ALL");
    expect(lines("comms-line-system")).toBe(1);

    expect(resetBtn().disabled).toBe(false);
    act(() => resetBtn().click());
    expect(badge()).toBeNull();
    expect(lines("comms-line-system")).toBe(0);
    expect(resetBtn().disabled).toBe(true);
    expect(document.activeElement).toBe(option("Messages"));
  });

  test("arrow keys rove the items; Esc closes and returns focus to the icon", () => {
    render();
    act(() => icon().click());
    press("ArrowDown");
    expect(document.activeElement).toBe(option("Dice rolls"));
    press("End");
    // RESET is disabled at the defaults, so the last item is Activity log.
    expect(document.activeElement).toBe(option("Activity log"));
    press("ArrowDown");
    expect(document.activeElement).toBe(option("Messages"));

    press("Escape");
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(icon());
  });

  test("an outside press closes the menu and hands focus back to the icon", () => {
    render();
    act(() => icon().click());
    act(() => void container.querySelector(".comms-feed")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(icon());
  });

  test("everything filtered out: the empty line links back to the defaults", () => {
    render();
    act(() => icon().click());
    for (const label of ["Messages", "Dice rolls", "Combat results"]) act(() => option(label).click());
    const empty = container.querySelector(".comms-empty")!;
    expect(empty.textContent).toBe("Everything is filtered out. Show the defaults");
    act(() => (empty.querySelector("button") as HTMLButtonElement).click());
    expect(lines("comms-line-chat")).toBe(1);
    expect(badge()).toBeNull();
  });

  test("at the defaults with only activity so far, the empty line offers to show it", () => {
    render([MOVE]);
    const empty = container.querySelector(".comms-empty")!;
    expect(empty.textContent).toBe("Everything so far is in the activity log. Show it");
    act(() => (empty.querySelector("button") as HTMLButtonElement).click());
    expect(lines("comms-line-system")).toBe(1);
  });

  test("an empty feed is OMNINET QUIET, not a filter problem", () => {
    render([]);
    expect(container.querySelector(".comms-empty")?.textContent).toBe("— OMNINET QUIET —");
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
