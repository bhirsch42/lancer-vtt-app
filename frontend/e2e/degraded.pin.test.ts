// Unit-tests the DEGRADED-marker parser that feeds `scripts/e2e.ts`'s roll-up. Pure string work —
// no browser, no server — so it runs in the ordinary `bun run test` in milliseconds, the same way
// `expectedRed.pin.test.ts` covers the verdict classifier.
//
// What's worth pinning here is the *contract between two files*: flows emit the marker via
// `frontend/e2e/degraded.ts` and the runner reads it back out of captured child output. Those two
// halves never import each other at runtime, so only a test holds them together.
import { describe, expect, test } from "bun:test";
import { DEGRADED_PREFIX, parseDegraded } from "../../scripts/e2e-degraded";

describe("parseDegraded", () => {
  test("extracts a marker from a line of otherwise ordinary flow output", () => {
    const output = [
      "bun test v1.3.11",
      "frontend/e2e/combat-fps-cap.e2e.ts:",
      `${DEGRADED_PREFIX} cap45 lower bound — uncapped=9.0fps`,
      " 11 pass",
    ].join("\n");
    expect(parseDegraded(output)).toEqual(["cap45 lower bound — uncapped=9.0fps"]);
  });

  test("returns an empty list for a healthy run, which is the resting state", () => {
    expect(parseDegraded("bun test v1.3.11\n 11 pass\n 0 fail\n")).toEqual([]);
  });

  test("keeps several distinct skips, in the order printed", () => {
    const output = [`${DEGRADED_PREFIX} cap15 headroom`, "noise", `${DEGRADED_PREFIX} cap45 lower bound`].join("\n");
    expect(parseDegraded(output)).toEqual(["cap15 headroom", "cap45 lower bound"]);
  });

  test("deduplicates the same skip repeated across cases — one degradation, not N", () => {
    const output = [`${DEGRADED_PREFIX} cap15 headroom`, `${DEGRADED_PREFIX} cap15 headroom`].join("\n");
    expect(parseDegraded(output)).toEqual(["cap15 headroom"]);
  });

  test("tolerates the prefix mid-line, since bun may interleave it behind a stream label", () => {
    expect(parseDegraded(`[browser:log] ${DEGRADED_PREFIX} cap15 headroom`)).toEqual(["cap15 headroom"]);
  });

  test("ignores a bare prefix carrying no reason — an empty report is not a degradation", () => {
    expect(parseDegraded(`${DEGRADED_PREFIX}   \n`)).toEqual([]);
  });
});
