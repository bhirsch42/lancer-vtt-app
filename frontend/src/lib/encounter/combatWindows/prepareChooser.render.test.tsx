/**
 * The **rendered** PREPARE composer — the browser arming surface
 * (`projects/prepare-hold-browser-arming.md` Phase 1, RAW Core pp. 71–72).
 *
 * **Why this is at the render tier and not the component tier.**
 * `frontend/src/lib/encounter/prepareGesture.test.ts` already drives the gesture and asserts the
 * wire bytes, and `combatWindowsChoosers.test.ts` already drives {@link classifySkirmishCard}. What
 * neither can see is whether any render site *reads* them — the failure `pre-activation-affordances`
 * D8 recorded twice in this corner of the tree (a correctly-derived descriptor field that no row
 * rendered). So every assertion below is against real rendered DOM, driven by real clicks and real
 * typing: the mech's and the NPC's composer are the one the token command menu's Prepare card hosts
 * (`token-command-menu` Phase 4 retired the mech sheet's grid, `npc-command-menu` 3.2 the NPC's).
 * The card is fed exactly what `TokenCommandMenuHost` feeds it:
 * the real {@link unitActionData} descriptors and the chooser aim the menu's Prepare row arms
 * (`commandMenuActions.ts`' `CHOOSER_AIMS`, pinned by `commandMenuActions.test.ts`), with the
 * {@link PrepareChooser} shell for its × (the menu's card has its own back / cancel).
 *
 * **Nothing about the content is injected.** The mech is the real
 * `mf_standard_pattern_i_everest` off `loadCoreCompendium()` through the real `spawnMech`, carrying
 * the real `mw_howitzer` (GMS Heavy: ARCING / INACCURATE / LOADING / **ORDNANCE**) in a Heavy mount
 * beside a real `mw_assault_rifle`; the turn is driven by the real `add_combatant` / `place_token` /
 * `activate_unit` / `move_token` reducers, never a hand-built budget. The NPC is a real `spawnNpc`
 * over a synthetic class block, the idiom `deploy.test.ts` established because the free/core data
 * ships no NPC classes.
 *
 * **The `aim` draft is real React state, not a prop the test sets.** Each mount wraps the surface in
 * {@link ArmedBody}, which owns `aim`/`setAim` exactly as `CombatApp` does — so picking a verb goes
 * through the radio group's own `onChange` and picking a card through {@link WeaponCard}'s own
 * `onToggle`.
 *
 * **Every greyed assertion is PAIRED, in the same mount.** A lone "the button is disabled" passes
 * against a composer that is disabled forever, which is worse than the gap being closed. So each
 * case asserts the disabled state beside the enabling click that clears it, or beside a sibling
 * control that is genuinely live in the same rendered chooser.
 *
 * Mirrors `ordnanceWindow.render.test.tsx`'s happy-dom / react-dom module-load-order discipline
 * (register the DOM globals BEFORE any hoisted react import) and reuses its Everest fixture.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `frontend/src/domRealmContainment.pin.test.ts` (the pin that enforces the pair).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, projectForDisplay, squareCell, weaponInstanceKey, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { SEED_OVERLAY, spawnMech, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";
import type { AutoplayBotControls } from "../autoplayBot";
import type { ActionDraft } from "../combatInspector";
import type { UseEncounter } from "../useEncounter";

// Deferred `import()`s — `react-dom` feature-detects `window`/`document` at MODULE-LOAD time, so a
// static import would hoist above `GlobalRegistrator.register()`.
const { act, createElement, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MechInspectorBody } = await import("./MechInspectorBody");
const { unitSheetIdentity } = await import("./UnitSheet");
const { PrepareChooser } = await import("./PrepareChooser");
const { unitActionData } = await import("./useUnitActionModel");
const { GameSessionContext } = await import("../../game/GameSessionProvider");

const compendium: Compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
/** The real GMS Heavy cannon — ARCING / INACCURATE / LOADING / **ORDNANCE**, the tag case (d) turns on. */
const HOWITZER = "mw_howitzer";
/** Its no-Ordnance neighbour on the same mech: the control card in the Ordnance pair. */
const RIFLE = "mw_assault_rifle";

/**
 * A minimal authenticated GM session. Nothing here reads it — the bodies mount `RulingPalette`,
 * which calls `useGameSessionContext()` unconditionally, so the provider is required to mount at
 * all. Shape mirrors `protocolBadge.render.test.tsx`'s own `fakeSession`.
 */
