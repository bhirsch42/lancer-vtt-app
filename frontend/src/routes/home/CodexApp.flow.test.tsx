/**
 * A component-render test at the CODEX page's own boundary, in `RolodexApp.flow.test.tsx`'s idiom
 * (`@happy-dom/global-registrator` + `react-dom/client`). `CodexApp` is fully controlled — the
 * open file is a prop — so this file wraps it in a tiny `Harness` that owns that selection the
 * way the rail host does. The page has no tab strip and no header of its own: the rail head
 * names it (`decisions/0205` point 2). This file covers the index's keyboard scheme, the fold
 * toggle and the dossier's columns; `RolodexApp.flow.test.tsx` covers the brief, NAMED IN and
 * the LANCERS section.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file.
// `register()` is process-global and permanent, a whole `bun test` shard is ONE process, and a
// second unconditional `.register()` throws — so guard on `isRegistered`. An unpaired
// registration hands happy-DOM's `Response`/`fetch`/`WebSocket` to every file that runs after
// this one, which reds any test that re-serves the backend through `Bun.serve`.
// `GmSlots.flow.test.tsx`'s header carries the full mechanism; the pin that enforces the pair
// is `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { CodexContent } from "@lancer-vtt/domain";
import type { Root } from "react-dom/client";

// Deferred imports: react/react-dom + anything importing them must load AFTER
// GlobalRegistrator.register() runs.
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CodexApp } = await import("./codex/CodexApp");
const { ROLODEX_LIST } = await import("./RolodexApp");

const content: CodexContent = {
  entries: [
    {
      id: "beltran",
      kind: "person",
      name: "Dispatch Officer Miko Beltran",
      aliases: [],
      role: "Junior dispatch officer",
      affiliation: "Union",
      location: "aubade",
      facts: [
        { id: "posting", text: "POSTING: Colonial Escort Desk, Rainier Station." },
        // The shortest annotation in the real served seed (`st-helens.annotations`) — matches
        // `splitAnnotation` and so leaves the numbered RECORD list for the ANNOTATIONS block.
        { id: "annotations", text: 'ANNOTATIONS — M. BELTRAN: "The water advisory stands."' },
      ],
      links: ["aubade"],
    },
    {
      id: "aubade",
      kind: "place",
      name: "Aubade",
      aliases: [],
      facts: [{ id: "status", text: "STATUS: evacuation in progress." }],
      links: ["beltran"],
      chart: { x: -140, y: 30, transits: [{ to: "verdigris", subjective: "6 wk", realtime: "~14 mo" }] },
    },
    {
      id: "verdigris",
      kind: "place",
      name: "Verdigris",
      aliases: [],
      facts: [{ id: "landfall", text: "LANDFALL: in progress." }],
      links: [],
      chart: { x: 120, y: 60 },
    },
  ],
};

/** The rail host's state: the open dossier (`/codex/rolodex/<id>`), or the registry list. */
function Harness({
  initialEntryId = ROLODEX_LIST,
  backdrop,
}: {
  initialTab?: "rolodex";
  initialEntryId?: string;
  /** Present: the GM's host, with the backdrop pin; the harness holds the pinned id the way the session does. */
  backdrop?: { pinned: string | null; pins: Array<string | null> };
}) {
  const [entryId, setEntryId] = useState(initialEntryId);
  const [pinned, setPinned] = useState(backdrop?.pinned ?? null);
  return (
    <CodexApp
      content={content}
      lancers={[]}
      viewer={backdrop ? "gm" : "player"}
      actions={{ onOpenSquad: () => {}, onEditInPilot: () => {} }}
      backdrop={
        backdrop && {
          pinned,
          onPin: (id) => {
            backdrop.pins.push(id);
            setPinned(id);
          },
        }
      }
      viewedEntryId={entryId}
      onSelectEntry={setEntryId}
      onBack={() => setEntryId(ROLODEX_LIST)}
      maxHeight={600}
    />
  );
}

