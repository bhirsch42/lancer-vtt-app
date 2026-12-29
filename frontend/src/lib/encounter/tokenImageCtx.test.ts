/**
 * `buildTokenImageCtx` over the REAL render-time projection: which hostiles the board masks must be
 * exactly the set `projectForDisplay` masks for the same viewer.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { tokenImageFor } from "../tokenArt";
import { buildTokenImageCtx } from "./tokenImageCtx";

const GM = "gm";

function unit(id: string, over: Partial<Combatant>): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    controllerSlotId: null,
    ...over,
  };
}

// A class with no generated art, so an unmasked unit resolves to the ring and its role glyph shows.
function encounter(): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  const units = [
    unit("foe", { sourceRef: "npcc_homebrew" }),
    unit("seen", { sourceRef: "npcc_homebrew", visibilityGrantSlotIds: ["alice"] }),
    unit("open", { sourceRef: "npcc_homebrew", disclosure: "full" }),
  ];
  for (const combatant of units) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant })).state;
  return s;
}

const compendium = { getById: (_type: string, id: string) => (id === "npcc_homebrew" ? { role: "striker" } : undefined) };

describe("buildTokenImageCtx", () => {
  const state = encounter();

  test("a default-disclosure hostile is masked for a player and resolves to the bare masked ring", () => {
    const ctx = buildTokenImageCtx({ roster: null, compendium, state, viewer: { role: "player", viewerSlot: "alice" } });
    expect(ctx.isMasked("foe")).toBe(true);
    expect(tokenImageFor(state.combatants.foe!, ctx)).toEqual({ kind: "generic", tier: "masked", url: null, framed: false });
  });

  test("a view grant and full disclosure unmask it, and the class role comes through", () => {
    const ctx = buildTokenImageCtx({ roster: null, compendium, state, viewer: { role: "player", viewerSlot: "alice" } });
    expect(ctx.isMasked("seen")).toBe(false);
    expect(ctx.isMasked("open")).toBe(false);
    expect(tokenImageFor(state.combatants.open!, ctx).glyph).toBe("STR");
  });

  test("the GM sees every hostile unmasked", () => {
    const ctx = buildTokenImageCtx({ roster: null, compendium, state, viewer: { role: "gm", viewerSlot: GM } });
    expect(ctx.isMasked("foe")).toBe(false);
    expect(tokenImageFor(state.combatants.foe!, ctx).glyph).toBe("STR");
  });

  test("an id not in the encounter is not masked, and a missing compendium yields no role", () => {
    const ctx = buildTokenImageCtx({ roster: null, compendium: null, state, viewer: { role: "gm", viewerSlot: GM } });
    expect(ctx.isMasked("nobody")).toBe(false);
    expect(ctx.npcRole).toBeUndefined();
  });
});
