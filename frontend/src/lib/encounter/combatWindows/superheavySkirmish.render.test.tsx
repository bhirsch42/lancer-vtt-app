/**
 * The **rendered** Superheavy greying on the Skirmish chooser (roadmap `ai-barrage-superheavy`).
 * Core p.70: "SUPERHEAVY weapons are too cumbersome to use in a SKIRMISH, and can only be fired as
 * part of a BARRAGE"; the room refuses the shot (`checkSuperheavySkirmish`). The card must say so
 * before the click, and the Barrage chooser must still offer the weapon.
 *
 * The mech is the real Everest off `loadCoreCompendium()` through the real `spawnMech`, carrying
 * the real `mw_cyclone_pulse_rifle` (size Superheavy) beside a real `mw_assault_rifle`, the control
 * card that proves the chooser mounted with a live card list.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { attackMounts, spawnMech } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";

// Deferred: react-dom feature-detects `window` at module-load time.
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SkirmishChooser } = await import("./SkirmishChooser");
const { BarrageChooser } = await import("./BarrageChooser");

const compendium = loadCoreCompendium();

function everestInPlay(): EncounterState {
  const pilot = {
    id: "p1", callsign: "RAVEN", name: "Test Pilot", level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {},
    mechs: [{
      id: "m1", name: "Everest One", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0,
      loadouts: [{ id: "l1", name: "Default", systems: [], mounts: [
        { type: "Heavy", slots: [{ weaponId: "mw_cyclone_pulse_rifle" }] },
        { type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] },
      ] }],
    }],
    owner: "actor-1",
  } as unknown as PilotData;
  const r = spawnMech({ combatantId: "m", pilotData: pilot, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawnMech failed: ${r.error}`);
  let state = emptyEncounter("enc", "Arena");
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: r.value })).state;
  state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "m", to: squareCell(0, 0) })).state;
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "m" })).state;
}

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

function mount(node: ReturnType<typeof createElement>): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

function card(name: string): { dmg: string; disabled: boolean; title: string } {
  const hit = [...(host?.querySelectorAll(".skirmish-hud-wpn") ?? [])].filter((el) => el.querySelector(".skirmish-hud-wpn-name")?.textContent === name);
  if (hit.length !== 1) throw new Error(`expected exactly one "${name}" card, found ${hit.length}`);
  const el = hit[0]!;
  return { dmg: el.querySelector(".skirmish-hud-wpn-dmg")?.textContent ?? "", disabled: (el as HTMLButtonElement).disabled, title: el.getAttribute("title") ?? "" };
}

describe("a Superheavy on the Skirmish chooser", () => {
  test("its card is DISABLED with BARRAGE ONLY and the room's own reason; the rifle beside it is armable", () => {
    const state = everestInPlay();
    const c: Combatant = state.combatants["m"]!;
    mount(createElement(SkirmishChooser, {
      combatant: c, state,
      aim: { attackerId: "m", mode: "skirmish", weaponId: "", profileId: "", accuracy: 0 },
      setAim: () => {}, onEndAttack: () => {}, onFire: () => {},
    } as never));

    const cyclone = card("Cyclone Pulse Rifle");
    expect(cyclone.disabled).toBe(true);
    expect(cyclone.dmg).toBe("BARRAGE ONLY");
    expect(cyclone.title).toBe("Cyclone Pulse Rifle is a Superheavy weapon — it can only be fired as part of a Barrage (Core p.70)");
    expect(card("Assault Rifle").disabled).toBe(false);
  });

  test("the Barrage chooser still offers it", () => {
    const state = everestInPlay();
    const c: Combatant = state.combatants["m"]!;
    const mounts = [attackMounts(state, "m")[0]!.key];
    mount(createElement(BarrageChooser, {
      combatant: c, state,
      aim: { attackerId: "m", mode: "barrage", weaponId: "", profileId: "", accuracy: 0, mounts },
      setAim: () => {}, onEndAttack: () => {},
    } as never));

    expect(card("Cyclone Pulse Rifle").disabled).toBe(false);
  });
});
