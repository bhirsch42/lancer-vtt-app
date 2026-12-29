/**
 * **COMBAT's dice open the DICE rail page** (`website-shell` 3.3, `decisions/0203` point 5). COMBAT
 * once opened DICE.app as a floating window of its own (`combat-sheet-completeness` 3.1/3.2); on the
 * shell's stage it reaches the shell's DICE page (a player's; the GM's opener seeds the COMMS composer) instead, through `StageControls.openDice`.
 * This file proves the opener (bare, and a sheet's roll buttons) lands on that page, seeded when a
 * stat cell asked, and that a COMBAT with no shell around it offers no roll buttons.
 *
 * The harness composes what `Shell` and `CombatApp` compose: `useRailDice` behind a `StageContext`,
 * COMBAT's `useCombatDice`, and the DICE page's `<DiceApp preselect>` rendered
 * when the rail holds the dice page. The router is replaced by a recorder of the page `open` was
 * handed; `encodeRailPath` turns that into the URL the real `useRail` would navigate to.
 *
 * **No `Bun.serve` here, deliberately.** Nothing rendered here is written by the resolver; what it
 * needs is a mech whose FROZEN BASE is real — the HASE axes a roll button seeds from — and that comes
 * from `spawnMech`, a pure adapter callable without a server. So this file installs the happy-DOM
 * realm the ordinary way (top of file, matched `afterAll` unregister).
 *
 * **The fixture is `spawnMech`'s own output, never a hand-built `base`.** A hand-written base could
 * carry an `engineering` value the adapter never freezes, and every ENGINEERING assertion below would
 * pass while the shipped sheet showed something else. The pilot it spawns from is level 2, HASE
 * 2/1/3/4 all distinct and all different from grit 1, so a cell wired to the wrong axis reads a
 * wrong number instead of coincidentally matching.
 *
 * The containment pair (`REGISTERED_BY_THIS_FILE` + the guarded `afterAll`) is mandatory and pinned
 * by `frontend/src/domRealmContainment.pin.test.ts`; `GmSlots.flow.test.tsx`'s header carries the
 * full mechanism.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom. `register()` is
// process-global and permanent, and a whole `bun test` shard is ONE process, so an unpaired
// registration hands happy-DOM's `Response`/`fetch`/`WebSocket` to every file that runs after this
// one — which reds any later test that re-serves the backend through `Bun.serve`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium } from "@lancer-vtt/compendium";
import { emptyEncounter, type Combatant, type EncounterState, type PilotData, type RosterUndoState } from "@lancer-vtt/domain";
import { spawnMech, type LoadedOverlay } from "@lancer-vtt/rules";
// The single definition of a GRIT / HASE roll caption. Imported here and asserted against the
// rendered DOM, so the combat strip cannot quietly grow a `"HULL"` string literal of its own — the
// drift hole `pilot-view-click-to-roll` step 2.4 closed, which both files' own tests would survive.
import { GRIT_BONUS_LABEL, HASE_BONUS_LABEL, pilotBonusRows } from "../diceBonusRows";
import type { Root } from "react-dom/client";
// Type-only imports are fully erased at compile time (no runtime module evaluation), so they are
// safe above `register()` unlike the dynamic imports below. Importing the REAL exported types means
// a signature change breaks this file's compile rather than drifting silently past it.
import type { PreselectBonus } from "../DiceApp";
import type { GameSession } from "../../../lib/game/useGameSession";
import type { UseRoster } from "../../../lib/roster/useRemoteRoster";
import type { UseEncounter } from "../../../lib/encounter/useEncounter";
import type { AutoplayBotControls } from "../../../lib/encounter/autoplayBot";
import type { RailPage } from "../railState";
import type { StageControls } from "../shell/stageContext";

// Deferred: react/react-dom and anything importing them must load AFTER `register()` (react-dom
// feature-detects `window`/`document` at MODULE-LOAD time, and a static import would hoist above it
// and capture a DOM-less environment).
const { act, useCallback, useMemo, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { GameSessionContext } = await import("../../../lib/game/GameSessionProvider");
const { CompendiumProvider } = await import("../../../lib/CompendiumProvider");
const { MechInspectorBody } = await import("../../../lib/encounter/combatWindows/MechInspectorBody");
const { StatStrip, HaseStatRow, descriptiveStatCells, STAT_ABSENT } = await import(
  "../../../lib/encounter/combatWindows/unitStats"
);
const { DiceApp } = await import("../DiceApp");
const { RAIL_WIDTH, encodeRailPath } = await import("../railState");
const { StageContext } = await import("../shell/stageContext");
const { useRailDice } = await import("../shell/railDice");
const { useCombatDice } = await import("./CombatDice");

const NO_UNDO: RosterUndoState = { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null };

// ─── Fixtures ────────────────────────────────────────────────────────────────────────────────────

/**
 * The pilot every subject here is spawned from. Level 2 (⇒ grit 1) with four **distinct** HASE
 * values, all different from grit, mirroring `burnReadout.flow.test.tsx`'s Phase 2 fixture: a roll
 * button wired to the wrong axis then seeds a wrong number rather than coincidentally matching.
 *
 * It carries one owned skill trigger on purpose. `pilotBonusRows()` yields GRIT + four HASE + every
 * owned trigger, and the combat sheet deliberately rolls only the first two groups — a mech does not
 * roll a narrative trigger. Without a trigger on the fixture, the set-equality pin below would be
 * asserting that an empty filter removed nothing.
 */