describe("<CodexApp> — the CODEX page's own boundary", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (props: Parameters<typeof Harness>[0]) => {
    act(() => {
      root.render(<Harness {...props} />);
    });
  };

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

  test("one header: no tab strip and no register band — the index and the brief", () => {
    render({ initialTab: "rolodex" });
    // The window: the page rendered its index and its brief.
    expect(container.querySelector(".rlx-spine")).not.toBeNull();
    expect(container.querySelector(".rlx-brief")).not.toBeNull();
    expect(container.querySelectorAll(".gms-tabs, .gms-tab").length).toBe(0);
    expect(container.querySelectorAll(".rlx-band").length).toBe(0);
    expect(container.textContent).not.toContain("ROLODEX.reg");
    // The fold toggle is IN the DOM at any width (a real visual hide/show is CSS's job).
    expect(container.querySelector(".rlx-fold-toggle")).not.toBeNull();
    expect(container.innerHTML).not.toContain("CHART");
  });

  test("LAST KNOWN LOCATION opens the place's file — no chart jump (F5)", () => {
    render({ initialTab: "rolodex", initialEntryId: "beltran" });
    expect(container.querySelector(".rlx-chartjump, .rlx-chartchip")).toBeNull();
    const place = container.querySelector<HTMLButtonElement>(".rlx-placelink")!;
    expect(place.textContent).toBe("AUBADE ›");
    act(() => {
      place.click();
    });
    expect(container.querySelector(".rlx-band-title")?.textContent).toBe("AUBADE");
  });

  test("the GM pins a place as the narrative backdrop from its file, and clears it there (narrative-backdrop 1.2)", () => {
    const pins: Array<string | null> = [];
    render({ initialEntryId: "verdigris", backdrop: { pinned: null, pins } });
    const button = () => container.querySelector<HTMLButtonElement>(".rlx-band-backdrop");
    expect(button()!.textContent).toBe("SET AS BACKDROP");
    expect(button()!.getAttribute("aria-pressed")).toBe("false");
    act(() => button()!.click());
    expect(pins).toEqual(["verdigris"]);
    expect(button()!.textContent).toBe("BACKDROP ▪ CLEAR");
    act(() => button()!.click());
    expect(pins).toEqual(["verdigris", null]);
  });

  test("the backdrop pin is offered only on a place, and only to the GM", () => {
    render({ initialEntryId: "beltran", backdrop: { pinned: null, pins: [] } });
    expect(container.querySelector(".rlx-band-title")?.textContent).toBe("DISPATCH OFFICER MIKO BELTRAN");
    expect(container.querySelector(".rlx-band-backdrop")).toBeNull();
    act(() => root.render(<Harness key="player" initialEntryId="verdigris" />));
    expect(container.querySelector(".rlx-band-title")?.textContent).toBe("VERDIGRIS");
    expect(container.querySelector(".rlx-band-backdrop")).toBeNull();
  });

  test("no control with a reveal semantic exists", () => {
    render({ initialTab: "rolodex", initialEntryId: "beltran" });
    for (const cls of [".rlx-gm-toggle", ".rlx-row--sealed", ".rlx-fact--redacted", ".rlx-fact--gm", ".rlx-fact--prestaged", ".rlx-new", ".rlx-row-tally"]) {
      expect(container.querySelectorAll(cls).length).toBe(0);
    }
    expect(container.innerHTML).not.toMatch(/reveal|redact|sealed|prestage/i);
  });
});

/**
 * The spine's keyboard scheme (`RolodexSpine.tsx`'s module doc), driven through the SAME
 * `<CodexApp>` boundary as the rest of this file — a real `window` keydown, exactly how a
 * user's keystroke arrives. The fixture's flat spine order is `beltran` (PERSONS) →
 * `aubade` → `verdigris` (PLACES), no org/faction/ship group in this content.
 */
