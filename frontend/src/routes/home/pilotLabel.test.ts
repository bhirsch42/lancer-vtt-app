import { describe, expect, test } from "bun:test";
import { pilotCallsignLabel } from "./pilotLabel";

describe("pilotCallsignLabel — the PILOT page title's callsign", () => {
  test("uppercases a real callsign", () => {
    expect(pilotCallsignLabel("Reaper")).toBe("REAPER");
  });

  // The picker's "＋ New pilot" tile mints `callsign: ""`.
  test("a freshly-minted pilot's empty callsign falls back to UNNAMED", () => {
    expect(pilotCallsignLabel("")).toBe("UNNAMED");
  });

  // `set_pilot_text` stores the field verbatim, so spaces-only is a reachable stored value and
  // renders just as blank as "" — a `|| fallback` alone would let it through.
  test("a whitespace-only callsign falls back too", () => {
    expect(pilotCallsignLabel("   ")).toBe("UNNAMED");
    expect(pilotCallsignLabel("\t\n")).toBe("UNNAMED");
  });

  test("no pilot at all falls back", () => {
    expect(pilotCallsignLabel(undefined)).toBe("UNNAMED");
  });

  test("trims a padded callsign rather than rendering the padding", () => {
    expect(pilotCallsignLabel("  Reaper  ")).toBe("REAPER");
  });
});
