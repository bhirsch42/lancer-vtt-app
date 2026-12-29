/**
 * The PILOT sheet's EDIT name field and its NOTES, draft-buffered (`useDraftText`,
 * `decisions/0105` layer 1), proved on a real mounted input under happy-dom. The "typing drops
 * characters" production symptom lives entirely at the DOM layer: a plain controlled input
 * re-renders from the reconciled `pilot.name` on every parent re-render, so a same-field echo
 * arriving mid-burst clobbers whatever the user has typed since. Reducer and driver tests never
 * touch a DOM input and cannot see it. Ported from the retired
 * `BrutalistPilotEditor.draftText.test.tsx` (`pilot-mech-pages` 3.3).
 *
 * (a) types a burst into the name input while a same-field "reconcile" (the server echo of an
 *     earlier, now-stale keystroke) arrives mid-burst, and asserts the value is never rewound.
 * (b) asserts exactly ONE `set_pilot_text` reaches dispatch for the whole burst, emitted on blur
 *     (the undo-entry count). An unfocused field still live-updates from a remote reconcile, and a
 *     focus-then-blur with no change emits nothing. NOTES' burst collapses the same way.
 *
 * The sheet runs over a real `LocalRosterController` (`sheetEditHarness.fixtures.ts`); a
 * "reconcile" is a command applied straight to the controller, then a re-render.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `GmSlots.flow.test.tsx`'s header for why (`frontend/src/domRealmContainment.pin.test.ts` enforces it).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { RosterCommand } from "@lancer-vtt/domain";
import { LocalRosterController } from "../../lib/roster/localRosterController";
import type { Root } from "react-dom/client";

// Deferred: `react-dom` feature-detects `window` at module-load time.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const harness = await import("./sheetEditHarness.fixtures");

const compendium = loadCoreCompendium();
const ACTOR = "alice";

function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const textCommits = (sent: RosterCommand[], field: string) =>
  sent.filter((c): c is Extract<RosterCommand, { type: "set_pilot_text" }> => c.type === "set_pilot_text" && c.field === field);

let container: HTMLDivElement;
let root: Root;
let controller: LocalRosterController;
let log: { dispatched: RosterCommand[] };

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  controller = new LocalRosterController(compendium, ACTOR);
  const res = controller.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "", owner: ACTOR });
  if (!res.ok) throw new Error("fixture setup failed: create_pilot rejected");
  log = { dispatched: [] };
  act(() => {
    root.render(<harness.EditingSheet compendium={compendium} controller={controller} actorId={ACTOR} pilotId="p1" log={log} />);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function reconcile(cmd: RosterCommand) {
  act(() => {
    controller.dispatch(cmd);
    harness.rerenderSheet();
  });
}

describe("PILOT sheet EDIT name — draft buffering (decisions/0105 layer 1)", () => {
  const nameInput = () => container.querySelector('input[aria-label="Name"]') as HTMLInputElement;

  test("a same-field reconcile mid-burst never rewinds the field, and the whole burst collapses to one blur-flushed command", () => {
    const input = nameInput();
    act(() => input.focus());
    for (const value of ["B", "Be", "Ben"]) {
      act(() => typeInto(input, value));
      reconcile({ type: "set_pilot_text", actorId: ACTOR, pilotId: "p1", field: "name", value: "B" });
    }
    expect(input.value).toBe("Ben");
    // Nothing committed yet: a regression to per-keystroke dispatch would show 3 commands here.
    expect(textCommits(log.dispatched, "name")).toHaveLength(0);
    act(() => input.blur());
    const commits = textCommits(log.dispatched, "name");
    expect(commits).toHaveLength(1);
    expect(commits[0]!.value).toBe("Ben");
  });

  test("an unfocused field still live-updates from a remote reconcile", () => {
    reconcile({ type: "set_pilot_text", actorId: ACTOR, pilotId: "p1", field: "name", value: "Remote Edit" });
    expect(nameInput().value).toBe("Remote Edit");
  });

  test("a no-op edit (focus then blur, no change) emits no command", () => {
    const input = nameInput();
    act(() => input.focus());
    act(() => input.blur());
    expect(textCommits(log.dispatched, "name")).toHaveLength(0);
  });
});

describe("PILOT sheet NOTES in EDIT — draft buffering", () => {
  test("a whole typing burst collapses to exactly ONE set_pilot_text(notes) command, emitted on blur", () => {
    const notes = container.querySelector('textarea[aria-label="Pilot notes"]') as HTMLTextAreaElement;
    act(() => notes.focus());
    for (const value of ["R", "Re", "Rem", "Remember"]) act(() => typeInto(notes, value));
    expect(textCommits(log.dispatched, "notes")).toHaveLength(0);
    act(() => notes.blur());
    const commits = textCommits(log.dispatched, "notes");
    expect(commits).toHaveLength(1);
    expect(commits[0]!.value).toBe("Remember");
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
