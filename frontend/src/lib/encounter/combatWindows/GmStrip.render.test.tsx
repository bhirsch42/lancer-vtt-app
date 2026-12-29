/**
 * The GM strip (`unit-sheet-redesign` Phase 6): its trays, the per-window tray memory across a
 * close and reopen, the strip's absence for a player, and AS PLAYERS SEE IT hiding HP while
 * `showEnemyHp` is off. The sheet cases mount the real `InspectorBody` under the two contexts it
 * reads.
 *
 * Mirrors `UnitSheet.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, projectForDisplay, squareCell, type Combatant, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import { SEED_OVERLAY } from "@lancer-vtt/rules";
import type { UseEncounter } from "../useEncounter";
import type { UseRoster } from "../../roster/useRemoteRoster";
import type { AutoplayBotControls } from "../autoplayBot";
import type { CompendiumState } from "../../compendium";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { GmStrip } = await import("./GmStrip");
const { InspectorBody } = await import("./InspectorBody");
const { CompendiumContext } = await import("../../CompendiumProvider");
const { GameSessionContext } = await import("../../game/GameSessionProvider");

const compendium = loadCoreCompendium();

let root: Root | undefined;
let host: HTMLDivElement | undefined;

/** Mount `element`, or re-render it in place when a root is already up. */
function render(element: React.ReactElement): HTMLDivElement {
  if (!host) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(element));
  return host;
}

function unmount() {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
}

afterEach(unmount);

afterAll(() => {
  if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.unregister();
});

const click = (el: Element | null) => {
  if (!el) throw new Error("nothing to click");
  act(() => (el as HTMLElement).click());
};
const button = (el: Element, name: string) => Array.from(el.querySelectorAll("button")).find((b) => b.textContent === name) ?? null;
const openTray = (el: Element) => el.querySelector(".unit-sheet-tray")?.getAttribute("data-tray") ?? null;

describe("GmStrip", () => {
  const strip = (windowKey: string) =>
    createElement(GmStrip, { windowKey, summary: "OWNER GM · CLASS", trays: { rule: createElement("p", null, "rule tray"), damage: createElement("p", null, "damage tray") } });

  test("a button opens its tray, a second press closes it, and one tray is open at a time", () => {
    const el = render(strip("t-toggle"));
    expect(openTray(el)).toBeNull();
    expect(Array.from(el.querySelectorAll(".unit-sheet-gm-btn"), (b) => b.textContent)).toEqual(["RULE", "DAMAGE"]);
    expect(el.querySelector(".unit-sheet-gm-sum")?.textContent).toBe("OWNER GM · CLASS");
    click(button(el, "RULE"));
    expect(openTray(el)).toBe("rule");
    click(button(el, "DAMAGE"));
    expect(openTray(el)).toBe("damage");
    expect(el.querySelectorAll(".unit-sheet-tray").length).toBe(1);
    click(button(el, "DAMAGE"));
    expect(openTray(el)).toBeNull();
  });

  test("the open tray survives the window closing and reopening, per window", () => {
    click(button(render(strip("t-memory")), "RULE"));
    unmount();
    expect(openTray(render(strip("t-memory")))).toBe("rule");
    unmount();
    // Another window starts with no tray open.
    expect(openTray(render(strip("t-other")))).toBeNull();
    unmount();
    // Closing the tray is remembered too.
    click(button(render(strip("t-memory")), "RULE"));
    unmount();
    expect(openTray(render(strip("t-memory")))).toBeNull();
  });
});

function npc(id: string, hp: number): Combatant {
  return {
    id,
    kind: "npc",
    name: "Berserker",
    tier: 1,
    base: { maxHp: 12, maxHeat: 6, armor: 1, evasion: 8, edef: 6, speed: 5, size: 1, allegiance: "npc" },
    current: { hp, heat: 0 },
    statuses: [],
    pos: squareCell(3, 3),
    controllerSlotId: null,
    disclosure: "full",
  };
}

function arena(c: Combatant): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("e", "e", "2d-square"), { type: "add_combatant", actorId: "gm", combatant: c })).state;
}

const COMPENDIUM_STATE = { compendium, loadingPersisted: false, errors: [], overlay: SEED_OVERLAY, loadingOverlay: false } as unknown as CompendiumState;
const SESSION = { savedRulings: [], saveRuling: () => {} } as never;