function everestPilotData(): PilotData {
  return {
    id: "p-spawn",
    callsign: "KETTLE",
    name: "Spawn Subject",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 3, eng: 4 },
    skills: { sk_assault: 1 },
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m-spawn",
        name: "Spawned Everest",
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "gm",
  };
}

const compendium = loadCoreCompendium();
const spawnSource = everestPilotData();

/** The subject: a REAL `spawnMech` output against the real core compendium. Never a hand-built base. */
function spawnSubject(pilot: PilotData = spawnSource, combatantId = "spawn-mech"): Combatant {
  const res = spawnMech({ combatantId, pilotData: pilot, mechIdx: 0, compendium });
  if (!res.ok) throw new Error(`spawnMech failed: ${JSON.stringify(res)}`);
  return res.value;
}

const spawnedMech = spawnSubject();

/** A real `EncounterState` (the domain's own constructor) holding the subject — the body reads it for turn/activation. */
function stateWith(c: Combatant): EncounterState {
  const s = emptyEncounter("enc-dice", "Dice Window Proof");
  return { ...s, combatants: { ...s.combatants, [c.id]: c }, order: [...s.order, c.id] };
}

const encounterState = stateWith(spawnedMech);

/** A minimal `UseRoster` carrying the fixture pilot — read-only for DiceApp's row picker. */
function rosterWith(pilot: PilotData): UseRoster {
  return {
    loading: false,
    state: { schemaVersion: 1, pilots: { [pilot.id]: pilot } },
    computed: {},
    dispatch: () => ({ ok: true, value: undefined }),
    undo: () => false,
    redo: () => false,
    undoState: () => NO_UNDO,
  };
}

/**
 * A type-complete fake `GameSession`, authenticated and idle. `selectedPilotId` is what decides
 * whether DICE.app resolves a pilot at all, so it is a parameter rather than a constant: the D2 test
 * needs it set, and the bare-open tests do not care.
 */
function fakeSession(selectedPilotId: string | null): GameSession {
  return {
    status: "authenticated",
    reclaiming: false,
    linkDown: false,
    linkStale: false,
    reconnect: () => {},
    slotList: null,
    actorId: "player-1",
    selectedPilotId,
    token: "tok",
    role: "player",
    hostKey: null,
    viewState: null,
    slots: [],
    playerBanner: null,
    tableScene: { kind: "narrative" },
    activeEncounterId: null,
    backdrop: null,
    passwordSet: false,
    savedRulings: [],
    saveRuling: () => true,
    deleteSavedRuling: () => true,
    rejectReason: null,
    kickReason: null,
    feed: [],
    feedBaselineTs: 0,
    decisions: {},
    dismissDecision: () => {},
    postChat: () => true,
    selectPilot: () => {},
    deselectPilot: () => {},
    joinSlot: () => {},
    joinAsGm: () => {},
    setTableScene: () => true,
    setBackdrop: () => true,
    defineSlot: () => null,
    setSlotRole: () => true,
    removeSlot: () => true,
    setRoomPassword: () => true,
    sendFx: () => true,
    setView: () => true,
    forget: () => {},
  };
}

