/**
 * A skill trigger is shown to a human as its **roll bonus**, on every surface that shows one.
 *
 * `PilotData.skills` stores a rank (1–3) — the unit the `4 + level` budget and the LL0 per-key
 * ceiling meter — but the book writes a trigger as "+2 Threaten", never "+1 Threaten". Both
 * brutalist pilot surfaces used to render the raw rank straight into a `+{n}` badge, so a
 * correctly-built LL0 pilot read "+1" across the board: half the real bonus.
 *
 * The expected side of every assertion here is the **printed string**, hand-written — `"+2"`,
 * `"+4"`, `"+6"` — never `triggerBonus(rank)` re-run inside the test. Re-running the mapping
 * would assert the display against itself and pass at any multiplier, which is precisely how
 * the bug survived. (The rank→bonus mapping itself is pinned against the book in
 * `packages/domain/src/budgets.triggerBonus.test.ts`; this file pins that the *surfaces*
 * actually route through it.)
 *
 * Two surfaces, both covered, because a half-fix that leaves one showing "+1" reads as solved:
 *   - the PILOT sheet in EDIT — the SKILL TRIGGERS steppers' readout (`PilotSheetEdit.tsx`);
 *   - `<PilotBuildSheet>` — the PILOT page's SKILL TRIGGERS rows (the unit sheet's BUILD posture).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// `bun test` runs every matched file in ONE process and there is no per-file realm, so a
// second unconditional `.register()` throws — the guard is mandatory.
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file.
// `register()` is process-global and permanent, and a whole `bun test` shard is ONE process, so an
// unpaired registration hands happy-DOM's `Response`/`fetch`/`WebSocket` to every file that runs
// after this one — which reds any test that re-serves the backend through `Bun.serve`.
// `GmSlots.flow.test.tsx`'s header carries the full mechanism; the pin that enforces the pair is
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { compute } from "@lancer-vtt/rules";
import type { PilotData, RosterCommand } from "@lancer-vtt/domain";
import { LocalRosterController } from "../../lib/roster/localRosterController";
import type { Root } from "react-dom/client";
import type { PreselectBonus } from "./DiceApp";
import { pilotBonusRows } from "./diceBonusRows";

// Deferred for the same reason as the sibling component tests: `react-dom` feature-detects
// `window`/`document` at MODULE-LOAD time, and a static import would hoist above the
// `GlobalRegistrator.register()` call and capture a DOM-less environment.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CompendiumProvider } = await import("../../lib/CompendiumProvider");
const { PilotSheetInEdit } = await import("./sheetEditHarness.fixtures");
const { PilotBuildSheet } = await import("./PilotBuildSheet");

const compendium = loadCoreCompendium();
const ACTOR = "alice";

/**
 * The three trigger ids the ladder cases use, with the compendium names they render under
 * (the raw ids never reach the DOM — both surfaces resolve the name off the compendium).
 */
const ASSAULT = { id: "sk_assault", name: "Assault" };
const CHARM = { id: "sk_charm", name: "Charm" };
const FISTS = { id: "sk_apply_fists_to_faces", name: "Apply Fists to Faces" };

/**
 * A pilot built through the REAL `applyRoster` reducer, never hand-written JSON — so every
 * rank the fixture claims is one the wall actually accepted, and a case that the LL0 ceiling
 * or the `4 + level` budget would reject can't be smuggled in as a literal.
 */