function sheet(c: Combatant, state: EncounterState, isGm: boolean) {
  const role = isGm ? "gm" : "player";
  return createElement(
    CompendiumContext.Provider,
    { value: COMPENDIUM_STATE },
    createElement(
      GameSessionContext.Provider,
      { value: SESSION },
      createElement(InspectorBody, {
        combatant: projectForDisplay({ combatant: c, viewerSlot: isGm ? "gm" : "p1", role, state }),
        state,
        actorId: isGm ? "gm" : "p1",
        encounter: { isGm, dispatch: (_: EncounterCommand) => ({ ok: true }), sendIntent: () => true } as unknown as UseEncounter,
        roster: { state: null, dispatch: () => ({ ok: true }) } as unknown as UseRoster,
        aim: null,
        setAim: () => {},
        onSelfActivate: () => {},
        fireAt: () => {},
        onError: () => {},
        error: null,
        canControl: isGm,
        canEditBase: isGm,
        canConceal: isGm,
        isGm,
        bot: { state: { phase: "idle" }, busy: false, playActivation: () => {}, playSide: () => {}, resume: () => {}, dismiss: () => {} } as AutoplayBotControls,
        onOpenDice: null,
        slots: [{ id: "gm", name: "GM", role: "gm" }, { id: "p1", name: "Cade", role: "player" }],
      }),
    ),
  );
}

const hpText = (el: Element) => el.querySelector('.unit-sheet-vital[data-vital="hp"] .unit-sheet-vital-num')?.textContent?.replace(/\s+/g, " ").trim();

describe("the GM strip on a unit sheet", () => {
  test("the GM's sheet ends with the strip; a player's has none", () => {
    const c = npc("strip-who", 7);
    const s = arena(c);
    const gm = render(sheet(c, s, true));
    expect(gm.querySelector(".unit-sheet")!.lastElementChild!.classList.contains("unit-sheet-gm")).toBe(true);
    expect(Array.from(gm.querySelectorAll(".unit-sheet-gm-btn"), (b) => b.textContent)).toEqual(["RULE", "DAMAGE", "REVEAL", "CONTROL", "MORE"]);
    expect(gm.querySelector(".unit-sheet-gm-sum")?.textContent).toBe("OWNER GM · FULL");
    // No CONTROL band outside the sheet any more: CONTROL is a tray.
    expect(gm.querySelector(".cw-control-band")).toBeNull();
    unmount();
    const player = render(sheet(c, s, false));
    expect(player.querySelector(".unit-sheet-dossier")).not.toBeNull();
    expect(player.querySelector(".unit-sheet-gm")).toBeNull();
  });

  test("AS PLAYERS SEE IT shows the masked card without HP while showEnemyHp is off, and keeps the strip", () => {
    const c = npc("strip-preview", 7);
    const s = arena(c);
    const el = render(sheet(c, s, true));
    expect(hpText(el)).toBe("7 / 12");
    click(button(el, "REVEAL"));
    click(button(el, "AS PLAYERS SEE IT"));
    expect(el.querySelector(".unit-sheet-dossier")).not.toBeNull();
    expect(el.querySelector(".unit-sheet-preview-band")?.textContent).toContain("AS PLAYERS SEE IT");
    expect(hpText(el)).toBe("?? / 12");
    // Display only: no stepper on the previewed card, and the strip, with REVEAL still open, stays.
    expect(el.querySelectorAll("button.unit-sheet-step").length).toBe(0);
    expect(openTray(el)).toBe("reveal");
    click(button(el, "AS PLAYERS SEE IT"));
    expect(el.querySelector(".unit-sheet-dossier")).toBeNull();
    expect(hpText(el)).toBe("7 / 12");
  });

  test("AS PLAYERS SEE IT follows showEnemyHp: on, the preview shows HP", () => {
    const c = npc("strip-preview-hp", 7);
    const s = { ...arena(c), showEnemyHp: true };
    const el = render(sheet(c, s, true));
    click(button(el, "REVEAL"));
    click(button(el, "AS PLAYERS SEE IT"));
    expect(el.querySelector(".unit-sheet-dossier")).not.toBeNull();
    expect(hpText(el)).toBe("7 / 12");
  });
});