/**
 * The inert prop bundle `MechInspectorBody` needs, minus `onOpenDice` (the subject). `isGm: false` +
 * `canControl: false` keeps `RulingPalette` / `AdvisorPanel` / `AutoplayControls` unmounted, so the
 * subject stays the stat band — the same reduction `burnReadout.flow.test.tsx`'s `inertProps` makes.
 */
function inertProps() {
  return {
    actorId: "gm",
    encounter: { dispatch: () => ({ ok: true, value: undefined }), sendIntent: () => true } as unknown as UseEncounter,
    aim: null,
    setAim: () => {},
    onSelfActivate: () => {},
    fireAt: () => {},
    canControl: false,
    canConceal: false,
    isGm: false,
    bot: { state: { phase: "idle" }, busy: false, playActivation: () => {}, playSide: () => {}, resume: () => {}, dismiss: () => {} } as AutoplayBotControls,
    error: null,
    compendium: new Compendium(),
    overlay: {} as LoadedOverlay,
    loadingOverlay: false,
    // The sheet header's identity is `unitSheetIdentity`'s job (`UnitSheet.render.test.tsx`); a
    // placeholder keeps this mount about its own subject.
    identity: { name: "x", kindLine: [], templates: [], side: "pc" as const, hidden: false },
  };
}

// ─── Harness ─────────────────────────────────────────────────────────────────────────────────────

/** Reaches into the mounted harness's `useRailDice`, so a test can open DICE seeded without a sheet. */
let openDiceExternal!: (preselect?: PreselectBonus) => void;
/** The rail page the last `open` landed on, as its URL path (`encodeRailPath`), or null when none has. */
let railPath: string | null = null;

/** A real mech sheet, handed COMBAT's own dice opener the way `CombatApp` hands it. */
function CombatSheet() {
  const openDice = useCombatDice();
  return <MechInspectorBody combatant={spawnedMech} state={encounterState} {...inertProps()} onOpenDice={openDice} />;
}

/**
 * `Shell` + `CombatApp`, reduced to the dice seam: the shell's `useRailDice` published on a
 * `StageContext`, COMBAT's sheet (when `withBody`) reading it, and the DICE
 * page's body while the rail holds it. `inShell: false` drops the context, a COMBAT on its own.
 */
function Harness({ session, roster, withBody, inShell = true }: { session: GameSession; roster: UseRoster; withBody: boolean; inShell?: boolean }) {
  const [page, setPage] = useState<RailPage | null>(null);
  const open = useCallback((next: RailPage) => {
    railPath = encodeRailPath(next);
    setPage(next);
  }, []);
  const dice = useRailDice(open);
  openDiceExternal = dice.openDice;
  const stage = useMemo<StageControls>(
    () => ({
      shown: { kind: "narrative" },
      preview: null,
      peek: () => {},
      endPreview: () => {},
      putOnTable: () => true,
      commsSlot: null,
      openDice: dice.openDice,
      commsDice: null,
      sceneReady: () => {},
    }),
    [dice.openDice],
  );
  const combat = withBody ? <CombatSheet /> : null;
  return (
    <CompendiumProvider>
      <GameSessionContext.Provider value={session}>
        {inShell ? <StageContext.Provider value={stage}>{combat}</StageContext.Provider> : combat}
        {page?.app === "dice" && (
          <section data-rail-page="dice">
            <DiceApp roster={roster} preselect={dice.preselect} />
          </section>
        )}
      </GameSessionContext.Provider>
    </CompendiumProvider>
  );
}

