/**
 * A component-render test at CHEATSHEET.app's own boundary, mirroring `GmSlots.flow.test.tsx`'s
 * idiom (`@happy-dom/global-registrator` + `react-dom/client`). No router/DOM harness is needed:
 * the page's selected entry is a plain prop threaded in by the shell's `RailPanel` off the
 * `/cheatsheet/<pageId>` path, and the codec round-trip is proven separately in `railState.test.ts`.
 *
 * This test is about CHEATSHEET.app's OWN contract:
 *  (a) the pane renders the page selected by the `page` prop;
 *  (b) clicking a rail entry calls `onPage` with exactly that entry's id and never renders the
 *      OTHER page on its own — the page is controlled, and the URL (via `RailPanel`) is the sole
 *      source of truth for which page is selected. Proven with an injected two-page registry so
 *      the behavior is exercised independently of what the real registry happens to ship.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file.
// `register()` is process-global and permanent, a whole `bun test` shard is ONE process, and a
// second unconditional `.register()` throws — so guard on `isRegistered`. An unpaired registration
// hands happy-DOM's `Response`/`fetch`/`WebSocket` to every file that runs after this one, which
// reds any test that re-serves the backend through `Bun.serve`. `GmSlots.flow.test.tsx`'s header
// carries the full mechanism; the pin that enforces the pair is
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";

// Deferred imports: react/react-dom + anything importing them must load AFTER
// GlobalRegistrator.register() runs.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CheatsheetApp, CHEATSHEET_PAGES, PLAYER_CHEATSHEET_PAGES } = await import("./CheatsheetApp");

describe("<CheatsheetApp> — CHEATSHEET.app window boundary (Phase 1)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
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

  test("the skill-checks registry entry renders SkillChecksPage's four block headings", () => {
    act(() => {
      root.render(<CheatsheetApp page={{ pageId: "skill-checks" }} onPage={() => {}} />);
    });

    expect(container.textContent).toContain("THE ROLL");
    expect(container.textContent).toContain("BONUSES");
    expect(container.textContent).toContain("ACCURACY AND DIFFICULTY");
    expect(container.textContent).toContain("DIFFICULT / RISKY / HEROIC");
  });

  test("the player-visible entries render the setting, play-loop, first-session primer, and repairs", () => {
    const expected = [
      ["setting", "THE SHORT VERSION", "WHO YOU ARE"],
      ["at-the-table", "TWO MODES, ONE STORY", "HOW TO PLAY A SCENE"],
      ["session-zero", "MAKE THE CAMPAIGN TOGETHER", "YOUR FIRST MECH"],
      ["repairs", "AT A REST", "FULL REPAIR"],
    ] as const;

    for (const [pageId, firstHeading, secondHeading] of expected) {
      act(() => {
        root.render(<CheatsheetApp page={{ pageId }} onPage={() => {}} />);
      });
      expect(container.textContent).toContain(firstHeading);
      expect(container.textContent).toContain(secondHeading);
      expect(container.textContent).toContain("Core Rulebook");
    }
  });

  test("players get the REPAIRS page (they read it during a Rest); only SKILL CHECKS is GM-only", () => {
    expect(PLAYER_CHEATSHEET_PAGES.map((p) => p.id)).toContain("repairs");
    expect(PLAYER_CHEATSHEET_PAGES.map((p) => p.id)).not.toContain("skill-checks");
  });

  test("the rail lists every registered page and marks the selected one active", () => {
    act(() => {
      root.render(<CheatsheetApp page={{ pageId: "skill-checks" }} onPage={() => {}} />);
    });

    const buttons = Array.from(container.querySelectorAll(".gms-cheatsheet-rail-item"));
    expect(buttons.map((b) => b.textContent)).toEqual(CHEATSHEET_PAGES.map((p) => p.title));
    const active = buttons.find((b) => b.getAttribute("aria-pressed") === "true");
    expect(active?.textContent).toBe("SKILL CHECKS");
  });

  test("clicking a rail entry calls onPage with exactly that entry's id, and renders nothing else on its own (controlled by the prop)", () => {
    const pages = [
      { id: "a", title: "PAGE A", Component: () => <div>Content A</div> },
      { id: "b", title: "PAGE B", Component: () => <div>Content B</div> },
    ];
    const calls: string[] = [];

    act(() => {
      root.render(<CheatsheetApp page={{ pageId: "a" }} onPage={(next) => calls.push(next.pageId)} pages={pages} />);
    });
    expect(container.textContent).toContain("Content A");
    expect(container.textContent).not.toContain("Content B");

    const buttons = Array.from(container.querySelectorAll(".gms-cheatsheet-rail-item")) as HTMLButtonElement[];
    const pageBButton = buttons.find((b) => b.textContent === "PAGE B")!;
    act(() => {
      pageBButton.click();
    });

    // The click fired onPage but nothing here feeds the result back into `page` — the pane
    // must still show Content A, proving the window holds no local "selected page" state of
    // its own (the caller, `RailPanel` via the URL, is the sole source of truth).
    expect(calls).toEqual(["b"]);
    expect(container.textContent).toContain("Content A");
    expect(container.textContent).not.toContain("Content B");
  });

  test("re-rendering with a new `page` prop (simulating the URL round-trip) swaps the pane content", () => {
    const pages = [
      { id: "a", title: "PAGE A", Component: () => <div>Content A</div> },
      { id: "b", title: "PAGE B", Component: () => <div>Content B</div> },
    ];

    act(() => {
      root.render(<CheatsheetApp page={{ pageId: "a" }} onPage={() => {}} pages={pages} />);
    });
    expect(container.textContent).toContain("Content A");

    act(() => {
      root.render(<CheatsheetApp page={{ pageId: "b" }} onPage={() => {}} pages={pages} />);
    });
    expect(container.textContent).toContain("Content B");
    expect(container.textContent).not.toContain("Content A");
  });

  test("an unknown page id falls back to the registry's first entry rather than rendering nothing", () => {
    act(() => {
      root.render(<CheatsheetApp page={{ pageId: "bogus" }} onPage={() => {}} />);
    });
    expect(container.textContent).toContain("THE ROLL");
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
