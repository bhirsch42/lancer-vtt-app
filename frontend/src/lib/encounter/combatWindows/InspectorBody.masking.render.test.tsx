/**
 * `InspectorBody`'s routing for a unit a player receives masked or HP-hidden, past the `kind ===
 * "npc"` branch. A mech or pilot spawns pc-side, but `set_controller`'s `allegiance` (the CLI's
 * `--side npc`) moves one to the npc side, where a player without the view grant gets it masked
 * like any hostile; a drone or deployable stamped npc-side does the same. The inspector must render
 * the masked view, never throw from `assertUnmasked` (`decisions/0179`: control without visibility
 * cannot fire).
 *
 * Mirrors `ObjectInspectorBody.render.test.tsx`'s happy-dom / react-dom module-load-order
 * discipline.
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
const { InspectorBody } = await import("./InspectorBody");
const { CompendiumContext } = await import("../../CompendiumProvider");
const { GameSessionContext } = await import("../../game/GameSessionProvider");

const compendium = loadCoreCompendium();

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function render(element: React.ReactElement): HTMLDivElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(element));
  return host;
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

afterAll(() => {
  if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.unregister();
});

const COMPENDIUM_STATE = { compendium, loadingPersisted: false, errors: [], overlay: SEED_OVERLAY, loadingOverlay: false } as unknown as CompendiumState;
const SESSION = { savedRulings: [], saveRuling: () => {} } as never;

/** An npc-side unit, GM-owned, that p1 co-drives (CTRL) when `ctrl` and never sees through (no EYES). */
function hostile(args: { kind: Combatant["kind"]; ctrl: boolean; disclosure?: Combatant["disclosure"] }): Combatant {
  return {
    id: "U",
    kind: args.kind,
    name: "Turncoat",
    ...(args.kind === "mech" ? { sourceRef: "mf_standard_pattern_i_everest" } : {}),
    base: { maxHp: 12, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "npc" },
    current: { hp: 9, heat: 2 },
    statuses: [],
    pos: squareCell(1, 1),
    controllerSlotId: null,
    ...(args.ctrl ? { coControllerSlotIds: ["p1"] } : {}),
    ...(args.disclosure ? { disclosure: args.disclosure } : {}),
  };
}

function arena(c: Combatant): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("e", "e", "2d-square"), { type: "add_combatant", actorId: "gm", combatant: c })).state;
}

/** p1's inspector on `c`, with `canControl` as the host derives it from the CTRL grant. */
function playerSheet(c: Combatant) {
  const state = arena(c);
  const canControl = c.coControllerSlotIds?.includes("p1") ?? false;
  return createElement(
    CompendiumContext.Provider,
    { value: COMPENDIUM_STATE },
    createElement(
      GameSessionContext.Provider,
      { value: SESSION },
      createElement(InspectorBody, {
        combatant: projectForDisplay({ combatant: state.combatants[c.id]!, viewerSlot: "p1", role: "player", state }),
        state,
        actorId: "p1",
        encounter: { isGm: false, dispatch: (_: EncounterCommand) => ({ ok: true }), sendIntent: () => true } as unknown as UseEncounter,
        roster: { state: null, dispatch: () => ({ ok: true }) } as unknown as UseRoster,
        aim: null,
        setAim: () => {},
        onSelfActivate: () => {},
        fireAt: () => {},
        onError: () => {},
        error: null,
        canControl,
        canEditBase: false,
        canConceal: false,
        isGm: false,
        bot: { state: { phase: "idle" }, busy: false, playActivation: () => {}, playSide: () => {}, resume: () => {}, dismiss: () => {} } as AutoplayBotControls,
        onOpenDice: null,
        slots: [{ id: "gm", name: "GM", role: "gm" }, { id: "p1", name: "Cade", role: "player" }],
      }),
    ),
  );
}

const count = (el: Element, selector: string) => el.querySelectorAll(selector).length;

describe("a player's inspector on an npc-side unit it receives masked", () => {
  test("an npc-side mech, CTRL without EYES: the dossier with the granted turn fold, not a throw", () => {
    const el = render(playerSheet(hostile({ kind: "mech", ctrl: true })));
    expect(count(el, ".unit-sheet-dossier")).toBe(1);
    expect(count(el, '.unit-sheet-state [aria-label="granted turn"]')).toBe(1);
  });

  test("an npc-side mech, no grants: the dossier, no granted fold", () => {
    const el = render(playerSheet(hostile({ kind: "mech", ctrl: false })));
    expect(count(el, ".unit-sheet-dossier")).toBe(1);
    expect(count(el, '.unit-sheet-state [aria-label="granted turn"]')).toBe(0);
  });

  test("an npc-side mech at FULL with enemy HP hidden, CTRL without EYES: the dossier", () => {
    const el = render(playerSheet(hostile({ kind: "mech", ctrl: true, disclosure: "full" })));
    expect(count(el, ".unit-sheet-dossier")).toBe(1);
  });

  test("an npc-side pilot, CTRL without EYES: the dossier", () => {
    const el = render(playerSheet(hostile({ kind: "pilot", ctrl: true })));
    expect(count(el, ".unit-sheet-dossier")).toBe(1);
  });

  test("an npc-side drone at FULL with enemy HP hidden, CTRL without EYES: the object sheet, read-only", () => {
    const el = render(playerSheet(hostile({ kind: "drone", ctrl: true, disclosure: "full" })));
    expect(count(el, ".unit-sheet-object")).toBe(1);
    expect(count(el, ".cw-actionbar")).toBe(0);
    expect(count(el, ".cw-status-form")).toBe(0);
  });
});