// ─── DOM readers ─────────────────────────────────────────────────────────────────────────────────

/**
 * Whether the DICE rail page is showing.
 *
 * **Returns a boolean, never the node** — deliberately. `expect(node).toBeNull()` hands a live
 * happy-DOM element to bun's failure formatter, which serializes the element's entire object graph;
 * that dump alone takes ~60s and trips the 5s test timeout, so a plain failed assertion surfaces as
 * a hang with no message. Comparing a boolean keeps a failure here readable as `true !== false`.
 */
function dicePageOpen(host: HTMLElement): boolean {
  return host.querySelector('[data-rail-page="dice"]') !== null;
}

/**
 * The ROLLING bar's loaded roll, as a player reads it, written as `BONUS · <source>` / `BONUS` for a
 * bare open. The SOURCE is what makes "seeded from the HULL cell" observable rather than inferred
 * from the number alone — two axes can share a value, a label cannot.
 */
function bonusReadout(host: HTMLElement): { caption: string; value: string } {
  const name = host.querySelector(".dice-bar-name")?.textContent?.trim();
  if (name === undefined) throw new Error("no ROLLING bar — is the DICE page open?");
  return {
    caption: name === "Flat d20" ? "BONUS" : `BONUS · ${name}`,
    value: (host.querySelector(".dice-bar-bonus")?.textContent?.trim() ?? "").replace(/^\+/, ""),
  };
}

/** Every roll icon-button on a stat cell, by its `aria-label` (`roll HULL`, …). */
function rollButtonLabels(host: HTMLElement): Set<string> {
  return new Set(
    Array.from(host.querySelectorAll("button.unit-sheet-stat-roll")).map((b) => b.getAttribute("aria-label") ?? ""),
  );
}

function rollButton(host: HTMLElement, label: string): HTMLButtonElement {
  const btn = host.querySelector(`button.unit-sheet-stat-roll[aria-label="roll ${label}"]`);
  if (!btn) throw new Error(`no roll button for "${label}"`);
  return btn as HTMLButtonElement;
}

/** Read one strip as `LABEL -> displayed text` — mirrors the sibling file's reader. */
function readCells(strip: Element | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const cell of Array.from(strip?.querySelectorAll(".unit-sheet-stat") ?? [])) {
    const label = cell.querySelector(".unit-sheet-stat-label")?.textContent ?? "";
    out[label] = cell.querySelector(".unit-sheet-stat-value")?.textContent ?? "";
  }
  return out;
}

// ─── The opener lands on the DICE rail page ──────────────────────────────────────────────────────

