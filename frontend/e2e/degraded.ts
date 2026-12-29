// The flow-side half of the DEGRADED-check signal. Call this instead of `console.log` whenever a
// flow SKIPS an assertion because this box couldn't support it — the runner's roll-up
// (`scripts/e2e.ts`) picks the marker up and prints it beside the flow's verdict, so a run that
// passed vacuously is visible where people actually look. See `scripts/e2e-degraded.ts`'s header
// for why it annotates rather than fails.
//
// Use it ONLY for "the environment couldn't support this check," never for a check that is
// legitimately not applicable to the case at hand: a marker that fires on every healthy run
// trains people to ignore it.
import { DEGRADED_PREFIX } from "../../scripts/e2e-degraded";

/** Report a check this run skipped because the environment couldn't support it. */
export function degraded(reason: string): void {
  // eslint-disable-next-line no-console
  console.log(`${DEGRADED_PREFIX} ${reason}`);
}