describe("<CodexApp> — the spine's keyboard scheme", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (props: Parameters<typeof Harness>[0]) => {
    act(() => {
      root.render(<Harness {...props} />);
    });
  };

  const pressKey = (key: string) => {
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  };

  const rowFor = (name: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>(".rlx-sp-row")).find((r) =>
      r.querySelector(".rlx-sp-name")?.textContent?.includes(name),
    )!;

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

  test("↑↓ move the keyboard cursor across the flat spine order, clamped at both ends", () => {
    render({ initialTab: "rolodex" });
    pressKey("ArrowDown");
    expect(rowFor("Miko Beltran").className).toContain("kb");
    expect(rowFor("Aubade").className).not.toContain("kb");

    pressKey("ArrowDown");
    expect(rowFor("Miko Beltran").className).not.toContain("kb");
    expect(rowFor("Aubade").className).toContain("kb");

    pressKey("ArrowUp");
    expect(rowFor("Miko Beltran").className).toContain("kb");
    // ↑ at the very top is a clamp, not a wrap past the end of the list.
    pressKey("ArrowUp");
    expect(rowFor("Miko Beltran").className).toContain("kb");
  });

  test("selection (the reader's open file) and the keyboard cursor are two distinct marks", () => {
    render({ initialTab: "rolodex", initialEntryId: "beltran" });
    pressKey("ArrowDown"); // cursor -> beltran
    pressKey("ArrowDown"); // cursor -> aubade
    const beltranRow = rowFor("Miko Beltran");
    const aubadeRow = rowFor("Aubade");
    // beltran is SELECTED (the open file) but the cursor has moved off it onto aubade.
    expect(beltranRow.className).toContain("on");
    expect(beltranRow.className).not.toContain("kb");
    expect(aubadeRow.className).toContain("kb");
    expect(aubadeRow.className).not.toContain("on");
  });

  test("Enter opens whatever the cursor sits on", () => {
    render({ initialTab: "rolodex" });
    pressKey("ArrowDown"); // -> beltran
    pressKey("ArrowDown"); // -> aubade
    pressKey("Enter");
    expect(container.querySelector(".rlx-band-title")?.textContent).toBe("AUBADE");
    expect(container.querySelector(".rlx-card")).not.toBeNull();
  });

  test("/ focuses the search field", () => {
    render({ initialTab: "rolodex" });
    const search = container.querySelector<HTMLInputElement>(".rlx-sp-search-input")!;
    expect(document.activeElement).not.toBe(search);
    pressKey("/");
    expect(document.activeElement).toBe(search);
  });

  test("Escape blurs the active element — pops focus off the spine", () => {
    render({ initialTab: "rolodex" });
    const search = container.querySelector<HTMLInputElement>(".rlx-sp-search-input")!;
    pressKey("/");
    expect(document.activeElement).toBe(search);
    pressKey("Escape");
    expect(document.activeElement).not.toBe(search);
  });

  test("1–6 toggle the class-filter chips, narrowing the visible rows", () => {
    render({ initialTab: "rolodex" });
    expect(container.querySelectorAll(".rlx-sp-row").length).toBe(3);

    pressKey("2"); // PERSON — `1` is LANCER, which this fixture has none of
    expect(container.querySelectorAll(".rlx-sp-row").length).toBe(1);
    expect(rowFor("Miko Beltran")).toBeDefined();
    const personChip = Array.from(container.querySelectorAll(".rlx-sp-chip")).find((c) => c.textContent === "PERSON")!;
    expect(personChip.className).toContain("on");

    pressKey("2"); // toggled back off
    expect(container.querySelectorAll(".rlx-sp-row").length).toBe(3);
    expect(personChip.className).not.toContain("on");
  });

  test("digits typed INTO the search field type the character rather than toggling a filter", () => {
    render({ initialTab: "rolodex" });
    const search = container.querySelector<HTMLInputElement>(".rlx-sp-search-input")!;
    act(() => {
      search.focus();
      // Dispatched FROM the focused input (bubbling up to the `window` listener), not from
      // `window` directly — `isTextEntry` reads `e.target`, and a window-originated synthetic
      // event's target is `window` itself regardless of what has focus. This is what makes the
      // gate's `e.target` check meaningful rather than a no-op in this test.
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true, cancelable: true }));
    });
    expect(container.querySelectorAll(".rlx-sp-row").length).toBe(3); // unfiltered — no chip armed
    const personChip = Array.from(container.querySelectorAll(".rlx-sp-chip")).find((c) => c.textContent === "PERSON")!;
    expect(personChip.className).not.toContain("on");
  });

});

/**
 * The `<860px` fold toggle (`CodexApp.tsx`'s own `spineOpen` state) — a real visual fold is CSS's
 * job (container queries), so this only proves the JS side: the toggle flips the overlay class,
 * opening the spine moves focus onto it, and picking a file closes the spine overlay.
 */
