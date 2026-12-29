/**
 * Text-draft buffering (`useDraftText`) on the MECH sheet's EDIT name input and its NOTES
 * (`decisions/0105` layer 1). Without the buffer, a controlled input reconciled against a server
 * snapshot dispatches `rename_mech` on every keystroke and gets rewound mid-burst by the echo of an
 * earlier one. Ported from the retired `BrutalistMechEditor.draftText.test.tsx`
 * (`pilot-mech-pages` 3.3).
 *
 * (a) types a multi-character burst into the name input while a same-field "reconcile" (the
 *     server echo of an earlier, now-stale keystroke) arrives mid-burst, and asserts the rendered
 *     value is never rewound.
 * (b) asserts exactly ONE `rename_mech` command reaches dispatch for the whole burst, emitted on
 *     blur, not one per keystroke. NOTES' burst collapses to ONE `set_mech_notes` the same way.
 *
 * The sheet runs over a real `LocalRosterController` (`sheetEditHarness.fixtures.ts`); a
 * "reconcile" is a command applied straight to the controller (not through the sheet) followed by
 * a re-render, which is what the room's `roster_change` broadcast does to the real host.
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

/** A pilot and a bare (frameless) mech, built reducer-first. */
function makeController(): LocalRosterController {
  const c = new LocalRosterController(compendium, ACTOR);
  for (const cmd of [
    { type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "", owner: ACTOR },
    { type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Mech 1" },
  ] as RosterCommand[]) {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${cmd.type}`);
  }
  return c;
}

/** Set a controlled field's value via React's tracked native setter and fire `input`. */
function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const ofType = <T extends RosterCommand["type"]>(sent: RosterCommand[], type: T) => sent.filter((c): c is Extract<RosterCommand, { type: T }> => c.type === type);

let container: HTMLDivElement;
let root: Root;
let controller: LocalRosterController;
let log: { dispatched: RosterCommand[] };

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  controller = makeController();
  log = { dispatched: [] };
  act(() => {
    root.render(<harness.EditingSheet compendium={compendium} controller={controller} actorId={ACTOR} pilotId="p1" mechId="m1" log={log} />);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** Apply a command as another client would: straight to the authority, then re-render. */
function reconcile(cmd: RosterCommand) {
  act(() => {
    controller.dispatch(cmd);
    harness.rerenderSheet();
  });
}

describe("MECH sheet EDIT name — draft buffering (decisions/0105 layer 1)", () => {
  const nameInput = () => container.querySelector('input[aria-label="Mech name"]') as HTMLInputElement;

  test("a same-field reconcile mid-burst never rewinds the field, and the whole burst collapses to one blur-flushed command", () => {
    const input = nameInput();
    act(() => input.focus());
    // Burst: type "Ben" one keystroke at a time. After EACH keystroke, the server's echo of the
    // FIRST keystroke arrives while "e"/"n" are still unacked: the reconcile a plain controlled
    // input would snap to.
    for (const value of ["B", "Be", "Ben"]) {
      act(() => typeInto(input, value));
      reconcile({ type: "rename_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", name: "B" });
    }
    expect(input.value).toBe("Ben");
    // Nothing committed yet: a regression to per-keystroke dispatch would show 3 commands here.
    expect(ofType(log.dispatched, "rename_mech")).toHaveLength(0);
    act(() => input.blur());
    const commits = ofType(log.dispatched, "rename_mech");
    expect(commits).toHaveLength(1);
    expect(commits[0]!.name).toBe("Ben");
  });

  test("an unfocused field still live-updates from a remote reconcile", () => {
    reconcile({ type: "rename_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", name: "Remote Edit" });
    expect(nameInput().value).toBe("Remote Edit");
  });

  test("a no-op edit (focus then blur, no change) emits no command", () => {
    const input = nameInput();
    act(() => input.focus());
    act(() => input.blur());
    expect(ofType(log.dispatched, "rename_mech")).toHaveLength(0);
  });
});

describe("MECH sheet NOTES — draft buffering", () => {
  test("a whole typing burst collapses to exactly ONE set_mech_notes command, emitted on blur", () => {
    const notes = container.querySelector('textarea[aria-label="Mech notes"]') as HTMLTextAreaElement;
    act(() => notes.focus());
    for (const value of ["R", "Re", "Rem", "Remember"]) act(() => typeInto(notes, value));
    expect(ofType(log.dispatched, "set_mech_notes")).toHaveLength(0);
    act(() => notes.blur());
    const commits = ofType(log.dispatched, "set_mech_notes");
    expect(commits).toHaveLength(1);
    expect(commits[0]!.notes).toBe("Remember");
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
