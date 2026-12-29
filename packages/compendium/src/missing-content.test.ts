import { describe, expect, test } from "bun:test";
import {
  MissingContentError,
  loadCoreCompendium,
  requireById,
} from "./index";

const EVEREST = "mf_standard_pattern_i_everest";
const ATLAS = "mf_atlas";

describe("requireById", () => {
  const c = loadCoreCompendium();

  test("returns the item when a loaded pack provides it", () => {
    expect(requireById({ compendium: c, type: "frame", id: EVEREST }).name).toBe("Everest");
    expect(requireById({ compendium: c, type: "frame", id: ATLAS }).name).toBe("Atlas");
  });

  test("throws a descriptive MissingContentError for an unloaded id", () => {
    expect(() => requireById({ compendium: c, type: "npc_class", id: "npcc_assault" })).toThrow(MissingContentError);
    try {
      requireById({ compendium: c, type: "npc_class", id: "npcc_assault", context: "Encounter 1 roster" });
    } catch (e) {
      expect(e).toBeInstanceOf(MissingContentError);
      const err = e as MissingContentError;
      expect(err.type).toBe("npc_class");
      expect(err.id).toBe("npcc_assault");
      expect(err.expectedFile).toBe("npc_classes.json");
      expect(err.context).toBe("Encounter 1 roster");
      // Loud + actionable: names the type, id, the file, and the context.
      expect(err.message).toContain("npc_class");
      expect(err.message).toContain("npcc_assault");
      expect(err.message).toContain("npc_classes.json");
      expect(err.message).toContain("Encounter 1 roster");
    }
  });
});
