import { describe, expect, test } from "bun:test";
import { NPC_ACTIONS, type NpcActionCost } from "./npcActions";

const COSTS: readonly NpcActionCost[] = ["Quick", "Full", "Reaction", "Free", "Protocol"];

describe("NPC_ACTIONS — the RAW NPC action catalog (the engine-pending seam)", () => {
  test("every entry is well-formed (stable id, name, RAW cost class, non-empty blurb)", () => {
    expect(NPC_ACTIONS.length).toBeGreaterThan(0);
    for (const a of NPC_ACTIONS) {
      expect(a.id).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(a.name.length).toBeGreaterThan(0);
      expect(COSTS).toContain(a.cost);
      expect(a.blurb.length).toBeGreaterThan(0);
      expect(["live", "engine-pending"]).toContain(a.status);
    }
  });

  test("ids are unique (each is a usable React/list key + future engine handle)", () => {
    const ids = NPC_ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("every entry carries a route (npc-turn-control Phase 2.1)", () => {
    const ROUTES = ["attack", "activate", "reducer", "reaction"];
    for (const a of NPC_ACTIONS) expect(ROUTES).toContain(a.route);
  });

  test("the WHOLE vocabulary is live — Prepare was the last engine-pending row (prepare-hold-browser-arming Phase 1.1)", () => {
    // Grapple, Ram, Improvised Attack, Barrage, Hide, Search, Quick Tech, Full Tech, Stabilize,
    // Overwatch and Disengage parameterize the shipped shared mechanics; Prepare joined them when
    // the browser grew an arming surface (the `PrepareChooser`, `projects/prepare-hold-browser-
    // arming.md` D1) — the engine itself has driven `prepare` since `prepare-held-actions`.
    const live = NPC_ACTIONS.filter((a) => a.status === "live").map((a) => a.id).sort();
    expect(live).toEqual(
      [
        "barrage",
        "boost",
        "disengage",
        "full_tech",
        "grapple",
        "hide",
        "improvised_attack",
        "overwatch",
        "prepare",
        "quick_tech",
        "ram",
        "search",
        "skirmish",
        "stabilize",
      ].sort(),
    );
    const pending = NPC_ACTIONS.filter((a) => a.status === "engine-pending").map((a) => a.id).sort();
    expect(pending).toEqual([]);
  });
});
