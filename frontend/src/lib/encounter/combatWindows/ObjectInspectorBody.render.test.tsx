/**
 * The object sheet (`ObjectInspectorBody`): what an object, a deployable and a drone each show. A
 * tree takes no action, so it has no action bar; an armed deployable and a drone keep theirs. The
 * GM's strip carries REVEAL, DAMAGE, CONTROL and MORE; a player's masked view is the header and a
 * locked note. Mounts the real `InspectorBody` under the two contexts it reads.
 *
 * Mirrors `GmStrip.render.test.tsx`'s happy-dom / react-dom module-load-order discipline, and
 * counts elements rather than asserting `toBeNull` on a live node (a failed `toBeNull` serializes
 * the whole DOM graph and reports as a timeout).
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
import { applyEncounter, emptyEncounter, projectForDisplay, squareCell, type Combatant, type EncounterCommand, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { SEED_OVERLAY, spawnAsset } from "@lancer-vtt/rules";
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

const rifle = (): WeaponProfile => ({
  id: "turret_rifle",
  name: "Turret Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }],
});

function unit(args: { id: string; kind: Combatant["kind"]; weapons?: WeaponProfile[]; allegiance: "pc" | "npc" }): Combatant {
  return {
    id: args.id,
    kind: args.kind,
    name: args.id,
    base: { maxHp: 10, armor: 0, evasion: 6, edef: 6, speed: args.kind === "drone" ? 4 : 0, size: 1, allegiance: args.allegiance, ...(args.weapons && { weapons: args.weapons }) },
    current: { hp: 10 },
    statuses: [],
    pos: squareCell(1, 1),
    controllerSlotId: null,
  };
}

/** A 12x12 arena holding a scale tree (at 6,6, id `tree`) and `extra`. */
function arena(extra: Combatant[]): EncounterState {
  let s = unwrap(applyEncounter(emptyEncounter("e", "e", "2d-square"), { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, unwrap(spawnAsset({ actorId: "gm", assetId: "scale-tree", at: squareCell(6, 6), id: "tree" })).command)).state;
  for (const c of extra) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function sheet(id: string, state: EncounterState, isGm: boolean) {
  const role = isGm ? "gm" : "player";
  return createElement(
    CompendiumContext.Provider,
    { value: COMPENDIUM_STATE },
    createElement(
      GameSessionContext.Provider,
      { value: SESSION },
      createElement(InspectorBody, {
        combatant: projectForDisplay({ combatant: state.combatants[id]!, viewerSlot: isGm ? "gm" : "p1", role, state }),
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

const texts = (el: Element, selector: string) => Array.from(el.querySelectorAll(selector), (n) => (n.textContent ?? "").trim());
const count = (el: Element, selector: string) => el.querySelectorAll(selector).length;

describe("the object sheet", () => {
  test("a scale tree, for the GM: a neutral OBJECT tag, its blurb, EVA/ARM/SIZE, statuses, no actions, and the four GM trays", () => {
    const el = render(sheet("tree", arena([]), true));
    expect(texts(el, ".unit-sheet-side")).toEqual(["OBJECT"]);
    expect(count(el, ".unit-sheet-side.is-neutral")).toBe(1);
    expect(texts(el, ".unit-sheet-kindline")).toEqual(["SIZE 3 · HARD COVER · BLOCKS MOVEMENT · BLOCKS SIGHT"]);
    expect(el.querySelector(".unit-sheet-terse")?.textContent).toContain("A towering scaled trunk");
    expect(texts(el, ".unit-sheet-stat-label")).toEqual(["EVA", "ARM", "SIZE"]);
    expect(count(el, '.unit-sheet-vital[data-vital="hp"]')).toBe(1);
    expect(count(el, 'section[aria-label="statuses"] .cw-status-form')).toBe(1);
    expect(count(el, 'section[aria-label="actions"]')).toBe(0);
    expect(count(el, ".cw-actionbar")).toBe(0);
    expect(texts(el, ".unit-sheet-gm-btn")).toEqual(["DAMAGE", "REVEAL", "CONTROL", "MORE"]);
    expect(el.querySelector(".unit-sheet-gm-sum")?.textContent).toBe("OWNER GM · CLASS");
    // No turn state line on a unit that takes no turns.
    expect(count(el, ".unit-sheet-state")).toBe(0);
  });

  test("an armed deployable keeps Skirmish and Activate; a drone keeps them and its side tag", () => {
    const s = arena([unit({ id: "turret", kind: "deployable", weapons: [rifle()], allegiance: "pc" }), unit({ id: "drone", kind: "drone", allegiance: "pc" })]);
    const turret = render(sheet("turret", s, true));
    expect(texts(turret, ".cw-actionbar button")).toEqual(["Skirmish", "Activate"]);
    expect(texts(turret, ".unit-sheet-side")).toEqual(["DEPLOYABLE"]);
    act(() => root!.unmount());
    host!.remove();
    const drone = render(sheet("drone", s, true));
    expect(texts(drone, ".cw-actionbar button")).toEqual(["Skirmish", "Activate"]);
    expect(texts(drone, ".unit-sheet-side")).toEqual(["ALLY"]);
    expect(texts(drone, ".unit-sheet-stat-label")).toEqual(["EVA", "E-DEF", "SPD", "ARM", "SIZE"]);
  });

  test("a plain object named Hauler Wreck shows the hauler wreck's blurb", () => {
    const wreck = { ...unit({ id: "wreck-2", kind: "object", allegiance: "npc" }), name: "Hauler Wreck", base: { ...unit({ id: "w", kind: "object", allegiance: "npc" }).base, objectProfile: { cover: "hard" as const, blocksMovement: false, moveCost: 2 } } };
    const el = render(sheet("wreck-2", arena([wreck]), true));
    expect(el.querySelector(".unit-sheet-terse")?.textContent).toContain("industrial cargo hauler");
  });

  test("an unarmed deployable has no action bar", () => {
    const el = render(sheet("crate", arena([unit({ id: "crate", kind: "deployable", allegiance: "pc" })]), true));
    expect(count(el, ".cw-actionbar")).toBe(0);
  });

  test("a player sees a masked tree as its header and a locked note: no HP, no statuses, no GM strip", () => {
    const el = render(sheet("tree", arena([]), false));
    expect(count(el, ".unit-sheet-object-masked")).toBe(1);
    expect(count(el, ".unit-sheet-vital")).toBe(0);
    expect(count(el, ".cw-status-form")).toBe(0);
    expect(count(el, ".unit-sheet-gm")).toBe(0);
    expect(texts(el, ".unit-sheet-kindline")).toEqual(["SIZE 3"]);
  });
});
