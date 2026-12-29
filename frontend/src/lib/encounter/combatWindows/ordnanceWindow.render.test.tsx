/**
 * The **rendered** ORDNANCE greying on the weapon choosers (`action-ordering-audit` 3.2, D5, RAW
 * Core p.105).
 *
 * **Why this is at the render tier and not the classifier tier.** `combatWindowsChoosers.test.ts`
 * already drives {@link classifySkirmishCard}/{@link classifyBarrageSlot} directly and proves the
 * verdict is derived correctly. That is exactly the evidence this project was warned twice not to
 * settle for: `granted-action-usage-limits` P3 and `cf502b62` each shipped a correctly-derived
 * descriptor field that **no render site read at all**, both times in this same corner of the tree,
 * and no classifier-tier test can see that. So every assertion below is against the real DOM the
 * real {@link SkirmishChooser}/{@link BarrageChooser} produce — the card's `disabled` attribute and
 * the word in its damage slot — not against the classifier's return value.
 *
 * **Nothing about the content is injected.** The mech is the real `mf_standard_pattern_i_everest`
 * off `loadCoreCompendium()` through the real `spawnMech`, carrying the real `mw_howitzer` (GMS
 * Heavy: ARCING / INACCURATE / LOADING / **ORDNANCE**) in a Heavy mount beside a real
 * `mw_assault_rifle` with no Ordnance tag. The turn is driven by the real reducers — `add_combatant`
 * / `place_token` / `activate_unit` / `move_token` / `grant_overcharge` — never a hand-built budget.
 *
 * **Every greyed assertion is PAIRED, in the same mount.** A lone "the Howitzer is disabled" passes
 * against a chooser that disables the Howitzer forever, which is a worse bug than the one being
 * fixed: an Ordnance weapon IS legal at the top of the turn, and that is the whole point of the tag.
 * So each case asserts the Howitzer's state beside the **Assault Rifle's** in the same rendered
 * chooser — the positive that establishes the window (the chooser genuinely mounted, its other card
 * is genuinely enabled), so a greyed Howitzer can only be attributed to the gate under test.
 *
 * Mirrors `protocolBadge.render.test.tsx`'s happy-dom / react-dom module-load-order discipline
 * (register the DOM globals BEFORE any hoisted react import).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `frontend/src/domRealmContainment.pin.test.ts` (the pin that enforces the pair).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { attackMounts, spawnMech } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";

// Deferred `import()`s — `react-dom` feature-detects `window`/`document` at MODULE-LOAD time, so a
// static import would hoist above `GlobalRegistrator.register()`.
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SkirmishChooser } = await import("./SkirmishChooser");
const { BarrageChooser } = await import("./BarrageChooser");

const compendium: Compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
/** The real GMS Heavy cannon this whole project was reported against — ARCING / INACCURATE / LOADING / ORDNANCE. */
const HOWITZER = "mw_howitzer";
/** Its no-Ordnance neighbour on the same mech: the control card in every pair below. */
const RIFLE = "mw_assault_rifle";

function everestPilot(): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Everest One",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [
          {
            id: "l1",
            name: "Default",
            mounts: [
              { type: "Heavy", slots: [{ weaponId: HOWITZER }] },
              { type: "Main", slots: [{ weaponId: RIFLE }] },
            ],
            systems: [],
          },
        ],
      },
    ],
    owner: "actor-1",
  } as unknown as PilotData;
}

