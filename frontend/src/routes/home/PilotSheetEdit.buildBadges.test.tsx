/**
 * The per-section build flags and the header aggregate on the PILOT sheet in EDIT
 * (`PilotSheetEdit.tsx`): the build line under the EDITING bar and each section head's flag. Ported
 * from the retired `BrutalistPilotEditor.buildBadges.test.tsx` (`pilot-mech-pages` 3.3).
 *
 * The property under test: **the flags and the header hit zero exactly when the build is
 * finished**, and they are the *advisor's* answers rather than a second budget calculation living
 * in the component. So the expected side of every assertion here is **hand-transcribed from the
 * printed p.19 LEVEL CHART** (2 mech-skill points / 4 skill triggers / 3 talents at LL0, 2 weapon
 * + 1 armor + 3 gear pilot-gear slots) — never `buildSignals(...)` re-run inside the test, which
 * would assert the model against itself and pass at any value.
 *
 * Four cases, each a different direction on that property:
 *   (a) a fresh LL0 pilot — six outstanding tasks, each on its own section head;
 *   (b) the fully-built LL0 pilot (the RAW *starting shape*, not just Σ at cap) — zero
 *       flags anywhere and a `BUILD COMPLETE` line;
 *   (c) the **defeat control** — take one talent rank back off that complete build through
 *       the real reducer and the Talents head + the line must both come back to life. A
 *       line that only ever counted down would pass (b) and fail here;
 *   (d) a saved pilot holding a concentrated rank-III talent at LL0 (reachable only as
 *       persisted data — the reducer rejects making one) — the `warn` lane, which the Σ
 *       budget alone reads as *finished*, so it proves the line isn't just `budget-used`.
 *
 * A component-render test because the thing being asserted is DOM: which section head carries
 * which mark. `buildAdvisor.test.ts` pins the model itself.
 *
 * **What this tier structurally cannot see:** the flag is deliberately *painted*, not laid
 * out — an `is-flag-*` class on the head the stylesheet renders as an inset rule plus a
 * `::before` glyph, so completing an allocation shifts nothing. happy-dom does no layout, so a
 * green run here is zero evidence of that no-reflow property. The proof of it is the
 * browser tier's measured bounding boxes (`frontend/e2e/pilot-build-badges.e2e.ts`).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `GmSlots.flow.test.tsx`'s header for why (`frontend/src/domRealmContainment.pin.test.ts` enforces it).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { PilotData, RosterCommand } from "@lancer-vtt/domain";
import { LocalRosterController } from "../../lib/roster/localRosterController";
import type { Root } from "react-dom/client";

// Deferred: `react-dom` feature-detects `window`/`document` at MODULE-LOAD time.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PilotSheetInEdit } = await import("./sheetEditHarness.fixtures");

const compendium = loadCoreCompendium();
const ACTOR = "alice";

/** The RAW LL0 starting shape's four distinct skill triggers + three distinct talents. */
const LL0_TRIGGERS = ["sk_assault", "sk_charm", "sk_apply_fists_to_faces", "sk_act_unseen_or_unheard"];
const LL0_TALENTS = ["t_ace", "t_brawler", "t_centimane"];
/** 2 weapon + 1 armor + 3 gear — the printed per-category pilot-gear limits (Core p. 34). */
const LL0_GEAR = ["pg_archaic_melee", "pg_archaic_ranged", "pg_light_hardsuit", "pg_corrective", "pg_frag_grenades", "pg_patch"];

/**
 * A pilot built through the REAL `applyRoster` reducer (never hand-written JSON), so every
 * allocation the fixture claims is one the wall actually accepted. `complete` runs the full
 * LL0 starting shape; otherwise the pilot is left fresh. Returns the controller too, so a
 * test can keep dispatching against the same live state (the defeat control needs that).
 */
