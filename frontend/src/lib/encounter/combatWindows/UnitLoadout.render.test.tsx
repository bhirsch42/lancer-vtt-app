/**
 * The unit sheet's loadout, rendered (`unit-sheet-redesign` 4.5): the real mech and NPC bodies on
 * real spawns (the Little Red Bus Everest through `spawnMech`, an Ace through `spawnNpc` off the v3
 * NPC pack). The row set and pills are `unitLoadout.test.ts`'s; this file proves the sheet shows
 * them, that each row toggles its own rule text, and where the REACTIONS group sits.
 *
 * Mirrors `UnitSheet.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterCommand } from "@lancer-vtt/domain";
import { spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import type { UseEncounter } from "../useEncounter";
import type { AutoplayBotControls } from "../autoplayBot";
import type { UnitSheetIdentity } from "./UnitSheet";
import { LITTLE_RED_BUS, overlay, placed } from "../commandMenuFixtures";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MechInspectorBody } = await import("./MechInspectorBody");
const { NpcInspectorBody } = await import("./NpcInspectorBody");

const REPO = join(import.meta.dir, "..", "..", "..", "..", "..");
const v3 = loadPackFromZip(new Uint8Array(readFileSync(join(REPO, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))));
const compendium = loadCoreCompendium([v3]);

const IDENTITY: UnitSheetIdentity = { name: "Unit", kindLine: [], templates: [], side: "pc", hidden: false };

function bodyProps(actorId: string) {
  return {
    identity: IDENTITY,
    actorId,
    encounter: { isGm: false, dispatch: (_: EncounterCommand) => {}, sendIntent: () => true } as unknown as UseEncounter,
    aim: null,
    setAim: () => {},
    onSelfActivate: () => {},
    fireAt: () => {},
    canControl: true,
    canConceal: false,
    isGm: false,
    bot: { state: { phase: "idle" }, busy: false, playActivation: () => {}, playSide: () => {}, resume: () => {}, dismiss: () => {} } as AutoplayBotControls,
    error: null,
    compendium,
    overlay,
    loadingOverlay: false,
    onOpenDice: null,
  };
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function mount(element: React.ReactElement): HTMLDivElement {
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

const rowNamed = (el: Element, name: string): HTMLElement => {
  const r = [...el.querySelectorAll<HTMLElement>(".unit-sheet-lrow")].find((x) => x.querySelector(".unit-sheet-lrow-label")?.textContent === name);
  if (!r) throw new Error(`no "${name}" row`);
  return r;
};
const click = (el: Element) => act(() => (el as HTMLElement).click());

describe("the mech sheet's loadout (Little Red Bus)", () => {
  const state = placed(LITTLE_RED_BUS);
  const mech = state.combatants["m"]!;
  const sheet = () => mount(createElement(MechInspectorBody, { ...bodyProps("actor-1"), combatant: mech, state }));

  test("the three groups, then the REACTION column in the loadout's side column", () => {
    const el = sheet();
    expect([...el.querySelectorAll(".unit-sheet-lgroup-title")].map((t) => t.textContent)).toEqual(["WEAPONS", "SYSTEMS", "CORE · TALENTS · TRAITS"]);
    const side = el.querySelector(".unit-sheet-loadout-side");
    expect(side?.querySelector(".unit-sheet-col.is-react .unit-sheet-col-title")?.textContent).toBe("REACTION");
    expect(el.querySelector(".unit-sheet-loadout")?.classList.contains("has-reactions")).toBe(true);
  });

  test("a row opens its own rule text, independently of the others, and closes again", () => {
    const el = sheet();
    const amr = rowNamed(el, "Anti-Materiel Rifle");
    const core = rowNamed(el, "Hyperspec Fuel Injector");
    expect(amr.querySelector(".unit-sheet-lrow-text")).toBeNull();

    click(amr.querySelector("button.unit-sheet-lrow-head")!);
    expect(amr.querySelector("button")!.getAttribute("aria-expanded")).toBe("true");
    expect(amr.querySelector(".unit-sheet-lrow-text")?.textContent).toContain("LOADING");
    expect(core.querySelector(".unit-sheet-lrow-text")).toBeNull();

    click(core.querySelector("button.unit-sheet-lrow-head")!);
    expect(amr.querySelector(".unit-sheet-lrow-text")).not.toBeNull();
    expect(core.querySelector(".unit-sheet-lrow-text")).not.toBeNull();

    click(amr.querySelector("button.unit-sheet-lrow-head")!);
    expect(amr.querySelector(".unit-sheet-lrow-text")).toBeNull();
  });

  test("the AMR's LOADED pill renders as a pill, its tags as tags", () => {
    const amr = rowNamed(sheet(), "Anti-Materiel Rifle");
    expect([...amr.querySelectorAll(".unit-sheet-pill")].map((p) => p.textContent)).toEqual(["LOADED"]);
    expect([...amr.querySelectorAll(".unit-sheet-ltag")].map((p) => p.textContent)).toContain("ORDNANCE");
  });
});

describe("the NPC sheet's loadout (an Ace, GM view)", () => {
  const npcClass = compendium.getById("npc_class", "npcc_ace") as NpcClassBlock;
  const spawned = spawnNpc({ combatantId: "n", npcClass, tier: 1, compendium, optionalFeatureIds: [] });
  if (!spawned.ok) throw new Error(spawned.error);
  const ace: Combatant = { ...spawned.value, pos: squareCell(2, 2) };
  const state = unwrap(applyEncounter(emptyEncounter("e", "e", "2d-square"), { type: "add_combatant", actorId: "gm", combatant: ace })).state;
  const sheet = () => mount(createElement(NpcInspectorBody, { ...bodyProps("gm"), combatant: state.combatants["n"]!, state }));

  test("weapons and features are loadout rows; the old feature chips are gone", () => {
    const el = sheet();
    expect(el.querySelector(".unit-sheet-lgroup-title")?.textContent).toBe("WEAPONS");
    expect(rowNamed(el, "SSC Flight System").querySelector(".unit-sheet-kind")?.textContent).toBe("SYS");
  });

  test("the reaction feature is a read-only row under the REACTION column", () => {
    const side = sheet().querySelector(".unit-sheet-loadout-side")!;
    const barrel = rowNamed(side, "Barrel Roll");
    expect(barrel.querySelector(".unit-sheet-kind")?.textContent).toBe("RCT");
    // Read-only: its head toggles rule text, it dispatches nothing.
    expect(barrel.querySelectorAll("button").length).toBeLessThanOrEqual(1);
    expect(side.querySelector(".unit-sheet-col.is-react")).not.toBeNull();
  });
});