describe("<CodexApp> — the fold toggles (Phase 8a)", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (props: Parameters<typeof Harness>[0]) => {
    act(() => {
      root.render(<Harness {...props} />);
    });
  };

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

  test("☰ INDEX toggles `.rlx-spine--open` and moves focus onto the spine", () => {
    render({ initialTab: "rolodex" });
    const spine = container.querySelector(".rlx-spine")!;
    const toggle = container.querySelector<HTMLButtonElement>(".rlx-fold-toggle")!;
    expect(spine.className).not.toContain("rlx-spine--open");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    act(() => {
      toggle.click();
    });
    expect(spine.className).toContain("rlx-spine--open");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    // "☰ INDEX opens the spine focused" — plan.md §6 Phase 8.
    expect(document.activeElement).toBe(spine);

    act(() => {
      toggle.click();
    });
    expect(spine.className).not.toContain("rlx-spine--open");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  test("Escape closes an open spine overlay, in addition to blurring focus", () => {
    render({ initialTab: "rolodex" });
    const spine = container.querySelector(".rlx-spine")!;
    const toggle = container.querySelector<HTMLButtonElement>(".rlx-fold-toggle")!;
    act(() => {
      toggle.click();
    });
    expect(spine.className).toContain("rlx-spine--open");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(spine.className).not.toContain("rlx-spine--open");
  });

  test("picking a file off the spine closes the overlay it was opened from", () => {
    render({ initialTab: "rolodex" });
    const toggle = container.querySelector<HTMLButtonElement>(".rlx-fold-toggle")!;
    act(() => {
      toggle.click();
    });
    const beltranRow = Array.from(container.querySelectorAll<HTMLButtonElement>(".rlx-sp-row")).find((r) =>
      r.querySelector(".rlx-sp-name")?.textContent?.includes("Miko Beltran"),
    )!;
    act(() => {
      beltranRow.click();
    });
    expect(container.querySelector(".rlx-spine")!.className).not.toContain("rlx-spine--open");
    expect(container.textContent).toContain("DISPATCH OFFICER MIKO BELTRAN");
  });

});

/**
 * Phase 5's RECORD column: an `ANNOTATIONS —` fact (`splitAnnotation`, `codexView.ts`) leaves
 * the numbered RECORD list entirely and becomes its own lifted-out block. The fixture's `beltran`
 * carries one plain record (`posting`) and one annotation (`annotations`, the real served
 * seed's shortest annotation, `st-helens.annotations`'s own text).
 */
describe("<CodexApp> — the RECORD column's prose splits (Phase 5)", () => {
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

  test("an annotation fact does not appear in the numbered RECORD list, and DOES appear in the ANNOTATIONS block", () => {
    act(() => {
      root.render(<Harness initialTab="rolodex" initialEntryId="beltran" />);
    });

    // Establish the positive FIRST: the ANNOTATIONS block is actually rendered, with the
    // fact's own quote and byline — the window the absence check below is meaningful inside.
    const annot = container.querySelector(".rlx-annot");
    expect(annot).not.toBeNull();
    expect(annot!.querySelector(".rlx-annot-quote")?.textContent).toBe('"The water advisory stands."');
    expect(annot!.querySelector(".rlx-annot-byline")?.textContent).toContain("M. BELTRAN");

    // Now the absence: the annotation's own quote text never appears inside the numbered
    // RECORD list (`.rlx-recs`) — only the plain `posting` record does.
    const recs = container.querySelector(".rlx-recs");
    expect(recs).not.toBeNull();
    expect(recs!.textContent).not.toContain("water advisory");
    expect(recs!.querySelectorAll(".rlx-rec").length).toBe(1);
    expect(recs!.textContent).toContain("POSTING");
    expect(recs!.textContent).toContain("Colonial Escort Desk, Rainier Station.");
  });
});

/**
 * Phase 5's left column — the identity plate. `role`/`aliases` are genuinely optional in the
 * schema; this fixture's `aubade` authors neither (nor a `location`), so opening its file
 * exercises all three ledger rows' empty state at once — a case the REAL served seed doesn't
 * currently exercise (every entry there happens to author a `role`), so this fixture is the
 * only place that proves the ledger doesn't collapse or omit a row when its content is absent.
 */
describe("<CodexApp> — the identity plate (Phase 5's left column)", () => {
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

  test("an entry with no role and no aliases still renders a complete ledger, not a collapsed or broken one", () => {
    act(() => {
      root.render(<Harness initialTab="rolodex" initialEntryId="aubade" />);
    });

    // Establish the positive FIRST: the plate actually rendered for this entry, before
    // asserting anything about which cells are empty.
    expect(container.querySelector(".rlx-card")).not.toBeNull();
    expect(container.querySelector(".rlx-idplate-init")?.textContent).toBe("A");
    expect(container.querySelector(".rlx-serial")?.textContent).toContain("UCA/R10");
    expect(container.querySelector(".rlx-serial")?.textContent).toContain("AUBADE");

    // All three ledger rows render — none hidden, none collapsed — each with the shared `—`
    // empty-state mark where `aubade` authors nothing.
    const rows = Array.from(container.querySelectorAll(".rlx-lrow"));
    expect(rows.length).toBe(3);
    expect(
      rows.map((r) => ({
        label: r.querySelector(".rlx-lcell")?.textContent,
        body: r.querySelector(".rlx-lbody")?.textContent,
      })),
    ).toEqual([
      { label: "STANDING", body: "—" },
      { label: "ALSO KNOWN AS", body: "—" },
      { label: "LAST KNOWN LOCATION", body: "—" },
    ]);
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
