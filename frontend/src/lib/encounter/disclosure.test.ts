/**
 * Unit tests for the disclosure client model — the pure seam `DisclosureControl`/the `showEnemyHp`
 * toggle/the masked-render branches in `CombatWindows.tsx` all drive.
 * Mirrors `tracks.test.ts`'s discipline: `setDisclosureCommand`/
 * `setHpDisclosureCommand` are proven by applying them through the **real** `applyEncounter`
 * reducer (no mocks), and `isMaskedCombatant`/`isHpVisible` are proven against the real
 * `projectCombatantFor`/`projectEncounterFor` projection output (not a hand-built literal) —
 * exactly the shape a player's browser actually receives over the wire.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  projectCombatantFor,
  projectEncounterFor,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { isMaskedCombatant, isHpVisible, setDisclosureCommand, setHpDisclosureCommand } from "./disclosure";

const GM = "gm";
const PLAYER = "player-1";

/** A GM-owned (`controllerSlotId: null`) hostile mech — `sideOf` reads `pc`/`npc` off `allegiance`. */
function hostile(over: Partial<Combatant> = {}): Combatant {
  return {
    id: "foe",
    kind: "npc",
    name: "Sentinel",
    base: {
      maxHp: 12, maxHeat: 4, armor: 1, evasion: 9, edef: 9, speed: 3, size: 1, attackBonus: 2,
      allegiance: "npc",
    },
    current: { hp: 12, heat: 0 },
    statuses: [],
    pos: null,
    controllerSlotId: null,
    ...over,
  };
}

function arena(c: Combatant): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("e", "E"), { type: "add_combatant", actorId: GM, combatant: c })).state;
}

describe("isMaskedCombatant / isHpVisible — the render discriminants, against the real projection", () => {
  test("a never-disclosed hostile: masked for a player (Phase 4.3's RAW default), identity for the GM", () => {
    const s = arena(hostile());
    const forPlayer = projectCombatantFor({ combatant: s.combatants.foe!, viewerSlot: PLAYER, role: "player", state: s });
    expect(isMaskedCombatant(forPlayer)).toBe(true);

    // GM sees everything at every level — always the real, unmasked combatant (never even reaches
    // the disclosure check; `projectCombatantFor`'s `role === "gm"` branch is identity-first).
    const forGm = projectCombatantFor({ combatant: s.combatants.foe!, viewerSlot: GM, role: "gm", state: s });
    expect(isMaskedCombatant(forGm)).toBe(false);
    expect(forGm).toBe(s.combatants.foe!);
  });

  test("loadout-disclosed: still masked (the stat block stays locked, only weapons/systems added)", () => {
    const s = arena(hostile({ disclosure: "loadout" }));
    const forPlayer = projectCombatantFor({ combatant: s.combatants.foe!, viewerSlot: PLAYER, role: "player", state: s });
    expect(isMaskedCombatant(forPlayer)).toBe(true);
  });

  test("full-disclosed, showEnemyHp off (default): NOT masked, but HP is hidden", () => {
    const s = arena(hostile({ disclosure: "full" }));
    const forPlayer = projectCombatantFor({ combatant: s.combatants.foe!, viewerSlot: PLAYER, role: "player", state: s });
    expect(isMaskedCombatant(forPlayer)).toBe(false);
    if (isMaskedCombatant(forPlayer)) throw new Error("foe projected masked");
    expect(isHpVisible(forPlayer.current)).toBe(false);
  });

  test("full-disclosed, showEnemyHp on: NOT masked, HP visible", () => {
    const s = { ...arena(hostile({ disclosure: "full" })), showEnemyHp: true };
    const forPlayer = projectCombatantFor({ combatant: s.combatants.foe!, viewerSlot: PLAYER, role: "player", state: s });
    expect(isMaskedCombatant(forPlayer)).toBe(false);
    if (isMaskedCombatant(forPlayer)) throw new Error("foe projected masked");
    expect(isHpVisible(forPlayer.current)).toBe(true);
  });

  test("a player's own controlled unit is never masked, even with an explicit npc-side disclosure stamped on it", () => {
    const s = arena(hostile({ disclosure: "class", controllerSlotId: PLAYER }));
    const forOwner = projectCombatantFor({ combatant: s.combatants.foe!, viewerSlot: PLAYER, role: "player", state: s });
    expect(isMaskedCombatant(forOwner)).toBe(false);
    expect(forOwner).toBe(s.combatants.foe!);
  });

  test("projectEncounterFor no longer masks — the wire ships full data, so a real projectForDisplay call is what a render site must run itself (masking-display-only Phase 2, D1/D2)", () => {
    // `projectEncounterFor` is not a masking boundary: its output is the SAME reference as the
    // source `state` (nothing concealed, nothing redacted). `isMaskedCombatant` only sees a masked
    // shape once a render site projects the combatant via `projectForDisplay`. Proven against the
    // real functions, not a hand-built shape, exactly like the rest of this file.
    const s = arena(hostile());
    const wire = projectEncounterFor(s, PLAYER, "player");
    expect(wire).toBe(s);
    expect(isMaskedCombatant(wire.combatants.foe!)).toBe(false);
    const display = projectCombatantFor({ combatant: s.combatants.foe!, viewerSlot: PLAYER, role: "player", state: s });
    expect(isMaskedCombatant(display)).toBe(true);
  });
});

describe("setDisclosureCommand — the GM's 3-state DISCLOSURE control's dispatch", () => {
  for (const level of ["class", "loadout", "full"] as const) {
    test(`builds a set_disclosure command for level="${level}", applies through the real reducer`, () => {
      const s = arena(hostile());
      const cmd = setDisclosureCommand({ actorId: GM, combatantId: "foe", disclosure: level });
      expect(cmd).toEqual({ type: "set_disclosure", actorId: GM, combatantId: "foe", disclosure: level });
      const next = unwrap(applyEncounter(s, cmd)).state;
      expect(next.combatants.foe!.disclosure).toBe(level);
    });
  }
});

describe("setHpDisclosureCommand — the encounter-settings SHOW/HIDE ENEMY HP toggle's dispatch", () => {
  test("builds a set_hp_disclosure command, applies through the real reducer", () => {
    const s = arena(hostile());
    const cmd = setHpDisclosureCommand({ actorId: GM, showEnemyHp: true });
    expect(cmd).toEqual({ type: "set_hp_disclosure", actorId: GM, showEnemyHp: true });
    const next = unwrap(applyEncounter(s, cmd)).state;
    expect(next.showEnemyHp).toBe(true);
  });

  test("round-trips off again (the SHOW/HIDE pair)", () => {
    const s = unwrap(applyEncounter(arena(hostile()), setHpDisclosureCommand({ actorId: GM, showEnemyHp: true }))).state;
    const next = unwrap(applyEncounter(s, setHpDisclosureCommand({ actorId: GM, showEnemyHp: false }))).state;
    expect(next.showEnemyHp).toBe(false);
  });
});