/** The real Everest, placed and mid-turn in a real encounter. Nothing about the budget is hand-built. */
function everestInPlay(): EncounterState {
  const r = spawnMech({ combatantId: "m", pilotData: everestPilot(), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawnMech failed: ${r.error}`);
  let state = emptyEncounter("enc", "Arena");
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: r.value })).state;
  state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "m", to: squareCell(0, 0) })).state;
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "m" })).state;
}

/** One real space of real tactical movement — the gesture the developer actually made before the Howitzer refused. */
function afterMoving(state: EncounterState): EncounterState {
  return unwrap(applyEncounter(state, { type: "move_token", actorId: "gm", combatantId: "m", to: squareCell(1, 0) })).state;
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

/** The armed Skirmish chooser for this mech — `reaction` flips it to the Overwatch arm. */
function skirmish(state: EncounterState, reaction = false) {
  const c: Combatant = state.combatants["m"]!;
  return createElement(SkirmishChooser, {
    combatant: c,
    state,
    aim: { attackerId: "m", mode: "skirmish", weaponId: "", profileId: "", accuracy: 0, ...(reaction ? { reaction: true } : {}) },
    setAim: () => {},
    onEndAttack: () => {},
    onFire: () => {},
  } as never);
}

/** The armed Barrage chooser for this mech. */
function barrage(state: EncounterState) {
  const c: Combatant = state.combatants["m"]!;
  return createElement(BarrageChooser, {
    combatant: c,
    state,
    // Every mount committed (R7), so a card greys only for its own reason.
    aim: { attackerId: "m", mode: "barrage", weaponId: "", profileId: "", accuracy: 0, mounts: attackMounts(state, "m").map((m) => m.key) },
    setAim: () => {},
    onEndAttack: () => {},
  } as never);
}

/**
 * One rendered weapon card, read structurally off the real DOM rather than off the chooser's whole
 * `textContent` — so "the Howitzer is greyed" is a fact about that card's own button, not an
 * ordering coincidence that a reordered card list could satisfy by accident.
 */
type Card = { name: string; dmg: string; disabled: boolean; title: string };

function cards(): Card[] {
  return [...(host?.querySelectorAll(".skirmish-hud-wpn") ?? [])].map((el) => ({
    name: el.querySelector(".skirmish-hud-wpn-name")?.textContent ?? "",
    dmg: el.querySelector(".skirmish-hud-wpn-dmg")?.textContent ?? "",
    disabled: (el as HTMLButtonElement).disabled,
    title: el.getAttribute("title") ?? "",
  }));
}

/** The one card with this name — throws (rather than passing quietly) if the fixture stopped rendering it. */
function card(name: string): Card {
  const hit = cards().filter((c) => c.name === name);
  if (hit.length !== 1) throw new Error(`expected exactly one "${name}" card, found ${hit.length} of ${cards().length}`);
  return hit[0]!;
}

describe("the SKIRMISH chooser shows the Ordnance window BEFORE the click", () => {
  test("virgin turn: the real Howitzer card is armable, exactly like the rifle beside it", () => {
    // The positive half of every pair below. If this ever goes red the greying has become
    // unconditional, which breaks the tag rather than surfacing it.
    mount(skirmish(everestInPlay()));
    expect(card("Howitzer").disabled).toBe(false);
    expect(card("Howitzer").dmg).toBe("2d6 EXP"); // the real damage line, not a state word
    expect(card("Assault Rifle").disabled).toBe(false);
  });

  test("after one real space of movement the Howitzer is DISABLED + annotated; the rifle in the same chooser is not", () => {
    mount(skirmish(afterMoving(everestInPlay())));

    const howitzer = card("Howitzer");
    expect(howitzer.disabled).toBe(true);
    expect(howitzer.dmg).toBe("WINDOW CLOSED");
    expect(howitzer.title).toContain("is Ordnance");
    expect(howitzer.title).toContain("window has closed");

    // The window that makes the assertion above mean something: the chooser really mounted with a
    // live card list, and the ONLY thing that changed for the Howitzer is the Ordnance tag.
    const rifle = card("Assault Rifle");
    expect(rifle.disabled).toBe(false);
    expect(rifle.dmg).toBe("1d6 KIN");
  });

  test("OVERCHARGE does NOT grey it — the window is COST-KEYED (tracker D1)", () => {
    // Overcharge buys a Quick action with heat. It spends no action points and no movement, so RAW's
    // "before the user moves or takes any other actions" is untouched. A greyed card here is the
    // precise regression Phase 1's spend counter exists to prevent, and it is what shipped before it.
    const state = unwrap(applyEncounter(everestInPlay(), { type: "grant_overcharge", actorId: "gm", combatantId: "m" })).state;
    expect(state.activation.turn.phase === "acting" && state.activation.turn.budget.actions).toBe(3); // the grant really landed
    mount(skirmish(state));
    expect(card("Howitzer").disabled).toBe(false);
    expect(card("Howitzer").dmg).toBe("2d6 EXP");
  });

  test("the OVERWATCH arm greys it flatly, on a virgin turn, where the window itself is wide open", () => {
    // RAW p.105 "…and cannot be used for OVERWATCH" — a different wall (`checkOverwatchRange`), and
    // one the window predicate cannot express: `isTurnVirgin` reads OPEN off the watcher's own turn.
    const state = everestInPlay();
    mount(skirmish(state, true));
    const howitzer = card("Howitzer");
    expect(howitzer.disabled).toBe(true);
    expect(howitzer.dmg).toBe("NO OVERWATCH");
    expect(howitzer.title).toContain("never be used for Overwatch");
    expect(card("Assault Rifle").disabled).toBe(false); // …and Overwatch itself still works
  });
});

describe("the BARRAGE chooser shows the same window", () => {
  test("virgin turn: armable; after a move: DISABLED + annotated, with the Full action still in hand", () => {
    mount(barrage(everestInPlay()));
    expect(card("Howitzer").disabled).toBe(false);
    if (root) act(() => root!.unmount());
    host?.remove();

    // A move costs movement, never action points — the mech still holds the Full action a Barrage
    // needs, which is why this card looked armable and the server refused it anyway.
    const moved = afterMoving(everestInPlay());
    expect(moved.activation.turn.phase === "acting" && moved.activation.turn.budget.actions).toBe(2);
    mount(barrage(moved));
    const howitzer = card("Howitzer");
    expect(howitzer.disabled).toBe(true);
    expect(howitzer.dmg).toBe("WINDOW CLOSED");
    expect(howitzer.title).toContain("is Ordnance");
    expect(card("Assault Rifle").disabled).toBe(false);
  });
});
