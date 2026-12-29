/**
 * Test fixture: the MECH or PILOT sheet in EDIT mode, live over a real `LocalRosterController`
 * (the pure `applyRoster` reducer, no socket), so a test clicks a sheet control, the real reducer
 * applies the command, and the sheet re-renders off the new state. The ported editor tests
 * (`MechSheetEdit.*.test.tsx`, `PilotSheetEdit.*.test.tsx`) mount it; `PilotSheetEdit.render.test.tsx`
 * and `MechSheetEdit.render.test.tsx` capture dispatch instead, through the real page hosts.
 *
 * Import it with `await import(...)` after `GlobalRegistrator.register()`, like react-dom itself.
 */
import { createElement, useState } from "react";
import type { Compendium } from "@lancer-vtt/compendium";
import type { MechData, PilotData, RosterCommand } from "@lancer-vtt/domain";
import { SEED_OVERLAY } from "@lancer-vtt/rules";
import { CompendiumContext } from "../../lib/CompendiumProvider";
import type { LocalRosterController } from "../../lib/roster/localRosterController";
import { MechBuildSheet } from "./MechBuildSheet";
import { PilotBuildSheet } from "./PilotBuildSheet";
import type { RollDice } from "./MechPrototypeEdit";
import type { SheetEdit } from "./sheetEdit";

/** Re-render the mounted harness (after a test dispatches straight to the controller). */
export let rerenderSheet: () => void = () => {};

/** What the harness records: every command a sheet control sent, in order. */
export type SheetLog = { dispatched: RosterCommand[] };

export function EditingSheet({
  compendium,
  controller,
  actorId,
  pilotId,
  mechId,
  log,
  rollDice,
  editing = true,
  onEditing = () => {},
}: {
  compendium: Compendium;
  controller: LocalRosterController;
  actorId: string;
  pilotId: string;
  /** Set: the MECH sheet for that mech. Absent: the PILOT sheet. */
  mechId?: string;
  log?: SheetLog;
  /** The MECH sheet's COMMS roll (`MechSheetEdit.rollDice`); absent, the sheet has none. */
  rollDice?: RollDice;
  /** EDIT on (the default) or off, and the EDIT switch's callback. */
  editing?: boolean;
  onEditing?: (on: boolean) => void;
}) {
  const [, setTick] = useState(0);
  rerenderSheet = () => setTick((t) => t + 1);
  const pilot = controller.getSnapshot().state.pilots[pilotId] as PilotData;
  const edit: SheetEdit = {
    dispatch: (cmd) => {
      log?.dispatched.push(cmd);
      const res = controller.dispatch(cmd);
      setTick((t) => t + 1);
      return res;
    },
    actorId,
    editing,
    onEditing,
    undo: () => {},
    redo: () => {},
    undoState: { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
  };
  const computed = controller.computeAll()[pilotId];
  const common = { pilot, computed, onOpenInCompendium: () => {}, onRoll: null };
  const sheet =
    mechId !== undefined
      ? createElement(MechBuildSheet, {
          ...common,
          mech: pilot.mechs.find((m) => m.id === mechId) as MechData,
          // The MECH page grants its owner and the GM the NOTES writer in and out of EDIT.
          onCommitNotes: (notes: string) => edit.dispatch({ type: "set_mech_notes", actorId, pilotId, mechId, notes }),
          wear: null,
          edit: rollDice ? { ...edit, rollDice } : edit,
        })
      : createElement(PilotBuildSheet, {
          ...common,
          // EDIT brings its own NOTES writer (`PilotSheetEdit`'s `commitNotes`).
          onCommitNotes: null,
          showCarried: false,
          edit: { ...edit, otherPilots: Object.values(controller.getSnapshot().state.pilots).filter((p) => p.id !== pilotId).map((p) => ({ id: p.id, callsign: p.callsign })) },
        });
  return createElement(
    CompendiumContext.Provider,
    { value: { compendium, loadingPersisted: false, errors: [], overlay: SEED_OVERLAY, loadingOverlay: true, overlayError: null } },
    createElement("div", { className: "unit-sheet-host" }, sheet),
  );
}

/**
 * The PILOT sheet in EDIT over a given pilot (no controller), every command captured into
 * `log.dispatched` and accepted. For a pilot only persisted data can produce (an over-cap LL0
 * hold the reducer would refuse to build).
 */
export function PilotSheetInEdit({
  compendium,
  pilot,
  actorId,
  log,
  otherPilots = [],
}: {
  compendium: Compendium;
  pilot: PilotData;
  actorId: string;
  log: SheetLog;
  otherPilots?: readonly { id: string; callsign: string }[];
}) {
  const edit: SheetEdit = {
    dispatch: (cmd) => {
      log.dispatched.push(cmd);
      return { ok: true, value: undefined };
    },
    actorId,
    editing: true,
    onEditing: () => {},
    undo: () => {},
    redo: () => {},
    undoState: { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
  };
  return createElement(
    CompendiumContext.Provider,
    { value: { compendium, loadingPersisted: false, errors: [], overlay: SEED_OVERLAY, loadingOverlay: true, overlayError: null } },
    createElement(
      "div",
      { className: "unit-sheet-host" },
      createElement(PilotBuildSheet, { pilot, computed: undefined, onOpenInCompendium: () => {}, onCommitNotes: null, onRoll: null, showCarried: false, edit: { ...edit, otherPilots } }),
    ),
  );
}
