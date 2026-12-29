import { describe, expect, test } from "bun:test";
import { resolutionNote, splitResolutionNotes } from "./resolutionNotes";

describe("resolution notes", () => {
  test("a note splits out of the warnings list as its plain text; advisories stay, in order", () => {
    const lines = ["random pick: H1 (the only candidate)", resolutionNote("Berserker · Aggression: no one adjacent, no attack"), "IMMUNE"];
    expect(splitResolutionNotes(lines)).toEqual({
      warnings: ["random pick: H1 (the only candidate)", "IMMUNE"],
      notes: ["Berserker · Aggression: no one adjacent, no attack"],
    });
  });
});
