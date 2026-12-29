/**
 * The **rendered** PROTOCOL badge on the shared action column (`action-ordering-audit` 3.1, D5).
 *
 * **Why the render tier.** The descriptor has carried `cost: "Protocol"` since the registry was
 * written, and the grid still did not say so, because a core row renders `category` as its chip and
 * nothing else. `granted-action-usage-limits` P3 and `cf502b62` each shipped a correctly-derived
 * descriptor field that NO render site read, so the badge is asserted against real rendered DOM
 * (`.unit-sheet-arow` → its name / chip / badge spans).
 *
 * **The mech is no longer here.** `token-command-menu` Phase 4 retired the mech sheet's QUICK / FULL
 * grid, where the reported confusion (Engage COMP/CON vs Overcharge, both "SUPPORT") lived. The
 * mech's Protocol identity is now the command menu's: `commandMenu.test.ts` pins the same pairs on
 * the tree (Engage COMP/CON a Protocol, Overcharge a Free action; Power Up a Protocol, Initiative a
 * Free action) and `TokenCommandMenu.render.test.tsx` pins the rendered Protocol glyph. The NPC and
 * pilot bodies still render their grids through {@link UnitActionColumn}, which is what this file
 * covers, plus the pure fold.
 *
 * **Every case is a PAIR.** A lone "the badge is there" passes against a badge sprayed on every row;
 * a lone absence is the hollow-negative class `CLAUDE.md` names.
 *
 * Mirrors `frontend/src/routes/home/fictionOnlyChip.render.test.tsx`'s happy-dom / react-dom
 * module-load-order discipline (register the DOM globals BEFORE any hoisted react import).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `frontend/src/domRealmContainment.pin.test.ts` (the pin that enforces the pair).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";

// Deferred `import()`s — `react-dom` feature-detects `window`/`document` at MODULE-LOAD time, so a
// static import would hoist above `GlobalRegistrator.register()`.
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { UnitActionColumn, protocolBadge, isProtocolCost } = await import("./unitActions");

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

afterAll(() => {
  if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.unregister();
});

/** Mount a node and return its rendered text. */
function renderText(node: ReturnType<typeof createElement>): string {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host.textContent ?? "";
}

/**
 * One rendered action row, read off the real DOM rather than off `textContent` positions — so
 * "the badge is on THIS row" is a structural fact, not an index comparison that a reordered grid
 * could satisfy by accident.
 */
type Row = { name: string; chip: string | null; badge: string | null };

/** Every action row currently mounted, in document order. */
function rows(): Row[] {
  return [...(host?.querySelectorAll(".unit-sheet-arow") ?? [])].map((el) => ({
    name: el.querySelector(".unit-sheet-arow-name")?.textContent ?? "",
    chip: el.querySelector(".unit-sheet-arow-cat")?.textContent ?? null,
    badge: el.querySelector(".unit-sheet-arow-badge")?.textContent ?? null,
  }));
}

/** The one row with this name — throws (rather than silently passing) if the fixture stopped rendering it. */
function row(name: string): Row {
  const hit = rows().filter((r) => r.name === name);
  if (hit.length !== 1) throw new Error(`expected exactly one "${name}" row, found ${hit.length} of ${rows().length}`);
  return hit[0]!;
}

/** Every row currently carrying a PROTOCOL badge, by name. */
function protocolBadgedRowNames(): string[] {
  return rows().filter((r) => r.badge?.includes("PROTOCOL")).map((r) => r.name);
}

describe("the badge reaches every body through the one shared column component", () => {
  test("UnitActionColumn renders the badge for an advisory Protocol view and not for its Quick twin", () => {
    // The Pilot and NPC bodies render their grids through THIS component, so this is the seam that
    // carries the badge to both. It is exercised directly because neither path has real Protocol
    // content to reach it with today: `NPC_ACTIONS` has no Protocol/Free core row, no shipped
    // `npc_feature` authors `activation: "Protocol"`, and `lancer-data`'s `pilot_gear.json` has none
    // either (checked 2026-08-28). The views below are the exact `UnitActionView` shape those bodies mint.
    const views = [
      { id: "x:0", name: "Some Protocol", cost: "Protocol", category: "GRANTED", blurb: "", live: false, usedUp: false, valueLabel: null, granted: true, resolvable: false },
      { id: "y:0", name: "Some Quick Thing", cost: "Quick", category: "GRANTED", blurb: "", live: false, usedUp: false, valueLabel: null, granted: true, resolvable: false },
    ];
    renderText(
      createElement(UnitActionColumn, {
        title: "QUICK",
        tone: "quick" as const,
        actions: views,
        combatantId: "c1" as never,
        available: true,
        availLabel: "2 LEFT",
        canControl: true,
      }),
    );
    expect(row("Some Protocol").badge).toBe("PROTOCOL");
    expect(row("Some Quick Thing").badge).toBeNull();
    expect(protocolBadgedRowNames()).toEqual(["Some Protocol"]);
  });
});

describe("protocolBadge — the pure fold", () => {
  test("case- and whitespace-insensitive, because the registry mints `cost` from three differently-cased sources", () => {
    // `MECH_ACTIONS`' literal, `lancer-data`'s capitalised `activation`, and a pack overlay's
    // lower-case one through `activationCost`. A `=== "Protocol"` compare would drop the third.
    expect(isProtocolCost("Protocol")).toBe(true);
    expect(isProtocolCost("protocol")).toBe(true);
    expect(isProtocolCost(" Protocol ")).toBe(true);
    expect(isProtocolCost("Free")).toBe(false);
    expect(isProtocolCost("Quick")).toBe(false);
    expect(isProtocolCost("Granted")).toBe(false);
  });

  test("a non-Protocol cost passes its label through UNCHANGED — including a null one", () => {
    expect(protocolBadge("SPD 4", "Quick")).toBe("SPD 4");
    expect(protocolBadge("FREE — SPD 4", "Free")).toBe("FREE — SPD 4");
    expect(protocolBadge(null, "Free")).toBeNull();
  });

  test("a Protocol with no value reads PROTOCOL alone; one with a value keeps the figure", () => {
    expect(protocolBadge(null, "Protocol")).toBe("PROTOCOL");
    expect(protocolBadge("SPD 4", "protocol")).toBe("PROTOCOL — SPD 4");
  });
});
