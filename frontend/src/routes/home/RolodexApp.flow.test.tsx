/**
 * A component-render test at CODEX's content boundary (`RolodexApp`), in `CheatsheetApp.flow.test.tsx`'s
 * idiom (`@happy-dom/global-registrator` + `react-dom/client`). No router or socket is needed:
 * the codex and the lancers arrive as props.
 *
 * `rolodex/codexView.test.ts` and `rolodex/lancers.test.ts` prove the pure lookups. This file
 * proves they are wired into the render (`decisions/0205`): the list state shows the index
 * once and a brief beside it (F2), a file shows NAMED IN and opens its place (F5), and the
 * LANCERS section lists every lancer, filed or not, with a no-record state that depends on who
 * is reading (F6–F8). The component is controlled by `viewedEntryId` and holds no selection of
 * its own.
 *
 * The assertions read the container's text, so what's asserted is what a reader could pull
 * out of the page, not a prop.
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
import type { Lancer } from "./rolodex/lancers";

// Deferred imports: react/react-dom + anything importing them must load AFTER
// GlobalRegistrator.register() runs.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { RolodexApp, ROLODEX_LIST } = await import("./RolodexApp");

// Who cites whom: beltran ← aubade, estrella, guvna; aubade ← beltran, guvna; the Night Guild ←
// beltran; guvna ← estrella; estrella ← nobody. beltran ↔ aubade is mutual.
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
      facts: [{ id: "posting", text: "POSTING: Colonial Escort Desk, Rainier Station." }],
      links: ["aubade", "night-guild"],
    },
    {
      id: "aubade",
      kind: "place",
      name: "Aubade",
      aliases: [],
      facts: [{ id: "status", text: "STATUS: evacuation in progress." }],
      links: ["beltran"],
    },
    {
      id: "estrella",
      kind: "person",
      name: "Premier Pilar Estrella",
      aliases: [],
      role: "Premier of Aubade",
      facts: [{ id: "review", text: "REVIEW: read the service file of every pilot." }],
      links: ["beltran", "guvna"],
    },
    { id: "night-guild", kind: "org", name: "The Night Guild", aliases: [], facts: [], links: [] },
    {
      id: "guvna",
      kind: "person",
      name: "Montgomery Chapman",
      aliases: [],
      role: "Lancer, colonial escort",
      pilot: "p-guvna",
      facts: [{ id: "origin", text: "ORIGIN: landed gentry of old Europe." }],
      links: ["beltran", "aubade"],
    },
  ],
};

const lancer = (pilotId: string, callsign: string, extra: Partial<Lancer> = {}): Lancer => ({
  pilotId,
  callsign,
  name: "",
  player: "Someone",
  level: 0,
  mech: null,
  talents: [],
  triggers: [],
  own: false,
  ...extra,
});

const GUVNA = lancer("p-guvna", "Guvna", {
  name: "Montgomery Chapman",
  player: "Pax",
  background: "Descended from landed gentry.",
  mech: { name: "Armiger", frame: "Everest" },
  triggers: ["Charm", "Investigate"],
});
const WHIZ = lancer("p-whiz", "Whiz", {
  name: "Percival Roundabout",
  player: "Cass",
  background: "A kid who played the Lancer arcade game.",
  mech: { name: "Starfighter", frame: "Everest" },
  talents: ["Hacker", "Ace"],
  level: 0,
});
const SOIL = lancer("p-soil", "Soil", { name: "Sterling", player: "Kit" });
const LANCERS = [GUVNA, SOIL, WHIZ];

type Props = Parameters<typeof RolodexApp>[0];

describe("<RolodexApp> — CODEX's content boundary", () => {
  let container: HTMLDivElement;
  let root: Root;
  const calls: string[] = [];

  const render = (props: Partial<Props> = {}) => {
    act(() => {
      root.render(
        <RolodexApp
          content={content}
          lancers={LANCERS}
          viewer="player"
          actions={{ onOpenSquad: (id) => calls.push(`squad:${id}`), onEditInPilot: (id) => calls.push(`edit:${id}`) }}
          viewedEntryId={ROLODEX_LIST}
          onSelect={(id) => calls.push(`select:${id}`)}
          onBack={() => calls.push("back")}
          spineOpen={false}
          onSpineToggle={() => {}}
          onSpineClose={() => {}}
          hostHeight={600}
          {...props}
        />,
      );
    });
  };
  const text = () => container.textContent ?? "";
  const occurrences = (needle: string) => text().toLowerCase().split(needle.toLowerCase()).length - 1;
  const spineNames = () => Array.from(container.querySelectorAll(".rlx-sp-row .rlx-sp-name")).map((n) => n.textContent);
  const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes(label))!;

  beforeEach(() => {
    calls.length = 0;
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

  describe("nothing open: one list and a brief (F2)", () => {
    test("the index is the only list — a file nobody cites appears once on the page", () => {
      render();
      // The window: the index rendered every file, and the brief is up beside it.
      expect(spineNames()).toContain("The Night Guild");
      expect(container.querySelector(".rlx-brief")).not.toBeNull();
      // Nobody cites Estrella, so the brief doesn't name her, and Soil has no file: each is
      // named exactly once on the page, by its index row.
      expect(occurrences("Premier Pilar Estrella")).toBe(1);
      expect(occurrences("Soil")).toBe(1);
    });

    test("the brief ranks the most-cited files, with how often each is cited", () => {
      render();
      const cards = Array.from(container.querySelectorAll(".rlx-brief-card"));
      expect(cards.map((c) => c.querySelector(".rlx-brief-card-name")?.textContent)).toEqual(["Dispatch Officer Miko Beltran", "Aubade", "The Night Guild", "Guvna"]);
      expect(cards[0]!.querySelector(".rlx-brief-card-foot")?.textContent).toBe("CITED IN 3 FILES · OPEN ›");
      expect(cards[0]!.querySelector(".rlx-brief-card-excerpt")?.textContent).toBe("Colonial Escort Desk, Rainier Station.");
      // A filed lancer's card reads as the lancer.
      expect(cards[3]!.querySelector(".rlx-brief-card-kind")?.textContent).toBe("LANCER · PERSONNEL FILE");
      act(() => {
        (cards[1] as HTMLButtonElement).click();
      });
      expect(calls).toEqual(["select:aubade"]);
    });

    test("a BY CLASS tally narrows the index to that class, and pressing it again clears it", () => {
      render();
      const tally = button("PLACES");
      act(() => {
        tally.click();
      });
      expect(spineNames()).toEqual(["Aubade"]);
      expect(tally.getAttribute("aria-pressed")).toBe("true");
      act(() => {
        tally.click();
      });
      expect(spineNames()).toHaveLength(7);
    });

    test("a dangling id renders exactly what the sentinel does — the brief", () => {
      render({ viewedEntryId: "no-such-entry" });
      const dangling = container.innerHTML;
      expect(container.querySelector(".rlx-brief")).not.toBeNull();
      render({ viewedEntryId: ROLODEX_LIST });
      expect(container.innerHTML).toBe(dangling);
    });

    test("an empty codex with no lancers is NIL RETURN; lancers alone still list", () => {
      render({ content: { entries: [] }, lancers: [] });
      expect(text()).toContain("No records on file");
      render({ content: { entries: [] } });
      expect(spineNames()).toEqual(["Guvna", "Soil", "Whiz"]);
    });
  });

  describe("a file open: places and NAMED IN (F5)", () => {
    test("NAMED IN lists the files citing this one that it doesn't already link to", () => {
      render({ viewedEntryId: "beltran" });
      const groups = Array.from(container.querySelectorAll(".rlx-related"));
      const chips = (label: string) =>
        Array.from(groups.find((g) => g.querySelector(".rlx-record-label")?.textContent === label)?.querySelectorAll(".rlx-linkchip") ?? []).map((c) => c.textContent);
      expect(chips("ASSOCIATED RECORDS")).toEqual(["AUBADE", "THE NIGHT GUILD"]);
      // Aubade cites Beltran too, but it is already an associated record.
      expect(chips("NAMED IN")).toEqual(["PREMIER PILAR ESTRELLA", "MONTGOMERY CHAPMAN"]);
    });

    test("a NAMED IN chip, the place link and ‹ BRIEF each navigate", () => {
      render({ viewedEntryId: "beltran" });
      act(() => {
        button("PREMIER PILAR ESTRELLA").click();
      });
      act(() => {
        container.querySelector<HTMLButtonElement>(".rlx-placelink")!.click();
      });
      act(() => {
        button("‹ BRIEF").click();
      });
      expect(calls).toEqual(["select:estrella", "select:aubade", "back"]);
    });

    test("a file nobody cites has no NAMED IN row", () => {
      render({ viewedEntryId: "estrella" });
      expect(container.querySelector(".rlx-card")).not.toBeNull();
      expect(text()).not.toContain("NAMED IN");
    });
  });

  describe("the LANCERS section (F6–F8)", () => {
    test("every lancer heads the index, filed or not, and a filed lancer's entry leaves PERSONS", () => {
      render();
      const groups = Array.from(container.querySelectorAll(".rlx-sp-group")).map((g) => g.textContent);
      expect(groups[0]).toBe("LANCERS · 3");
      expect(groups[1]).toBe("PERSONS · 2");
      expect(spineNames().slice(0, 3)).toEqual(["Guvna", "Soil", "Whiz"]);
      expect(spineNames()).not.toContain("Montgomery Chapman");
      const tags = Array.from(container.querySelectorAll(".rlx-sp-tag")).map((t) => t.textContent);
      expect(tags).toEqual(["FILED", "NO FILE", "NO FILE"]);
      expect(text()).toContain("CASS · STARFIGHTER");
    });

    test("a filed lancer reads as a personnel file: their own words, the GM's record, and OPEN IN SQUAD", () => {
      render({ viewedEntryId: "guvna" });
      expect(container.querySelector(".rlx-band-title")?.textContent).toBe("GUVNA");
      expect(container.querySelector(".rlx-ownwords-body")?.textContent).toBe("Descended from landed gentry.");
      expect(container.querySelector(".rlx-ownwords-by")?.textContent).toContain("WRITTEN BY PAX");
      expect(container.querySelector(".rlx-recs")?.textContent).toContain("landed gentry of old Europe.");
      expect(container.querySelector(".rlx-norec")).toBeNull();
      const open = container.querySelector<HTMLButtonElement>(".rlx-squad-open")!;
      expect(open.textContent).toContain("OPEN IN SQUAD ›");
      expect(open.textContent).toContain("ARMIGER · EVEREST");
      act(() => {
        open.click();
      });
      expect(calls).toEqual(["squad:p-guvna"]);
    });

    test("the same file reached by its pilot id opens the same lancer", () => {
      render({ viewedEntryId: "p-guvna" });
      expect(container.querySelector(".rlx-band-title")?.textContent).toBe("GUVNA");
      expect(container.querySelector(".rlx-sp-row.on .rlx-sp-name")?.textContent).toBe("Guvna");
    });

    test("for the GM, who has no SQUAD page, the button says PILOT", () => {
      render({ viewedEntryId: "guvna", viewer: "gm" });
      expect(container.querySelector(".rlx-squad-open-label")?.textContent).toBe("OPEN IN PILOT ›");
    });

    test("no record, as the GM: what the build says, and the entry to write naming this pilot", () => {
      render({ viewedEntryId: "p-whiz", viewer: "gm" });
      expect(container.querySelector(".rlx-norec-stamp")?.textContent).toBe("NO RECORD FILED");
      expect(container.querySelector(".rlx-ownwords-body")?.textContent).toBe("A kid who played the Lancer arcade game.");
      expect(text()).toContain("Hacker · Ace");
      expect(text()).toContain("STARFIGHTER · EVEREST");
      expect(text()).toContain("LL0");
      const skeleton = JSON.parse(container.querySelector(".rlx-norec-gm-code")!.textContent!);
      expect(skeleton).toMatchObject({ kind: "person", pilot: "p-whiz", name: "Percival Roundabout" });
      expect(container.querySelector(".rlx-norec-edit")).toBeNull();
      expect(container.querySelector(".rlx-norec-note")).toBeNull();
    });

    test("no record, as the owning player: EDIT IN PILOT, and no GM box", () => {
      render({ viewedEntryId: "p-whiz", lancers: [GUVNA, SOIL, { ...WHIZ, own: true }] });
      expect(container.querySelector(".rlx-norec-stamp")).not.toBeNull();
      expect(container.querySelector(".rlx-norec-gm")).toBeNull();
      act(() => {
        container.querySelector<HTMLButtonElement>(".rlx-norec-edit")!.click();
      });
      expect(calls).toEqual(["edit:p-whiz"]);
    });

    test("no record, as another player: the note, and neither the GM box nor EDIT IN PILOT", () => {
      render({ viewedEntryId: "p-whiz" });
      expect(container.querySelector(".rlx-norec-stamp")).not.toBeNull();
      expect(container.querySelector(".rlx-norec-note")?.textContent).toBe("The GM files these as the campaign learns who Whiz is.");
      expect(container.querySelector(".rlx-norec-gm")).toBeNull();
      expect(container.querySelector(".rlx-norec-edit")).toBeNull();
    });

    test("a lancer with no background and no mech still renders a complete no-record file", () => {
      render({ viewedEntryId: "p-soil" });
      expect(container.querySelector(".rlx-ownwords")).toBeNull();
      expect(container.querySelector(".rlx-norec-stamp")).not.toBeNull();
      expect(text()).toContain("NO MECH ON FILE");
    });
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
