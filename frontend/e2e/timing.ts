// The harness-side half of the per-phase TIMING signal (`scripts/e2e-timing.ts` has the contract).
// Silent unless the runner set `E2E_TIMING=1`, so a hand-run single flow prints nothing extra.
import { TIMING_PREFIX } from "../../scripts/e2e-timing";

/** Stamp a phase edge (`backend_start`, `chrome_end`, …) for the runner's breakdown. */
export function timingMark(mark: string): void {
  if (process.env.E2E_TIMING !== "1") return;
  // eslint-disable-next-line no-console
  console.log(`${TIMING_PREFIX} ${mark} ${Date.now()}`);
}
