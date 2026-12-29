/**
 * Render tests for the narrative backdrop's DOM (`narrative-backdrop` 1.3/1.4), in the
 * `@happy-dom/global-registrator` + `react-dom/client` idiom with a fake `GameSession` pushed
 * through `GameSessionContext` and the codex seeded into the query cache. happy-dom has no WebGL, so
 * the backdrop here takes its no-GL path: the type alone, which is also what this file proves.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a matched pair (see `GmSlots.flow.test.tsx`'s header and
// `frontend/src/domRealmContainment.pin.test.ts`).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { CodexContent, CodexEntry } from "@lancer-vtt/domain";
import type { GameSession } from "../../../../lib/game/useGameSession";
import type { Root } from "react-dom/client";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { GameSessionContext } = await import("../../../../lib/game/GameSessionProvider");
const { WORLD_CODEX_QUERY_KEY } = await import("../../../../lib/codex/useWorldCodex");
const { NarrativeBackdrop } = await import("./NarrativeBackdrop");
const { BackdropSceneRow } = await import("./BackdropSceneRow");

const verdigris: CodexEntry = {
  id: "verdigris",
  kind: "place",
  name: "Verdigris",
  aliases: ["C-621c"],
  role: "Charter world",
  affiliation: "Union",
  chart: { x: 0, y: 0, designation: "C-621c · CHARTER AC-2", ratified: false },
  facts: [{ id: "charter", text: "COLONIAL CHARTER: world C-621c, star C-621, Ring 10 // Cascade Line." }],
  links: [],
};
const codex: CodexContent = { entries: [verdigris] };

/** Only the fields these components read; the rest of `GameSession` is never touched here. */
function session(backdrop: string | null, onSet: (id: string | null) => void = () => {}): GameSession {
  return { backdrop, setBackdrop: (id: string | null) => (onSet(id), true) } as Partial<GameSession> as GameSession;
}

describe("narrative backdrop DOM", () => {
  let container: HTMLDivElement;
  let root: Root;
  const render = (node: React.ReactNode, s: GameSession) => {
    const client = new QueryClient();
    client.setQueryData(WORLD_CODEX_QUERY_KEY, codex);
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <GameSessionContext.Provider value={s}>{node}</GameSessionContext.Provider>
        </QueryClientProvider>,
      ),
    );
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  test("the stage layer prints the codex entry's lines and no stamp; with no WebGL, the type alone", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    render(<NarrativeBackdrop entry={verdigris} covered={false} />, session("verdigris"));
    const layer = container.querySelector(".nb")!;
    expect(layer.getAttribute("aria-label")).toBe("Backdrop: Verdigris");
    expect(layer.querySelector(".nb-name")!.textContent).toBe("Verdigris");
    expect(layer.querySelector(".nb-designation")!.textContent).toBe("C-621c · CHARTER AC-2");
    expect(Array.from(layer.querySelectorAll(".nb-details span"), (s) => s.textContent)).toEqual(["RING 10", "CASCADE LINE"]);
    expect(layer.querySelector(".nb-stamp")).toBeNull();
    expect(container.querySelector<HTMLElement>(".nb-canvas")!.hidden).toBe(true);
    expect(layer.getAttribute("data-planet")).toBe("verdigris");
    warn.mockRestore();
  });

  test("the layer carries the entry's planet look: Aubade its own, any other place the generic world", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const place = (id: string, name: string): CodexEntry => ({ ...verdigris, id, name, aliases: [], chart: undefined, facts: [] });
    render(<NarrativeBackdrop entry={place("aubade", "Aubade")} covered={false} />, session("aubade"));
    expect(container.querySelector(".nb")!.getAttribute("data-planet")).toBe("aubade");
    render(<NarrativeBackdrop key="st-helens" entry={place("st-helens", "St. Helens")} covered={false} />, session("st-helens"));
    expect(container.querySelector(".nb")!.getAttribute("data-planet")).toBe("generic");
    warn.mockRestore();
  });

  test("the Director's line names the pinned world and CLEAR clears it; with none it says where to pin one", () => {
    const sets: Array<string | null> = [];
    render(<BackdropSceneRow />, session("verdigris", (id) => sets.push(id)));
    expect(container.querySelector(".bdrow-name")!.textContent).toBe("Verdigris");
    act(() => container.querySelector<HTMLButtonElement>(".bdrow-clear")!.click());
    expect(sets).toEqual([null]);

    render(<BackdropSceneRow />, session(null));
    expect(container.querySelector(".bdrow-clear")).toBeNull();
    expect(container.querySelector(".bdrow-none")!.textContent).toContain("CODEX");
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
