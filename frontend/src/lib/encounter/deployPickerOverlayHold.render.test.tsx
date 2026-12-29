/**
 * The **rendered** overlay-pending hold on the DEPLOY picker's Mechs section
 * (`projects/track-damage-event-family.md` Phase 2 step 8).
 *
 * **The hazard this guards.** `deployMech` hands its overlay to `spawnMech`, and `spawnMech`
 * freezes the overlay-minted affordance records ONCE, at spawn. A host whose sidecar overlay is still loading passes
 * `undefined`, so a mech deployed in that window spawns with no Full-Repair-grain cap — Custom
 * Paint Job (and every other overlay-minted limited-use action) is then usable an unlimited number
 * of times, for the entire life of that combatant, with nothing on screen saying so and no later
 * event that repairs it. The window is short, the failure is permanent, and it is silent.
 *
 * **Why this is at the render tier.** `mechDeployHoldReason` is pinned pure in `deploy.test.ts`,
 * and that pin proves nothing about whether the picker actually holds. A guard wired to the wrong
 * flag, or rendered outside the branch that gates it, leaves the pure assertion green.
 *
 * **Every case is a PAIR, never a lone absence** (`CLAUDE.md`'s hollow-negative class): each block
 * asserts the held state AND the settled state on the same fixture, in the same file, so "no
 * command was dispatched" is measured against a mount that demonstrably does dispatch one.
 *
 * Mirrors `frontend/src/routes/home/fictionOnlyChip.render.test.tsx`'s happy-dom/react-dom
 * module-load-order discipline (register the DOM globals BEFORE any hoisted react import).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { findAffordance } from "@lancer-vtt/domain";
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
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { EncounterCommand, PilotData } from "@lancer-vtt/domain";
import { mergeOverlays, parseOverlayEntry, SEED_OVERLAY, type LoadedOverlay } from "@lancer-vtt/rules";
import type { Root } from "react-dom/client";

// Deferred `import()`s — `react-dom` feature-detects `window`/`document` at MODULE-LOAD time,
// so a static import would hoist above `GlobalRegistrator.register()`.
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { DeployPickerBody } = await import("./combatWindows/DeployPickerBody");
const { OVERLAY_FAILED_HOLD, OVERLAY_PENDING_HOLD } = await import("./deploy");

const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
const PAINT_JOB = "ms_custom_paint_job";
const PAINT_JOB_ACTION = `${PAINT_JOB}:0`;

/** Force a hand-authored entry through the REAL schema gate — a fixture that can't pass it is a broken fixture, not a passing test. */
function gated(raw: unknown) {
  const r = parseOverlayEntry(raw);
  if (!r.success) throw new Error(`fixture failed the overlay gate: ${r.error}`);
  return r.data;
}

/** The shipped `ms_custom_paint_job` clause shape: an `action` carrying the `limitedUses` facet. */
const OVERLAY: LoadedOverlay = mergeOverlays(SEED_OVERLAY, {
  [PAINT_JOB]: gated({
    id: PAINT_JOB,
    effects: [{ kind: "action", activation: "reaction", limitedUses: { max: 1 }, effect: [{ op: "set_hp", target: "self", val: 1 }] }],
  }),
});

/** One roster pilot flying an Everest that EQUIPS Custom Paint Job — a real carrier, not an injection. */
function pilots(): PilotData[] {
  return [
    {
      id: "p1", callsign: "FIRE HORSE", name: "Brin", level: 2,
      mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
      skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {},
      mechs: [{
        id: "m1", name: "Fire Horse", frameId: EVEREST, activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [PAINT_JOB] }],
      }],
      owner: "gm",
    } as unknown as PilotData,
  ];
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

/** Mount the Mechs picker at a given overlay load state and return the DOM plus what it dispatched. */
function mountPicker(loadingOverlay: boolean, overlayError: string | null = null) {
  const dispatched: EncounterCommand[] = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(DeployPickerBody, {
        kind: "mech" as const,
        compendium,
        // Exactly what `CombatApp.tsx` passes: the overlay only once it has settled, plus the flag.
        ...(loadingOverlay ? {} : { overlay: OVERLAY }),
        loadingOverlay,
        overlayError,
        pilots: pilots(),
        rosterLoading: false,
        actorId: "gm",
        disabled: false,
        canConceal: false,
        dispatch: (c: EncounterCommand) => { dispatched.push(c); return undefined; },
        onClose: () => {},
      }),
    ),
  );
  const buttons = [...host.querySelectorAll<HTMLButtonElement>("button.cw-pick")];
  return { dispatched, buttons, text: () => host?.textContent ?? "" };
}

/** Click a rendered button the way a GM would — a real bubbling event through React's root listener. */
function click(button: HTMLButtonElement) {
  act(() => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("DEPLOY picker — the Mechs section is HELD while the action overlay is still loading", () => {
  test("held: the reason is on screen, the row is disabled, and clicking it dispatches nothing", () => {
    const held = mountPicker(true);

    // Non-vacuity first: the row really did render, so the assertions below are about the hold and
    // not about an empty section.
    expect(held.buttons).toHaveLength(1);
    expect(held.text()).toContain("Fire Horse");

    // The guard is DISCOVERABLE — the reason is rendered, not buried in a `title` or a console log.
    expect(held.text()).toContain(OVERLAY_PENDING_HOLD);
    expect(held.buttons[0]!.disabled).toBe(true);

    click(held.buttons[0]!);
    expect(held.dispatched).toHaveLength(0);
  });

  test("settled: no banner, the SAME row is enabled, and clicking it deploys a mech carrying the frozen Full-Repair charge", () => {
    // The positive control that gives the test above its meaning. Without it, "nothing dispatched"
    // would also hold in a build where the picker never deploys anything at all.
    const settled = mountPicker(false);

    expect(settled.buttons).toHaveLength(1);
    expect(settled.text()).not.toContain(OVERLAY_PENDING_HOLD);
    expect(settled.buttons[0]!.disabled).toBe(false);

    click(settled.buttons[0]!);
    expect(settled.dispatched).toHaveLength(1);
    const add = settled.dispatched[0]!;
    expect(add.type).toBe("add_combatant");
    if (add.type !== "add_combatant") return;
    // The whole point of the thread: the deployed combatant carries the cap the structure-loss
    // interception's eligibility reads. A picker that deployed without threading the overlay would
    // produce a perfectly normal-looking combatant with this entry missing.
    expect(findAffordance(add.combatant.base.affordances, PAINT_JOB_ACTION)?.limited).toEqual({ max: 1 });
  });
});

describe("DEPLOY picker — a failed sidecar load keeps the Mechs section held and names the failure (landing-zone 8.3)", () => {
  test("held after the load settles on a failure: the reason and the failure are on screen, the row is disabled, a click dispatches nothing", () => {
    // What `useCompendium` settles to when the sidecar fetch fails: loading done, overlay bare.
    const failed = mountPicker(false, "the sidecar fetch failed: 502 Bad Gateway");
    expect(failed.buttons).toHaveLength(1);
    expect(failed.text()).toContain(OVERLAY_FAILED_HOLD);
    expect(failed.text()).toContain("502 Bad Gateway");
    expect(failed.buttons[0]!.disabled).toBe(true);
    click(failed.buttons[0]!);
    expect(failed.dispatched).toHaveLength(0);
  });

  test("control: the same settled mount with no failure deploys", () => {
    const settled = mountPicker(false, null);
    expect(settled.text()).not.toContain(OVERLAY_FAILED_HOLD);
    click(settled.buttons[0]!);
    expect(settled.dispatched).toHaveLength(1);
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