function fakeSession() {
  return {
    status: "authenticated", reclaiming: false, slotList: null, actorId: "actor-1",
    selectedPilotId: null, token: "tok", role: "gm", hostKey: null, viewState: null,
    slots: [], tableScene: { kind: "narrative" }, activeEncounterId: null, passwordSet: false,
    savedRulings: [], saveRuling: () => {}, deleteSavedRuling: () => {},
    rejectReason: null, kickReason: null, feed: [], feedBaselineTs: 0, decisions: {},
    postChat: () => {}, selectPilot: () => {}, deselectPilot: () => {}, joinSlot: () => {},
    joinAsGm: () => {}, setTableScene: () => true, defineSlot: () => null,
    setSlotRole: () => {}, removeSlot: () => {}, setRoomPassword: () => {},
    sendFx: () => {}, setView: () => {}, forget: () => {},
  } as never;
}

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

/** Synthetic NPC class — the free/core data ships none (`deploy.test.ts`'s own `grunt`). */
const GRUNT: NpcClassBlock = {
  id: "npcc_grunt",
  name: "Test Grunt",
  stats: { hp: [6, 10, 14], evasion: [8, 10, 12], edef: 8, armor: 1, speed: 4, size: 1, save: 10 },
};

/** The real Everest, placed and mid-turn in a real encounter. Nothing about the budget is hand-built. */
function everestInPlay(): EncounterState {
  const r = spawnMech({ combatantId: "m", pilotData: everestPilot(), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawnMech failed: ${r.error}`);
  let state = emptyEncounter("enc", "Arena");
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: r.value })).state;
  state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "m", to: squareCell(0, 0) })).state;
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "m" })).state;
}

/** One real space of real tactical movement — the gesture that closes the Ordnance window. */
function afterMoving(state: EncounterState): EncounterState {
  return unwrap(applyEncounter(state, { type: "move_token", actorId: "gm", combatantId: "m", to: squareCell(1, 0) })).state;
}

/**
 * A real tier-1 grunt, placed and mid-turn — the NPC half of the verb-derivation pair. The Everest
 * is in the encounter too and takes the opening turn, because `activeSide` opens on `pc` and only
 * `end_turn` flips it: an NPC cannot be activated on the PC side's turn, and reaching the NPC's turn
 * through the real reducers beats overriding `activation` wholesale with `set_activation`.
 */
function gruntInPlay(): EncounterState {
  const mech = spawnMech({ combatantId: "m", pilotData: everestPilot(), mechIdx: 0, compendium });
  if (!mech.ok) throw new Error(`spawnMech failed: ${mech.error}`);
  const r = spawnNpc({ combatantId: "n", npcClass: GRUNT, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed: ${r.error}`);
  let state = emptyEncounter("enc", "Arena");
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: mech.value })).state;
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: r.value })).state;
  state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "m", to: squareCell(0, 0) })).state;
  state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "n", to: squareCell(4, 0) })).state;
  state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "m" })).state;
  state = unwrap(applyEncounter(state, { type: "end_turn", actorId: "gm", combatantId: "m" })).state;
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "n" })).state;
}

/**
 * The inert host props. This file asserts nothing about dispatch — the composer's own PREPARE
 * button is never pressed (that is `prepareGesture.test.ts`'s tier, where the wire bytes are the
 * subject) — so a bare cast is honest here rather than a mock that could drift.
 */
const encounterStub = {
  dispatch: () => {},
  sendIntent: () => {},
  dispatchGesture: () => Promise.resolve({ ok: true }),
} as unknown as UseEncounter;
const botStub = {
  state: { phase: "idle" },
  busy: false,
  playActivation: () => {},
  playSide: () => {},
  resume: () => {},
  dismiss: () => {},
} as unknown as AutoplayBotControls;

/** The chooser aim the command menu's Prepare row arms (`commandMenuActions.ts`' `CHOOSER_AIMS.prepare`). */
const MENU_PREPARE_AIM = (attackerId: string): ActionDraft => ({ attackerId, mode: "prepare", readiedActionId: "", weaponId: "", triggerText: "" });

/** `mech` / `npc`: the command menu's Prepare card on that unit. `sheet`: the mech's sheet (the PREPARED panel). */
type Surface = "mech" | "sheet" | "npc";

/**
 * The surface under test with a REAL `aim` draft — `CombatApp`'s own `useState` pair, lifted into
 * the test. The composer is the command menu's Prepare card, armed as the menu's row arms it and fed
 * the unit's real model descriptors; the mech's sheet carries the armed hold's PREPARED panel.
 */