function buildPilot(
  level: number,
  ranks: { id: string; rank: number }[],
  hase: { skill: "hull" | "agi" | "sys" | "eng"; value: number }[] = [],
): PilotData {
  const c = new LocalRosterController(compendium, ACTOR);
  const apply = (cmd: RosterCommand) => {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${cmd.type}: ${res.error}`);
  };
  apply({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "", owner: ACTOR });
  if (level > 0) apply({ type: "set_level", actorId: ACTOR, pilotId: "p1", level });
  for (const { id, rank } of ranks) {
    apply({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: id, rank });
  }
  for (const { skill, value } of hase) {
    apply({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill, value });
  }
  return c.getSnapshot().state.pilots["p1"] as PilotData;
}

describe("skill triggers render their roll bonus, not their stored rank", () => {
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

  function renderEditor(pilot: PilotData) {
    act(() => {
      root.render(<PilotSheetInEdit compendium={compendium} pilot={pilot} actorId={ACTOR} log={{ dispatched: [] }} />);
    });
  }

  /**
   * The license card reads its compendium from the app-wide provider (there's no prop seam),
   * so the test mounts the real `<CompendiumProvider>`. `useCompendium` hands back the
   * synchronously-built base compendium on first render and *then* swaps in the IDB +
   * world-pack merge — with no IndexedDB and no server here every branch of that effect
   * degrades to its catch, but it still lands a state update. Awaiting it inside `act` is
   * what keeps that update from firing after the test ends as an "update … not wrapped in
   * act" warning.
   */
  async function renderLicense(pilot: PilotData) {
    await act(async () => {
      root.render(
        <CompendiumProvider>
          <PilotBuildSheet pilot={pilot} computed={compute(pilot, compendium).pilot} onOpenInCompendium={() => {}} onCommitNotes={null} onRoll={null} showCarried={false} edit={null} />
        </CompendiumProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  /**
   * EDIT's SKILL TRIGGERS stepper readouts, keyed by trigger name. Scoped to the SKILL TRIGGERS
   * section so the TALENTS / LICENSES steppers (roman numerals, correctly *not* bonuses) can't be
   * mistaken for a passing trigger.
   */
  function editorBonuses(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const trigRow of container.querySelectorAll('.unit-sheet-lgroup[aria-label="skill triggers"] .unit-sheet-lrow')) {
      const name = trigRow.querySelector(".unit-sheet-lrow-label")?.textContent?.trim() ?? "";
      out[name] = trigRow.querySelector(".be-stepval")?.textContent?.trim() ?? "";
    }
    return out;
  }

  /** The PILOT sheet's SKILL TRIGGERS rows' bonuses, keyed by trigger name. */
  function licenseBonuses(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const trigRow of container.querySelectorAll('.unit-sheet-lgroup[aria-label="skill triggers"] .unit-sheet-lrow')) {
      const name = trigRow.querySelector(".unit-sheet-lrow-label")?.textContent?.trim() ?? "";
      out[name] = trigRow.querySelector(".unit-sheet-lrow-meta")?.textContent?.trim() ?? "";
    }
    return out;
  }

  test("EDITOR — the LL0 build's four rank-I triggers each read +2", () => {
    // Core p.18: "Four +2 pilot triggers." The LL0 ceiling pins every key at rank I, so this
    // is the exact shape a player sees on their very first pilot — the one the bug showed
    // as four "+1"s.
    renderEditor(
      buildPilot(0, [
        { id: ASSAULT.id, rank: 1 },
        { id: CHARM.id, rank: 1 },
        { id: FISTS.id, rank: 1 },
        { id: "sk_act_unseen_or_unheard", rank: 1 },
      ]),
    );

    expect(editorBonuses()).toEqual({
      [ASSAULT.name]: "+2",
      [CHARM.name]: "+2",
      [FISTS.name]: "+2",
      "Act Unseen or Unheard": "+2",
    });
  });

  test("EDITOR — the full I/II/III ladder reads +2 / +4 / +6", () => {
    // Above LL0 a key may concentrate ranks, so all three rungs are reachable at once. p.28's
    // sample pilot prints its rank-III trigger as "(+6)".
    renderEditor(
      buildPilot(4, [
        { id: ASSAULT.id, rank: 1 },
        { id: CHARM.id, rank: 2 },
        { id: FISTS.id, rank: 3 },
      ]),
    );

    expect(editorBonuses()).toEqual({
      [ASSAULT.name]: "+2",
      [CHARM.name]: "+4",
      [FISTS.name]: "+6",
    });
  });

  test("PILOT SHEET — the same ladder reads +2 / +4 / +6 on the trigger rows", async () => {
    await renderLicense(
      buildPilot(4, [
        { id: ASSAULT.id, rank: 1 },
        { id: CHARM.id, rank: 2 },
        { id: FISTS.id, rank: 3 },
      ]),
    );

    expect(licenseBonuses()).toEqual({
      [ASSAULT.name]: "+2",
      [CHARM.name]: "+4",
      [FISTS.name]: "+6",
    });
  });
});

/**
 * The required-prop gate on `PilotBuildSheet`'s NOTES section: `onCommitNotes` is
 * `((value: string) => void) | null`, and its presence
 * (not absence — `null` is a valid, explicit choice) is what makes every call site a
 * compile error until it picks. This test proves the RUNTIME half of that contract: a
 * non-null callback mounts a writable textarea, `null` renders read-only.
 *
 * The absence assertion names what a mounted writer actually renders — the notes
 * `<textarea aria-label="Pilot notes">` — never the word "notes" (the read-only heading
 * also says "NOTES", so a text-content selector would pass in both mounts and prove
 * nothing; see `CLAUDE.md`'s "hollow negative" and `shared-sheets.e2e.ts`).
 */
describe("PilotBuildSheet NOTES — the required onCommitNotes prop gates writability", () => {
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

  async function renderWithNotesProp(pilot: PilotData, onCommitNotes: ((value: string) => void) | null) {
    await act(async () => {
      root.render(
        <CompendiumProvider>
          <PilotBuildSheet pilot={pilot} computed={compute(pilot, compendium).pilot} onOpenInCompendium={() => {}} onCommitNotes={onCommitNotes} onRoll={null} showCarried={false} edit={null} />
        </CompendiumProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  function notesTextarea(): HTMLTextAreaElement | null {
    return container.querySelector('textarea[aria-label="Pilot notes"]');
  }

  test("a real callback mounts a writable notes textarea", async () => {
    await renderWithNotesProp(buildPilot(0, []), () => {});
    expect(notesTextarea()).not.toBeNull();
  });

  test("null renders notes read-only — no writer textarea mounts", async () => {
    await renderWithNotesProp(buildPilot(0, []), null);
    expect(notesTextarea()).toBeNull();
  });
});

/**
 * A roll icon-button on the SKILL TRIGGERS rows, the HASE row and the GRIT cell, each a SIBLING
 * of the row's own button (never a child: a nested button is invalid and its press would bubble
 * into the row's). `onRoll` follows `onCommitNotes`'s required-nullable shape: `null` must
 * render zero roll buttons.
 *
 * The trigger-row assertions also pin the interaction split: a roll press must NOT also open
 * the row, and the row's own press still opens its rule with the COMPENDIUM link under it.
 */
describe("PilotBuildSheet roll buttons — the required onRoll prop", () => {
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

  async function renderWithDice(
    pilot: PilotData,
    onOpenDice: ((preselect: PreselectBonus) => void) | null,
    onOpenInCompendium: () => void = () => {},
  ) {
    await act(async () => {
      root.render(
        <CompendiumProvider>
          <PilotBuildSheet
            pilot={pilot}
            computed={compute(pilot, compendium).pilot}
            onOpenInCompendium={onOpenInCompendium}
            onCommitNotes={null}
            onRoll={onOpenDice}
            showCarried={false}
            edit={null}
          />
        </CompendiumProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  function rollButton(label: string): HTMLButtonElement {
    const btn = container.querySelector(`button[aria-label="roll ${label}"]`);
    if (!btn) throw new Error(`no roll button for "${label}"`);
    return btn as HTMLButtonElement;
  }

  // level 4 so the trigger ladder fixture (ASSAULT rank 1 ⇒ +2, matching the sibling describe
  // block above) is reachable, plus one nonzero HASE stat (hull) alongside three untouched
  // (still-zero) ones — a single pilot exercising both the nonzero and the +0 case at once.
  function fixturePilot(): PilotData {
    return buildPilot(4, [{ id: ASSAULT.id, rank: 1 }], [{ skill: "hull", value: 1 }]);
  }

  test("pressing a trigger's roll button preselects its compendium-resolved name + roll bonus", async () => {
    const calls: PreselectBonus[] = [];
    await renderWithDice(fixturePilot(), (p) => calls.push(p));

    act(() => {
      rollButton(ASSAULT.name).click();
    });

    expect(calls).toEqual([{ label: ASSAULT.name, bonus: 2 }]);
  });

  test("pressing a HASE cell's roll button preselects its full SOURCE label + value", async () => {
    const calls: PreselectBonus[] = [];
    await renderWithDice(fixturePilot(), (p) => calls.push(p));

    act(() => {
      rollButton("HULL").click();
    });

    // "HULL", the full label — must match
    // `diceBonusRows.ts`'s `pilotBonusRows()` label byte-for-byte.
    expect(calls).toEqual([{ label: "HULL", bonus: 1 }]);
  });

  test("a HASE cell at +0 still fires a real preselect, not an empty one", async () => {
    const calls: PreselectBonus[] = [];
    await renderWithDice(fixturePilot(), (p) => calls.push(p));

    act(() => {
      rollButton("AGILITY").click();
    });

    expect(calls).toEqual([{ label: "AGILITY", bonus: 0 }]);
  });

  test("pressing the GRIT badge's roll button preselects GRIT", async () => {
    const calls: PreselectBonus[] = [];
    await renderWithDice(fixturePilot(), (p) => calls.push(p));

    act(() => {
      rollButton("GRIT").click();
    });

    // level 4 ⇒ grit `ceil(4 / 2)`.
    expect(calls).toEqual([{ label: "GRIT", bonus: 2 }]);
  });

  test("pressing a trigger's roll button does NOT also open the row (the both-actions-from-one-press regression)", async () => {
    const diceCalls: PreselectBonus[] = [];
    const compendiumCalls: number[] = [];
    await renderWithDice(
      fixturePilot(),
      (p) => diceCalls.push(p),
      () => compendiumCalls.push(1),
    );

    act(() => {
      rollButton(ASSAULT.name).click();
    });

    expect(diceCalls).toHaveLength(1);
    expect(compendiumCalls).toHaveLength(0);
    expect(container.querySelector(".unit-sheet-lrow.is-open")).toBeNull();
  });

  test("the row's own click opens its rule, and the rule's COMPENDIUM link opens the record", async () => {
    const compendiumCalls: number[] = [];
    await renderWithDice(
      fixturePilot(),
      () => {},
      () => compendiumCalls.push(1),
    );

    const row = container.querySelector('.unit-sheet-lgroup[aria-label="skill triggers"] .unit-sheet-lrow-head') as HTMLElement;
    act(() => {
      row.click();
    });
    const link = container.querySelector(".unit-sheet-lrow-ref") as HTMLElement;
    expect(link).not.toBeNull();
    act(() => {
      link.click();
    });

    expect(compendiumCalls).toHaveLength(1);
  });

  test("onRoll={null} renders zero roll buttons anywhere on the sheet", async () => {
    await renderWithDice(fixturePilot(), null);

    expect(container.querySelectorAll(".unit-sheet-stat-roll")).toHaveLength(0);
  });

  /**
   * Pins the DOM's roll-button set against `pilotBonusRows()` by SET EQUALITY, not by a shared
   * label string. A rename can't drift (both sides read `diceBonusRows.ts`'s exported
   * `GRIT_BONUS_LABEL`/`HASE_BONUS_LABEL`), but only set equality catches a *structural*
   * divergence: a row added to one list and not the other (a 5th HASE-style row on the sheet
   * with no matching `pilotBonusRows` entry, or vice versa) would leave both files' own scoped
   * tests green while the sheet and DICE.app's own picker silently disagreed about what is
   * rollable. `fixturePilot()` carries one owned skill trigger (ASSAULT) and a mix of
   * a nonzero (hull=1) and three zero HASE values, so the comparison isn't vacuous — GRIT + 4
   * HASE + 1 trigger, 6 entries either side.
   */
  test("the DOM's roll-button set matches pilotBonusRows() exactly — GRIT + HASE + every owned trigger, nothing more or less", async () => {
    const pilot = fixturePilot();
    await renderWithDice(pilot, () => {});

    const domLabels = new Set(
      [...container.querySelectorAll(".unit-sheet-stat-roll")].map((btn) => btn.getAttribute("aria-label") ?? ""),
    );
    const expectedLabels = new Set(pilotBonusRows(pilot, undefined, compendium).map((r) => `roll ${r.label}`));

    expect(domLabels).toEqual(expectedLabels);
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
