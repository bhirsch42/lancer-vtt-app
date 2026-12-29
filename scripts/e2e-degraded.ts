// Parses the DEGRADED-check markers a flow prints when it skips an assertion the environment
// couldn't support, so `scripts/e2e.ts`'s roll-up can show them next to the verdict.
//
// WHY THIS EXISTS — a green run can be a vacuous one.
// `combat-fps-cap.e2e.ts` asserts a frame-rate cap. Its lower-bound and differential checks only
// mean something when this box's UNCAPPED ceiling clears the cap target with margin; when it
// doesn't, no assertion can tell "the cap is enforced" apart from "the renderer is too slow to
// need one," so those checks are gated behind `hasHeadroomAbove()` and skipped. That gating is
// correct — it's what made the flow load-immune — but it bought immunity with SILENCE: a skipped
// run still reports PASS, and the skip was announced only on stdout, which nobody reads on a green
// run. A permanently-loaded box would degrade the flow toward decorative with no signal at all.
//
// That is the same failure family as an assertion that silently stops asserting, so it gets a
// signal rather than being left implicit.
//
// WHY A NOTE AND NOT A FAILURE: hard-failing after N headroom-less runs would reintroduce exactly
// the "the environment invalidates a bound" problem the fps-cap rewrite removed — a legitimately
// loaded box would go red for being loaded. Visibility is the fix; the verdict stays PASS. The
// roll-up is where people actually look, so that's where the skip surfaces.
//
// THE CONTRACT: a flow prints one line per skipped check —
//
//   [e2e:degraded] cap15 headroom checks — uncapped=9.0fps, too close to the cap target
//
// Flows should emit it via `degraded()` (`frontend/e2e/degraded.ts`) rather than hand-typing the
// prefix. Pure module, no I/O — unit-tested at `frontend/e2e/degraded.pin.test.ts`.

/** The marker prefix a flow prints to report a check it skipped. Keep in sync with `frontend/e2e/degraded.ts`. */
export const DEGRADED_PREFIX = "[e2e:degraded]";

/**
 * Extract every degraded-check report from one flow's combined stdout+stderr.
 * Returns the reasons in the order printed, deduplicated (a flow that skips the same check in
 * several cases should read as one degradation, not N).
 */
export function parseDegraded(output: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of output.split("\n")) {
    const at = line.indexOf(DEGRADED_PREFIX);
    if (at === -1) continue;
    const reason = line.slice(at + DEGRADED_PREFIX.length).trim();
    if (reason.length === 0 || seen.has(reason)) continue;
    seen.add(reason);
    out.push(reason);
  }
  return out;
}