function ArmedBody({ body, combatant, state }: { body: Surface; combatant: Combatant; state: EncounterState }) {
  const [aim, setAim] = useState<ActionDraft | null>(body === "sheet" ? null : MENU_PREPARE_AIM(combatant.id));
  if (body !== "sheet") {
    if (aim?.mode !== "prepare") return null;
    const { descriptors } = unitActionData({ combatant, state, actorId: "actor-1", isGm: true, canControl: true, compendium, overlay: SEED_OVERLAY, loadingOverlay: false });
    return createElement(PrepareChooser, { combatant, state, actions: descriptors, aim, setAim, onPrepare: () => {} });
  }
  const common = {
    combatant,
    state,
    actorId: "actor-1",
    encounter: encounterStub,
    aim,
    setAim,
    onSelfActivate: () => {},
    fireAt: () => {},
    canControl: true,
    canConceal: false,
    isGm: true,
    bot: botStub,
    error: null,
    compendium,
    overlay: SEED_OVERLAY,
    loadingOverlay: false,
    identity: unitSheetIdentity({ combatant: projectForDisplay({ combatant, viewerSlot: "gm", role: "gm", state }), compendium, pilots: {}, slots: [] }),
  };
  return createElement(MechInspectorBody, { ...common, onOpenDice: null } as never);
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

function mount(body: Surface, state: EncounterState, combatantId: string): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(
        GameSessionContext.Provider,
        { value: fakeSession() },
        createElement(ArmedBody, { body, combatant: state.combatants[combatantId]!, state }),
      ),
    ),
  );
}

function click(el: Element): void {
  act(() => (el as HTMLElement).click());
}

/** The mounted PREPARE composer, or `null` when nothing is armed. */
function chooser(): Element | null {
  return host?.querySelector('[aria-label="Prepare"]') ?? null;
}

/** The composer's verb switcher, in rendered order — the D4 filter's output, read off the DOM. */
function verbs(): string[] {
  return [...(chooser()?.querySelectorAll(".brutalist-rgroup-input") ?? [])].map(
    (el) => el.getAttribute("aria-label") ?? "",
  );
}

function pickVerb(name: string): void {
  const hit = [...(chooser()?.querySelectorAll(".brutalist-rgroup-input") ?? [])].find(
    (el) => el.getAttribute("aria-label") === name,
  );
  if (!hit) throw new Error(`no "${name}" verb segment among [${verbs().join(", ")}]`);
  click(hit);
}

/** One rendered weapon card, read structurally off the real DOM (`ordnanceWindow.render.test.tsx`'s own reader). */
type Card = { el: Element; name: string; dmg: string; disabled: boolean; title: string };

function cards(): Card[] {
  return [...(chooser()?.querySelectorAll(".skirmish-hud-wpn") ?? [])].map((el) => ({
    el,
    name: el.querySelector(".skirmish-hud-wpn-name")?.textContent ?? "",
    dmg: el.querySelector(".skirmish-hud-wpn-dmg")?.textContent ?? "",
    disabled: (el as HTMLButtonElement).disabled,
    title: el.getAttribute("title") ?? "",
  }));
}

function card(name: string): Card {
  const hit = cards().filter((c) => c.name === name);
  if (hit.length !== 1) throw new Error(`expected exactly one "${name}" card, found ${hit.length} of ${cards().length}`);
  return hit[0]!;
}

/** The composer's commit button — the affordance mirror of `checkPreparableHold` + the CLI's `--trigger` refusal. */
function prepareButton(): HTMLButtonElement {
  const btn = chooser()?.querySelector('[aria-label="fire prepare"]');
  if (!btn) throw new Error("the PREPARE composer is not mounted");
  return btn as HTMLButtonElement;
}

/**
 * Type into the trigger textarea through React's own `onChange`. The native value setter is what
 * makes React see the change (its value tracker swallows a plain `el.value = …`) — the idiom
 * `MechSheetEdit.draftText.test.tsx` and `RulingPaletteDamage.flow.test.tsx` both use.
 */