describe("COMBAT's Dice opens the DICE rail page (website-shell 3.3)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    railPath = null;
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

  async function mount(selectedPilotId: string | null = null, inShell = true) {
    await act(async () => {
      root.render(<Harness session={fakeSession(selectedPilotId)} roster={rosterWith(spawnSource)} withBody={false} inShell={inShell} />);
    });
    // Flush `CompendiumProvider`'s settle effect (the base compendium renders synchronously, then the
    // IDB / world-pack merge lands a second update) — mirrors `DiceApp.flow.test.tsx`'s `mount`.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  async function open(preselect?: PreselectBonus) {
    await act(async () => {
      openDiceExternal(preselect);
    });
  }

  // COMBAT's top-bar Dice button retired with the bar (`website-shell` 4.3); a bare open is the
  // opener called with no preselect, as the strip's DICE does.
  test("a bare open navigates to the medium DICE page, opened BARE", async () => {
    await mount();
    expect(dicePageOpen(container)).toBe(false);

    await open();

    expect(railPath).toBe("dice");
    expect(RAIL_WIDTH.dice).toBe("medium");
    expect(dicePageOpen(container)).toBe(true);
    // No source in the caption, and the bonus sits at the untouched 0 — "opened bare" is a distinct
    // state from "opened seeded with 0", and the caption is what tells them apart.
    expect(bonusReadout(container).caption).toBe("BONUS");
    expect(bonusReadout(container).value).toBe("0");
  });

  test("opening with a preselect seeds the bonus AND names its source", async () => {
    await mount();
    await open({ label: HASE_BONUS_LABEL.hull, bonus: 3 });

    expect(dicePageOpen(container)).toBe(true);
    expect(bonusReadout(container)).toEqual({ caption: `BONUS · ${HASE_BONUS_LABEL.hull}`, value: "3" });
  });

  test("a preselected 0 is a REAL pick, not 'nothing preselected' — presence, never truthiness", async () => {
    await mount();
    await open({ label: HASE_BONUS_LABEL.agi, bonus: 0 });

    // The value matches the bare-open case; the caption is the only thing that distinguishes them,
    // which is exactly why an LL0 pilot's +0 axis must still carry its source through.
    expect(bonusReadout(container)).toEqual({ caption: `BONUS · ${HASE_BONUS_LABEL.agi}`, value: "0" });
  });

  /**
   * The reference-identity trap, made observable. `DiceApp`'s re-seed effect keys on the `preselect`
   * prop's *object identity*, so a memoized or hoisted preselect silently no-ops the second press of
   * the same cell — a failure that looks like "the button stopped working" and leaves no trace.
   *
   * Pressing the same cell twice with an unchanged number cannot be seen on its own, so this drifts
   * the page's state in between (via DICE.app's own pilot row) and then re-presses the ORIGINAL
   * value from a FRESH literal: if `useRailDice` ever memoized, the state would stay drifted.
   */
  test("re-opening with a fresh literal re-seeds an ALREADY-OPEN page", async () => {
    await mount(spawnSource.id);
    await open({ label: HASE_BONUS_LABEL.hull, bonus: 3 });
    expect(bonusReadout(container)).toEqual({ caption: `BONUS · ${HASE_BONUS_LABEL.hull}`, value: "3" });

    // Drift it: DICE.app's own AGILITY row, a different label and a different number.
    const agilityRow = Array.from(container.querySelectorAll<HTMLButtonElement>("button.dice-pick")).find(
      (b) => b.querySelector(".dice-tile-name")?.textContent === HASE_BONUS_LABEL.agi,
    )!;
    expect(agilityRow).not.toBeNull();
    await act(async () => {
      agilityRow.click();
    });
    expect(bonusReadout(container).caption).toBe(`BONUS · ${HASE_BONUS_LABEL.agi}`);

    // Press "HULL" again — a fresh object literal carrying the same values as the first press.
    await open({ label: HASE_BONUS_LABEL.hull, bonus: 3 });
    expect(bonusReadout(container)).toEqual({ caption: `BONUS · ${HASE_BONUS_LABEL.hull}`, value: "3" });
  });
});

// ─── Step 3.2 — the roll buttons on the sheet ────────────────────────────────────────────────────

