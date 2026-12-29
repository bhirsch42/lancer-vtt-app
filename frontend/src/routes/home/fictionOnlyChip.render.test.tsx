/**
 * The **rendered** "fiction-only in this client" chip, on the two read sheets that carry it.
 *
 * **Why this exists at the render tier at all.** The classifier and the deploy-row model are both
 * pinned at the pure tier, and neither proves a single thing about what a sheet puts on screen. A
 * chip wired to the wrong id, or rendered outside the branch that gates it, would leave every
 * pure-tier assertion green.
 *
 * **Every case is a PAIR, never a lone absence.** A bare "no chip renders" assertion is the
 * hollow-negative class `CLAUDE.md` documents: it cannot flake red, so it silently stops catching
 * its regression and survives twenty green runs untouched. So each block below asserts the chip IS
 * present for a fixture-unmechanized entity and IS NOT present for a fixture-mechanized one **on
 * the same rendered sheet**, in the same mount.
 *
 * **The overlay is built here and the FIXTURE pins the verdicts** — the shipped
 * `packs/core-rulebook` sidecar is never read. Real compendium ids are used, because an entity's
 * RAW content comes from `lancer-data` and no pack write can move it, but which of them *reaches*
 * anything is decided by the two-entry overlay below. So authoring either entity later cannot
 * redden this file.
 *
 * Mirrors the sibling render tests' happy-dom/react-dom module-load-order discipline
 * (register the DOM globals BEFORE any hoisted react import).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file.
// `register()` is process-global and permanent, a whole `bun test` shard is ONE process, and a
// second unconditional `.register()` throws — so guard on `isRegistered`. An unpaired registration
// hands happy-DOM's `Response`/`fetch`/`WebSocket` to every file that runs after this one, which
// reds any test that re-serves the backend through `Bun.serve`. `GmSlots.flow.test.tsx`'s header
// carries the full mechanism; the pin that enforces the pair is
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import type { MechData, PilotData } from "@lancer-vtt/domain";
import type { LoadedOverlay } from "@lancer-vtt/rules";
import type { CompendiumState } from "../../lib/compendium";
import type { Root } from "react-dom/client";

// Deferred `import()`s — `react-dom` feature-detects `window`/`document` at MODULE-LOAD time,
// so a static import would hoist above `GlobalRegistrator.register()`.
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CompendiumContext } = await import("../../lib/CompendiumProvider");
const { MechBuildSheet } = await import("./MechBuildSheet");
const { PilotBuildSheet } = await import("./PilotBuildSheet");

const compendium: Compendium = loadCoreCompendium();

/**
 * The discriminating pair, used on both sheets. Both are real GMS systems a level-0 Everest can
 * carry; the overlay below is what makes one a gap and the other reached.
 */
const GAP_SYSTEM = "ms_manipulators";
const REACHED_SYSTEM = "ms_custom_paint_job";
const GAP_TALENT = "t_black_thumb"; // rank 1 — addressed by the composite `t_black_thumb:1`
const REACHED_TALENT = "t_brawler";

/** The chip's rendered text, matched case-insensitively against `textContent`. */
const CHIP = /fiction-only/i;

/** An overlay in which exactly the two "reached" entities carry a real clause. */
const overlay = {
  [REACHED_SYSTEM]: { id: REACHED_SYSTEM, effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] },
  [`${REACHED_TALENT}:1`]: { id: `${REACHED_TALENT}:1`, effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] },
  // The two gap entities ship EMPTY entries — the shape that reaches nothing, which is exactly
  // what makes them `unmechanized` rather than merely absent.
  [GAP_SYSTEM]: { id: GAP_SYSTEM, effects: [] },
  [`${GAP_TALENT}:1`]: { id: `${GAP_TALENT}:1`, effects: [] },
} as unknown as LoadedOverlay;

/** A `CompendiumState` with a chosen overlay and a chosen load state — the whole reason `CompendiumContext` is exported. */
function state(args: { overlay: LoadedOverlay; loadingOverlay: boolean }): CompendiumState {
  return { compendium, loadingPersisted: false, errors: [], overlay: args.overlay, loadingOverlay: args.loadingOverlay, overlayError: null };
}

const EVEREST = "mf_standard_pattern_i_everest";

function mech(): MechData {
  return {
    id: "m1",
    name: "Everest One",
    frameId: EVEREST,
    activeLoadoutIndex: 0,
    loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [GAP_SYSTEM, REACHED_SYSTEM] }],
  } as unknown as MechData;
}