function buildPilot(complete: boolean): { controller: LocalRosterController; pilot: () => PilotData } {
  const c = new LocalRosterController(compendium, ACTOR);
  const apply = (cmd: RosterCommand) => {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${cmd.type}: ${res.error}`);
  };
  apply({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "", owner: ACTOR });
  if (complete) {
    apply({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "hull", value: 1 });
    apply({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "agi", value: 1 });
    for (const skillId of LL0_TRIGGERS) apply({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId, rank: 1 });
    for (const talentId of LL0_TALENTS) apply({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId, rank: 1 });
    for (const gearId of LL0_GEAR) apply({ type: "add_pilot_gear", actorId: ACTOR, pilotId: "p1", gearId });
  }
  return { controller: c, pilot: () => c.getSnapshot().state.pilots["p1"] as PilotData };
}

describe("PILOT sheet EDIT — the build line and section flags (pilot-build-budget-parity Phase 3)", () => {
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

  function render(pilot: PilotData) {
    act(() => {
      root.render(<PilotSheetInEdit compendium={compendium} pilot={pilot} actorId={ACTOR} log={{ dispatched: [] }} />);
    });
  }

  /** The build line's chips' text, in order — `N UNSPENT` / `N INVALID` / `BUILD COMPLETE`. */
  const headerChips = (): string[] => [...container.querySelectorAll(".unit-sheet-buildbar .unit-sheet-buildchip")].map((el) => el.textContent?.trim() ?? "");

  /** The section head whose title starts with `titlePrefix`. */
  function head(titlePrefix: string): Element {
    const found = [...container.querySelectorAll(".unit-sheet-lgroup-head")].find((h) => (h.querySelector(".unit-sheet-lgroup-title")?.textContent ?? "").startsWith(titlePrefix));
    if (!found) throw new Error(`no section head whose title starts with "${titlePrefix}"`);
    return found;
  }

  /**
   * That head's build flag, as `["<severity>", ...verbatim reason lines]` — or `[]` when the
   * section is finished. The severity comes off the head's `is-flag-*` modifier (the flag is
   * painted by CSS, so it has no text node of its own) and the reasons off its hover title.
   */
  function rowFlag(titlePrefix: string): string[] {
    const el = head(titlePrefix);
    const severity = el.classList.contains("is-flag-warn") ? "warn" : el.classList.contains("is-flag-todo") ? "todo" : null;
    const title = el.getAttribute("title") ?? "";
    if (severity === null) {
      // An unflagged head must carry no leftover hover text either — the two move together.
      expect(title).toBe("");
      return [];
    }
    return [severity, ...title.split("\n")];
  }

  /** Every flagged head on the sheet (the "is anything outstanding at all" read). */
  const flaggedRows = (): string[] =>
    [...container.querySelectorAll(".unit-sheet-lgroup-head")]
      .filter((h) => h.classList.contains("is-flag-todo") || h.classList.contains("is-flag-warn"))
      .map((h) => (h.querySelector(".unit-sheet-lgroup-title")?.textContent ?? "").trim());

  test("(a) a fresh LL0 pilot badges every open section, and the header carries the aggregate", () => {
    render(buildPilot(false).pilot());

    // Hand-transcribed from the p.19 chart, NOT recomputed: at LL0 a pilot has 2 mech-skill
    // points, 4 skill-trigger ranks across 4 distinct triggers, 3 talent ranks across 3
    // distinct talents, and 6 pilot-gear slots — six outstanding tasks. Licenses (budget
    // `level` = 0) and Core Bonuses (`floor(level/3)` = 0) have nothing open at LL0, so they
    // must stay silent; a header that counted sections rather than signals would miscount here.
    expect(headerChips()).toEqual(["6 UNSPENT"]);

    expect(rowFlag("MECH SKILLS")).toEqual(["todo", "▲ 2 unspent mech-skill points"]);
    expect(rowFlag("SKILL")).toEqual([
      "todo",
      "▲ 4 unspent skill-trigger ranks",
      "▲ needs 4 distinct skill triggers at LL0 (0 held)",
    ]);
    expect(rowFlag("TALENTS")).toEqual([
      "todo",
      "▲ 3 unspent talent ranks",
      "▲ needs 3 distinct talents at LL0 (0 held)",
    ]);
    expect(rowFlag("WEAPONS")).toEqual(["todo", "▲ 6 pilot-gear slots open"]);
    // The two sections with no budget at LL0 carry no flag at all.
    expect(rowFlag("LICENSES")).toEqual([]);
    expect(rowFlag("CORE")).toEqual([]);
  });

  test("(b) the fully-built LL0 pilot reads COMPLETE with no badge anywhere", () => {
    render(buildPilot(true).pilot());

    expect(headerChips()).toEqual(["BUILD COMPLETE"]);
    expect(flaggedRows()).toEqual([]);
  });

  test("(c) DEFEAT CONTROL — taking one talent rank back off the complete build revives the Talents row and the header", () => {
    const { controller, pilot } = buildPilot(true);
    render(pilot());
    expect(headerChips()).toEqual(["BUILD COMPLETE"]);

    // Through the real reducer, not a hand-edit: drop the third distinct talent. That opens BOTH
    // talent signals at once — a rank is unspent AND the LL0 shape is short — and those two must
    // never be collapsed into one number.
    const res = controller.dispatch({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: "t_centimane", rank: 0 });
    expect(res.ok).toBe(true);
    render(pilot());

    expect(headerChips()).toEqual(["2 UNSPENT"]);
    expect(rowFlag("TALENTS")).toEqual([
      "todo",
      "▲ 1 unspent talent rank",
      "▲ needs 3 distinct talents at LL0 (2 held)",
    ]);
    // Nothing else moved — the flag is attributed to its own section, not smeared.
    expect(rowFlag("MECH SKILLS")).toEqual([]);
    expect(rowFlag("SKILL")).toEqual([]);
    expect(rowFlag("WEAPONS")).toEqual([]);
  });

  test("(d) a saved pilot holding a concentrated rank-III talent at LL0 badges INVALID, not COMPLETE", () => {
    // Only reachable as PERSISTED data — the reducer's LL0 rank wall rejects every command
    // that would produce it, so the fixture is a saved-state stand-in built by replacing the
    // talents map on an otherwise reducer-built complete pilot. Σ talent ranks
    // is 3/3 (at cap), so the allocation signal alone is SILENT here: the only thing that
    // catches it is the LL0 shape `warn`, which is exactly why the header counts warns
    // separately instead of reporting `budget - used`.
    const built = buildPilot(true).pilot();
    render({ ...built, talents: { t_ace: 3 } });

    expect(headerChips()).toEqual(["1 INVALID"]);
    expect(rowFlag("TALENTS")).toEqual(["warn", "⚠ needs 3 distinct talents at LL0 (1 held)"]);
    // Surfaced, never stripped — the hold is still rendered as an owned talent row, with its controls.
    expect(container.querySelector('[aria-label="remove Ace"]')).not.toBeNull();
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