describe("the combat sheet's roll buttons (step 3.2)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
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

  /** Mount the strip + HASE row alone, the two components that OWN the affordance (`unitStats.tsx`). */
  async function mountStrip(base: Combatant["base"], onOpenDice: ((p: PreselectBonus) => void) | null) {
    await act(async () => {
      root.render(
        <>
          <StatStrip cells={descriptiveStatCells(base, { grit: true })} onOpenDice={onOpenDice} />
          <HaseStatRow base={base} onOpenDice={onOpenDice} />
        </>,
      );
    });
  }

  test("a HASE cell's roll button seeds its IMPORTED label and the spawn's own frozen axis", async () => {
    const calls: PreselectBonus[] = [];
    await mountStrip(spawnedMech.base, (p) => calls.push(p));

    await act(async () => {
      rollButton(container, HASE_BONUS_LABEL.hull).click();
    });

    // The value is read off the real spawn, and the fixture's four axes are distinct — a button wired
    // to AGILITY/SYSTEMS would seed 1 or 3 here rather than coincidentally matching.
    expect(calls).toEqual([{ label: HASE_BONUS_LABEL.hull, bonus: spawnedMech.base.hull! }]);
    expect(spawnedMech.base.hull).toBe(spawnSource.mechSkills.hull);
  });

  test("the GRIT cell's roll button seeds GRIT off the frozen `attackBonus`", async () => {
    const calls: PreselectBonus[] = [];
    await mountStrip(spawnedMech.base, (p) => calls.push(p));

    await act(async () => {
      rollButton(container, GRIT_BONUS_LABEL).click();
    });

    expect(calls).toEqual([{ label: GRIT_BONUS_LABEL, bonus: spawnedMech.base.attackBonus! }]);
  });

  /**
   * **The 2.3 tripwire FIRED, and this is its resolved form.** This test used to assert ENGINEERING
   * was absent in both registers — no number, no roll button — because `spawn/mech.ts` froze the
   * other three axes and not this one. It was written to fail loudly the moment that changed rather
   * than pass quietly against a stale expectation, and it did: `save-bonus-vs-save-target` Phase 2
   * step 3 froze `engineering` (burn and dangerous terrain are ENGINEERING saves, and there was no
   * ENGINEERING on a mech combatant for them to read — `decisions/0163`). The cell and its button
   * filled themselves with no frontend change, which is what the sequencing ruling promised.
   *
   * What the test still guards is the reason the em-dash existed: DICE.app treats a preselected 0 as
   * a real pick, so a confidently-seeded `0` would put a `BONUS · ENGINEERING` caption over a number
   * nobody computed. The assertion is now that the button seeds the pilot's REAL skill.
   */
  test("ENGINEERING is frozen at mech spawn — a real number, and a roll button that seeds it", async () => {
    const calls: PreselectBonus[] = [];
    await mountStrip(spawnedMech.base, (p) => calls.push(p));

    expect(spawnedMech.base.engineering).toBe(spawnSource.mechSkills.eng);
    const hase = readCells(container.querySelector(".unit-sheet-stats.is-hase"));
    expect(hase[HASE_BONUS_LABEL.eng]).toBe(String(spawnSource.mechSkills.eng));
    expect(hase[HASE_BONUS_LABEL.eng]).not.toBe(STAT_ABSENT);

    const labels = rollButtonLabels(container);
    expect(labels.has(`roll ${HASE_BONUS_LABEL.eng}`)).toBe(true);
    expect(labels.has(`roll ${HASE_BONUS_LABEL.hull}`)).toBe(true);

    await act(async () => {
      rollButton(container, HASE_BONUS_LABEL.eng).click();
    });
    expect(calls).toEqual([{ label: HASE_BONUS_LABEL.eng, bonus: spawnSource.mechSkills.eng }]);
  });

  test("an axis frozen at 0 still gets a button — presence, not truthiness", async () => {
    // A second real spawn from a pilot whose AGILITY is a genuine, in-budget 0 — the commonest LL0
    // cell, and the one a truthiness check would silently drop the button off.
    const zeroAgi = spawnSubject({ ...spawnSource, mechSkills: { hull: 2, agi: 0, sys: 3, eng: 4 } }, "spawn-zero");
    expect(zeroAgi.base.agility).toBe(0);

    const calls: PreselectBonus[] = [];
    await mountStrip(zeroAgi.base, (p) => calls.push(p));
    await act(async () => {
      rollButton(container, HASE_BONUS_LABEL.agi).click();
    });

    expect(calls).toEqual([{ label: HASE_BONUS_LABEL.agi, bonus: 0 }]);
  });

  test("onOpenDice={null} renders zero roll buttons — the explicit 'no dice window here' branch", async () => {
    await mountStrip(spawnedMech.base, null);
    expect(rollButtonLabels(container).size).toBe(0);
    // …and the cells themselves still render, so this is a missing BUTTON, not a missing strip.
    expect(readCells(container.querySelector(".unit-sheet-stats.is-hase"))[HASE_BONUS_LABEL.hull]).toBe(String(spawnedMech.base.hull));
  });

  /**
   * **The structural pin against `pilotBonusRows()`** — the idiom `skillTriggerBonus.render.test.tsx`
   * uses for PILOT.app, reused here so the two surfaces cannot drift apart.
   *
   * Set equality, not a shared string: a rename can't drift (both sides read `diceBonusRows.ts`'s
   * exported labels), but only set equality catches a *structural* divergence — a fifth HASE-style
   * row added to one list and not the other would leave both files' own scoped tests green while the
   * combat sheet and DICE.app's picker silently disagreed about what is rollable.
   *
   * The expected set is `pilotBonusRows()` narrowed by the two rules this project settled, and each
   * narrowing is asserted rather than assumed:
   *   - **triggers are out** — a mech rolls its HASE axes and GRIT, not a narrative trigger (the
   *     fixture owns one, so the filter is doing real work);
   *   - **ENGINEERING is out** — only because `spawn/mech.ts` freezes no such field yet (2.3). This
   *     line is the second half of the tripwire above and is meant to fail when 2.3 lands.
   */
  test("the sheet's roll-button set is exactly pilotBonusRows() minus triggers", async () => {
    await mountStrip(spawnedMech.base, () => {});

    const rows = pilotBonusRows(spawnSource, undefined, compendium);
    // Non-vacuous: there IS a trigger row to drop. The second narrowing this test used to carry —
    // "minus the unfrozen ENGINEERING" — is gone, because `spawn/mech.ts` now freezes all four axes
    // (`save-bonus-vs-save-target` Phase 2 step 3, `decisions/0163`).
    expect(rows.some((r) => r.key.startsWith("trigger:"))).toBe(true);
    expect(rows.some((r) => r.label === HASE_BONUS_LABEL.eng)).toBe(true);

    const expected = new Set(
      rows.filter((r) => !r.key.startsWith("trigger:")).map((r) => `roll ${r.label}`),
    );
    expect(rollButtonLabels(container)).toEqual(expected);
    // GRIT + HULL + AGILITY + SYSTEMS + ENGINEERING.
    expect(expected.size).toBe(5);
  });
});

