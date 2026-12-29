/**
 * The level-up **diff decoration** an editing surface may take: a baseline `PilotData` and/or a
 * `changedFields` set, so a level-up view can highlight what is newly allocated. The PILOT sheet's
 * EDIT mode captures one when EDIT turns on (`PilotSheetEdit.tsx`, via {@link decorationFor}).
 */
import type { PilotData } from "@lancer-vtt/domain";

/**
 * Optional diff decoration. `baseline` is the whole prior pilot (the surface diffs the fields it
 * owns); `changedFields` is a pre-computed set of dotted field paths a host can pass when it
 * already knows the delta. Absent, the surface renders plainly.
 */
export type LeafDecoration = {
  /** The prior pilot state to diff against (e.g. pre-level-up), if any. */
  baseline?: PilotData;
  /** Pre-computed changed field paths (e.g. `"mechSkills.hull"`), if the host knows them. */
  changedFields?: ReadonlySet<string>;
}
