/**
 * `mountsNpcControl` — the NPC PLAY inspector's routing predicate (control panel vs dossier), over
 * the REAL projection. Under `decisions/0179` a control grant no longer implies visibility, so a
 * player can control an NPC that is still masked for them. Routing on `canControl` alone would hand
 * the control panel a masked combatant and `assertUnmasked` would throw.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, controlsCombatant, emptyEncounter, projectForDisplay, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { mountsNpcControl } from "./masking";
import { isMaskedCombatant } from "../disclosure";

const GM = "gm";

function hostile(grants: { co?: string[]; view?: string[] }): EncounterState {
  const c: Combatant = {
    id: "foe",
    kind: "npc",
    name: "Assault",
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    controllerSlotId: null,
    ...(grants.co ? { coControllerSlotIds: grants.co } : {}),
    ...(grants.view ? { visibilityGrantSlotIds: grants.view } : {}),
  };
  return unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: GM, combatant: c })).state;
}

function routeFor(s: EncounterState, slot: string, role: "gm" | "player"): boolean {
  const raw = s.combatants.foe!;
  const display = projectForDisplay({ combatant: raw, viewerSlot: slot, role, state: s });
  return mountsNpcControl(display, { isGm: role === "gm", canControl: role === "gm" || controlsCombatant(raw, slot) });
}

describe("mountsNpcControl — control is necessary, visibility is too", () => {
  test("CTRL + EYES: the grantee gets the control panel", () => {
    expect(routeFor(hostile({ co: ["alice"], view: ["alice"] }), "alice", "player")).toBe(true);
  });

  test("CTRL without EYES: the grantee controls a masked unit and gets the dossier", () => {
    const s = hostile({ co: ["alice"] });
    expect(controlsCombatant(s.combatants.foe!, "alice")).toBe(true); // the window: she really controls it
    expect(routeFor(s, "alice", "player")).toBe(false);
  });

  test("EYES without CTRL: sees the sheet but gets the dossier, not a control panel", () => {
    expect(routeFor(hostile({ view: ["alice"] }), "alice", "player")).toBe(false);
  });

  test("the GM always gets the control panel", () => {
    expect(routeFor(hostile({}), GM, "gm")).toBe(true);
  });
});

// Render leaves read control off the DISPLAY combatant, so a masked unit must keep its co-list or a
// CTRL-only grantee loses its turn controls and its "mine" ring.
describe("a masked display combatant keeps its control grant", () => {
  test("CTRL without EYES: masked for the grantee, and still controlled by them", () => {
    const s = hostile({ co: ["alice"] });
    const display = projectForDisplay({ combatant: s.combatants.foe!, viewerSlot: "alice", role: "player", state: s });
    expect(isMaskedCombatant(display)).toBe(true); // the window: it really is masked
    expect(controlsCombatant(display, "alice")).toBe(true);
    expect(controlsCombatant(display, "bob")).toBe(false);
  });
});