// ─── The composed seam — a press on the sheet opens the DICE page seeded ─────────────────────────

describe("sheet → DICE page, composed as Shell and CombatApp compose it", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    railPath = null;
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

  async function mountBody() {
    await act(async () => {
      root.render(<Harness session={fakeSession(spawnSource.id)} roster={rosterWith(spawnSource)} withBody={true} />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  /**
   * Mid-fight, press HULL on the mech sheet and the DICE page opens pre-filled beside the stage. This
   * is the test that would catch the sheet getting `null` instead of the stage's `openDice` — a
   * mistake the type system permits, since `null` is a legal value of the required-nullable prop.
   */
  test("pressing HULL on the real mech sheet opens the DICE page pre-filled", async () => {
    await mountBody();
    expect(dicePageOpen(container)).toBe(false);

    await act(async () => {
      rollButton(container, HASE_BONUS_LABEL.hull).click();
    });

    expect(railPath).toBe("dice");
    expect(dicePageOpen(container)).toBe(true);
    expect(bonusReadout(container)).toEqual({
      caption: `BONUS · ${HASE_BONUS_LABEL.hull}`,
      value: String(spawnedMech.base.hull),
    });
  });

  test("pressing a SECOND cell re-seeds the page that is already open", async () => {
    await mountBody();
    await act(async () => {
      rollButton(container, HASE_BONUS_LABEL.hull).click();
    });
    await act(async () => {
      rollButton(container, HASE_BONUS_LABEL.sys).click();
    });

    expect(bonusReadout(container)).toEqual({
      caption: `BONUS · ${HASE_BONUS_LABEL.sys}`,
      value: String(spawnedMech.base.systems),
    });
  });
});

describe("outside the shell", () => {
  test("a COMBAT with no rail shows the sheet with no roll buttons", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<Harness session={fakeSession(spawnSource.id)} roster={rosterWith(spawnSource)} withBody={true} inShell={false} />);
    });
    expect(container.querySelector(".unit-sheet-stats.is-hase") !== null).toBe(true);
    expect(rollButtonLabels(container).size).toBe(0);
    act(() => {
      root.unmount();
    });
    container.remove();
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
