/**
 * `set_token_image` tests (`projects/token-art.md` Phase 3.1): the write and the clear, the
 * self-restoring inverse through the history, the GM-only permission gate, and the render-time
 * projection dropping the field for a player who sees the unit through a disclosure mask.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter } from "./reducer";
import { canIssueEncounter } from "../permissions";
import { unwrap } from "@lancer-vtt/shared";
import { EncounterHistory } from "./history";
import { emptyEncounter } from "./migrate";
import { projectForDisplay } from "./projection";
import type { Combatant, EncounterState } from "./types";
import type { SetTokenImageCommand } from "./commands";

const GM = "gm";
const PLAYER = "p-1";
const URL_A = "/api/uploads/token-images/enc-A.png?v=1";
const URL_B = "/api/uploads/token-images/enc-A.webp?v=2";

function unit(id: string, opts: { controllerSlotId?: string | null; allegiance?: "pc" | "npc" } = {}): Combatant {
  return {
    id,
    kind: opts.allegiance === "npc" ? "npc" : "mech",
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [],
      allegiance: opts.allegiance ?? "pc",
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    controllerSlotId: opts.controllerSlotId ?? null,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  }
  return s;
}

function setTokenImage(id: string, image?: string): SetTokenImageCommand {
  return { type: "set_token_image", actorId: GM, combatantId: id, ...(image !== undefined ? { image } : {}) };
}

describe("set_token_image — the write", () => {
  test("setting writes Combatant.tokenImage, and a second set replaces it", () => {
    let s = arena(unit("A"));
    expect(s.combatants.A!.tokenImage).toBeUndefined();
    s = unwrap(applyEncounter(s, setTokenImage("A", URL_A))).state;
    expect(s.combatants.A!.tokenImage).toBe(URL_A);
    s = unwrap(applyEncounter(s, setTokenImage("A", URL_B))).state;
    expect(s.combatants.A!.tokenImage).toBe(URL_B);
  });

  test("an omitted image and an empty string both clear the field (the key is gone, not blank)", () => {
    const set = unwrap(applyEncounter(arena(unit("A")), setTokenImage("A", URL_A))).state;
    const cleared = unwrap(applyEncounter(set, setTokenImage("A"))).state;
    expect("tokenImage" in cleared.combatants.A!).toBe(false);
    const blank = unwrap(applyEncounter(set, setTokenImage("A", ""))).state;
    expect("tokenImage" in blank.combatants.A!).toBe(false);
  });

  test("an unknown combatant id is rejected", () => {
    expect(applyEncounter(arena(unit("A")), setTokenImage("ZZZ", URL_A)).ok).toBe(false);
  });

  test("a non-string image off the wire is rejected", () => {
    const bad = { type: "set_token_image", actorId: GM, combatantId: "A", image: 7 } as unknown as SetTokenImageCommand;
    expect(applyEncounter(arena(unit("A")), bad).ok).toBe(false);
  });
});

describe("set_token_image — self-restoring inverse", () => {
  test("the first set inverts to a clear, and applying it restores the state exactly", () => {
    const s = arena(unit("A"));
    const forward = unwrap(applyEncounter(s, setTokenImage("A", URL_A)));
    expect(forward.inverse).toEqual(setTokenImage("A"));
    expect(unwrap(applyEncounter(forward.state, forward.inverse)).state).toEqual(s);
  });

  test("a replacement inverts to the previous image, and a clear inverts to the image it removed", () => {
    const s = unwrap(applyEncounter(arena(unit("A")), setTokenImage("A", URL_A))).state;
    const replace = unwrap(applyEncounter(s, setTokenImage("A", URL_B)));
    expect(replace.inverse).toEqual(setTokenImage("A", URL_A));
    expect(unwrap(applyEncounter(replace.state, replace.inverse)).state).toEqual(s);
    const clear = unwrap(applyEncounter(s, setTokenImage("A")));
    expect(clear.inverse).toEqual(setTokenImage("A", URL_A));
    expect(unwrap(applyEncounter(clear.state, clear.inverse)).state).toEqual(s);
  });

  test("undo then redo round-trip through the history", () => {
    const h = new EncounterHistory({ state: arena(unit("A")) });
    const before = h.state;
    h.applyCommand(setTokenImage("A", URL_A), GM);
    expect(h.state.combatants.A!.tokenImage).toBe(URL_A);
    h.undo(GM);
    expect(h.state).toEqual(before);
    h.redo(GM);
    expect(h.state.combatants.A!.tokenImage).toBe(URL_A);
  });
});

describe("set_token_image — GM-only at the permission gate", () => {
  test("a GM may issue it", () => {
    const s = arena(unit("A"));
    expect(canIssueEncounter({ command: setTokenImage("A", URL_A), actorId: GM, role: "gm", state: s })).toBe(true);
  });

  test("a player is denied, even on a unit it controls", () => {
    const s = arena(unit("A", { controllerSlotId: PLAYER }));
    const cmd: SetTokenImageCommand = { ...setTokenImage("A", URL_A), actorId: PLAYER };
    expect(canIssueEncounter({ command: cmd, actorId: PLAYER, role: "player", state: s })).toBe(false);
  });
});

/** The shown unit's `tokenImage`, read off whichever projected shape came back. */
function shownImage(shown: object): unknown {
  return "tokenImage" in shown ? shown.tokenImage : undefined;
}

describe("set_token_image — render-time projection", () => {
  const withImage = (c: Combatant): EncounterState =>
    unwrap(applyEncounter(arena(c), setTokenImage(c.id, URL_A))).state;

  test("a player viewing a masked hostile does not get its GM-set image", () => {
    const s = withImage(unit("H", { allegiance: "npc" }));
    const shown = projectForDisplay({ combatant: s.combatants.H!, viewerSlot: PLAYER, role: "player", state: s });
    expect("current" in shown).toBe(false); // the masked tier, so the absence below is the mask's doing
    expect("tokenImage" in shown).toBe(false);
  });

  test("the GM, and a player once the hostile is fully disclosed, do get it", () => {
    let s = withImage(unit("H", { allegiance: "npc" }));
    expect(shownImage(projectForDisplay({ combatant: s.combatants.H!, viewerSlot: null, role: "gm", state: s }))).toBe(URL_A);
    s = unwrap(applyEncounter(s, { type: "set_disclosure", actorId: GM, combatantId: "H", disclosure: "full" })).state;
    expect(shownImage(projectForDisplay({ combatant: s.combatants.H!, viewerSlot: PLAYER, role: "player", state: s }))).toBe(URL_A);
  });
});