function typeTrigger(text: string): void {
  const el = chooser()?.querySelector('[aria-label="prepare trigger"]') as HTMLTextAreaElement;
  if (!el) throw new Error("the trigger field is not mounted");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("(a) the menu's Prepare card composes the mech's hold", () => {
  test("the card opens armed and its × disarms it — the draft is real state, not a one-way latch", () => {
    mount("mech", everestInPlay(), "m");
    expect(chooser()).not.toBeNull();
    click(chooser()!.querySelector('[aria-label="cancel prepare"]')!);
    expect(chooser()).toBeNull();
  });

  test("the mech's verb list is DERIVED: Skirmish / Ram / Grapple / Quick Tech, and no Improvised Attack (D5)", () => {
    mount("mech", everestInPlay(), "m");
    // Improvised Attack IS in `PREPARABLE_ACTION_IDS` and the CLI accepts it, but it is a FULL
    // action (`mechActions.ts`, core book :3247/:3811) — the `cost === "Quick"` conjunct is the only
    // thing keeping it out, and nothing else on this surface would show its absence.
    expect(verbs().sort()).toEqual(["Grapple", "Quick Tech", "Ram", "Skirmish"]);
    // Boost is a live Quick action in the same descriptors, so its absence is a filter fact.
    expect(verbs()).not.toContain("Boost");
    expect(verbs()).not.toContain("Improvised Attack");
  });
});

describe("(b) the commit button mirrors the engine's walls", () => {
  test("disabled with no verb, still disabled with a verb but no trigger, enabled once both are set (Ram)", () => {
    mount("mech", everestInPlay(), "m");

    expect(prepareButton().disabled).toBe(true);
    expect(prepareButton().getAttribute("title")).toContain("Pick the quick action");

    // Ram carries no weapon at all (its `act_ram` is implied by the verb), so this isolates the
    // trigger wall from the weapon one.
    pickVerb("Ram");
    expect(prepareButton().disabled).toBe(true);
    expect(prepareButton().getAttribute("title")).toContain("Describe the trigger");

    typeTrigger("When the door opens, then ram whoever comes through");
    expect(prepareButton().disabled).toBe(false);

    // …and the wall is real, not a one-way latch: blanking the trigger re-disables it. A hold with
    // a whitespace-only trigger is refused by the CLI too (`vPrepare` requires `--trigger`).
    typeTrigger("   ");
    expect(prepareButton().disabled).toBe(true);
  });
});

describe("(c) a Skirmish hold must name its weapon", () => {
  test("Skirmish with a trigger but no card stays disabled; picking the Rifle enables it", () => {
    mount("mech", everestInPlay(), "m");
    typeTrigger("When they break cover, then shoot");

    pickVerb("Skirmish");
    // `checkPreparableHold` REQUIRES a named weapon for a skirmish hold; the button mirrors that
    // rather than sending a command the room answers with "Skirmish requires naming the weapon".
    expect(prepareButton().disabled).toBe(true);
    expect(prepareButton().getAttribute("title")).toContain("must name the weapon");

    click(card("Assault Rifle").el);
    expect(prepareButton().disabled).toBe(false);

    // The pair's other half: switching to a verb that takes no weapon clears the card (`pickVerb`
    // resets `weaponId`) and the button stays live off the trigger alone.
    pickVerb("Ram");
    expect(cards()).toEqual([]);
    expect(prepareButton().disabled).toBe(false);
  });
});

describe("(d) the Ordnance window greys the same card it greys at fire time", () => {
  test("after one real space of movement the Howitzer card is disabled + annotated; the Rifle beside it is not", () => {
    // RAW p.105: an Ordnance weapon may only be used before its user moves or acts. `prepare` is
    // gated by that same window (`checkPreparableHold` → the Ordnance arm), so arming a held
    // Skirmish with the Howitzer after moving is refused — and the card has to say so up front.
    mount("mech", afterMoving(everestInPlay()), "m");
    pickVerb("Skirmish");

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

  test("on a virgin turn the SAME Howitzer card is armable — the window is a window, not a ban", () => {
    mount("mech", everestInPlay(), "m");
    pickVerb("Skirmish");
    expect(card("Howitzer").disabled).toBe(false);
    expect(card("Howitzer").dmg).toBe("2d6 EXP"); // the real damage line, not a state word
    expect(card("Assault Rifle").disabled).toBe(false);
  });
});

describe("(D9) the PREPARED panel names the verb and weapon that are held", () => {
  /** The Rifle's real `weaponInstanceKey` — a mount/slot pair (`"1:0"`), never the compendium id. */
  function rifleKey(state: EncounterState): string {
    const w = (state.combatants["m"]!.base.weapons ?? []).find((x) => x.id === RIFLE);
    if (!w) throw new Error("the Everest fixture stopped carrying the Assault Rifle");
    return weaponInstanceKey(w);
  }

  /** Arm a hold through the REAL `prepare` reducer — the same command the composer dispatches. */
  function holding(state: EncounterState, held: { readiedActionId: string; weapon?: string; triggerText: string }): EncounterState {
    return unwrap(applyEncounter(state, { type: "prepare", actorId: "gm", combatantId: "m", held })).state;
  }

  test("a Skirmish hold reads 'Skirmish · Assault Rifle'; a Ram hold in the same panel reads the verb alone", () => {
    const state = everestInPlay();
    mount("sheet", holding(state, { readiedActionId: "skirmish", weapon: rifleKey(state), triggerText: "When they break cover, then shoot" }), "m");
    // The weapon is resolved off `base.weapons` by instance key — the raw `held.weapon` ("1:0") is
    // what the engine stores and is exactly what a player cannot read.
    expect(host!.querySelector(".unit-sheet-hold-verb")?.textContent).toBe("Skirmish · Assault Rifle");
    // A core attack-shaped hold keeps RELEASE NOW live.
    const release = [...host!.querySelectorAll(".unit-sheet-hold-btn")].find((b) => b.textContent === "RELEASE NOW")!;
    expect((release as HTMLButtonElement).disabled).toBe(false);

    // The pair: a verb that names no weapon must not render a dangling separator.
    if (root) act(() => root!.unmount());
    host?.remove();
    mount("sheet", holding(everestInPlay(), { readiedActionId: "ram", triggerText: "When it closes, then ram it" }), "m");
    expect(host!.querySelector(".unit-sheet-hold-verb")?.textContent).toBe("Ram");
  });

  test("a hold the browser cannot release keeps DROP but disables RELEASE NOW, and says why", () => {
    // A granted capped action's hold (`decisions/0069` ruling 7's carve-out) can only be armed from
    // the CLI today, and only against a carrier with a frozen round/scene cap — so this one state is
    // hand-built rather than reduced. It is a DISPLAY fixture for synced state the panel renders
    // verbatim; Phase 3 builds both the composer half and the `request_activate` release for it.
    const state = everestInPlay();
    const withGrantedHold: EncounterState = {
      ...state,
      activation: {
        ...state.activation,
        heldActions: { m: { readiedActionId: "ms_smoke_charges:0", triggerText: "When they charge, then smoke" } },
      },
    };
    mount("sheet", withGrantedHold, "m");

    // The verb falls back to the raw id rather than rendering an empty line.
    expect(host!.querySelector(".unit-sheet-hold-verb")?.textContent).toBe("ms_smoke_charges:0");
    const buttons = [...host!.querySelectorAll(".unit-sheet-hold-btn")] as HTMLButtonElement[];
    const release = buttons.find((b) => b.textContent === "RELEASE NOW")!;
    const drop = buttons.find((b) => b.textContent === "DROP")!;
    expect(release.disabled).toBe(true);
    expect(release.getAttribute("title")).toContain("released from the CLI");
    // DROP is id-agnostic (`drop_prepare` takes no action id), so the GM is never stuck with a hold
    // they cannot clear from the browser.
    expect(drop.disabled).toBe(false);
  });
});

describe("(e) the NPC's Prepare card derives its own verb list off the NPC table", () => {
  test("an acting NPC lists Skirmish / Grapple / Ram / Quick Tech and nothing Full or non-preparable", () => {
    // NOTE — the tracker's Validation line for this case reads "Skirmish and Quick Tech only",
    // which contradicts D4's own parenthetical and `npcActions.ts`: NPC Ram and Grapple are
    // `status: "live"` Quick rows and members of `PREPARABLE_ACTION_IDS`, so the derived filter
    // admits them. D4 is right and the Validation line's shorthand was wrong; asserted as derived.
    mount("npc", gruntInPlay(), "n");
    expect(verbs().sort()).toEqual(["Grapple", "Quick Tech", "Ram", "Skirmish"]);
    // The discriminating negatives, all real rows on this same NPC bar: two live Quick actions that
    // are not preparable, and the Full melee attack D5 excludes.
    expect(verbs()).not.toContain("Boost");
    expect(verbs()).not.toContain("Hide");
    expect(verbs()).not.toContain("Search");
    expect(verbs()).not.toContain("Improvised Attack");
    expect(verbs()).not.toContain("Barrage");
  });

  test("a weaponless NPC says so instead of offering an enabled Skirmish hold", () => {
    // The risk the tracker names: NPC weapons freeze into `base.weapons` at spawn, and this grunt
    // has none — so a Skirmish hold has no weapon to name and the room would refuse it.
    mount("npc", gruntInPlay(), "n");
    typeTrigger("When it steps into the open, then shoot");
    pickVerb("Skirmish");
    expect(cards()).toEqual([]);
    expect(chooser()!.querySelector(".skirmish-hud-empty")?.textContent).toContain("NO WEAPONS");
    expect(prepareButton().disabled).toBe(true);
    // The pair: the same NPC CAN hold a Ram, which needs no weapon — so the disabled button above
    // is about the missing weapon, not about the composer being inert on NPCs.
    pickVerb("Ram");
    expect(prepareButton().disabled).toBe(false);
  });
});