function pilot(): PilotData {
  return {
    id: "p1",
    name: "Aleera Nydan",
    callsign: "Blue Fox",
    owner: "alice",
    level: 1,
    background: "",
    notes: "",
    mechSkills: { hull: 0, agility: 0, systems: 0, engineering: 0 },
    skills: {},
    talents: { [GAP_TALENT]: 1, [REACHED_TALENT]: 1 },
    coreBonuses: [],
    licenses: [],
    gear: [],
    mechs: [mech()],
  } as unknown as PilotData;
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

/** Mount a node inside a `CompendiumContext` carrying the given state, and return the rendered text. */
function renderText(node: ReturnType<typeof createElement>, value: CompendiumState): string {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(CompendiumContext.Provider, { value }, node)));
  return host.textContent ?? "";
}

function mechSheet() {
  return createElement(MechBuildSheet, {
    pilot: pilot(),
    mech: mech(),
    computed: undefined,
    onOpenInCompendium: () => {},
    onCommitNotes: null,
    onRoll: null,
    wear: null,
    edit: null,
  });
}

function pilotLicense() {
  return createElement(PilotBuildSheet, {
    pilot: pilot(),
    computed: undefined,
    onOpenInCompendium: () => {},
    onCommitNotes: null,
    onRoll: null,
    showCarried: false,
    edit: null,
  });
}

describe("MechBuildSheet — the chip marks the unmechanized system and only that one", () => {
  test("the fixture-unmechanized system renders a chip; the fixture-mechanized one on the SAME sheet does not", () => {
    const text = renderText(mechSheet(), state({ overlay, loadingOverlay: false }));
    // Non-vacuity first: both systems really did render, so an absence below cannot pass just
    // because the section failed to mount.
    expect(text).toContain("Manipulators");
    expect(text).toContain("Custom Paint Job");

    // One chip, and exactly one — if the chip rendered for both, this count would be 2.
    expect(text.match(CHIP)?.length ?? 0).toBe(1);
    // And it is attached to the gap, not the reached system: the chip text follows the gap's
    // name in document order and precedes the other system's.
    expect(text.indexOf("Manipulators")).toBeLessThan(text.search(CHIP));
    expect(text.search(CHIP)).toBeLessThan(text.indexOf("Custom Paint Job"));
  });

  test("D6: while the overlay is still loading NO chip renders at all, even though the same fixture flags one when settled", () => {
    // The discriminating half is the test above — the identical mount with `loadingOverlay:
    // false` DOES render a chip, so this absence is measured against a known-positive control
    // rather than asserted into the void. Without the suppression the pre-settle overlay is bare
    // `SEED_OVERLAY`, against which nearly the whole corpus reads unmechanized.
    const text = renderText(mechSheet(), state({ overlay, loadingOverlay: true }));
    expect(text).toContain("Manipulators");
    expect(text).not.toMatch(CHIP);
  });

  test("authoring the gap's entry clears its chip — the converse half, so the pair discriminates in both directions rather than half-asserting", () => {
    const gapAuthored = {
      ...overlay,
      [GAP_SYSTEM]: { id: GAP_SYSTEM, effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] },
    } as unknown as LoadedOverlay;
    const text = renderText(mechSheet(), state({ overlay: gapAuthored, loadingOverlay: false }));
    // Both systems still render — the section did not vanish, the chip did.
    expect(text).toContain("Manipulators");
    expect(text).toContain("Custom Paint Job");
    expect(text).not.toMatch(CHIP);
  });
});

describe("PilotBuildSheet — the chip marks the unmechanized talent RANK", () => {
  test("the fixture-unmechanized rank-1 talent renders a chip; the fixture-mechanized one does not", () => {
    const text = renderText(pilotLicense(), state({ overlay, loadingOverlay: false }));
    expect(text).toContain("Black Thumb");
    expect(text).toContain("Brawler");
    expect(text.match(CHIP)?.length ?? 0).toBe(1);
    expect(text.indexOf("Black Thumb")).toBeLessThan(text.search(CHIP));
  });

  test("the talent chip is addressed by the COMPOSITE rank id, not the bare talent id — authoring rank 1 clears it while the bare id stays absent from the overlay", () => {
    // `t_black_thumb` (bare) is never a key here; only `t_black_thumb:1` is. If the surface
    // passed the bare id, this overlay would not clear the chip and the count would stay 1.
    const rank1Authored = {
      ...overlay,
      [`${GAP_TALENT}:1`]: { id: `${GAP_TALENT}:1`, effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] },
    } as unknown as LoadedOverlay;
    expect(renderText(pilotLicense(), state({ overlay: rank1Authored, loadingOverlay: false }))).not.toMatch(CHIP);
  });

  test("D6: no chip while the overlay loads", () => {
    const text = renderText(pilotLicense(), state({ overlay, loadingOverlay: true }));
    expect(text).toContain("Black Thumb");
    expect(text).not.toMatch(CHIP);
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
