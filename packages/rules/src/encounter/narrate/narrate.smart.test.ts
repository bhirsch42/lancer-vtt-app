/**
 * A Smart weapon attack checks E-Defense but is still a weapon attack: the story line names the
 * weapon and the glance carries no tech block. A tech attack's `about` records no weapon, which is
 * what tells the two apart (`session-stable` 1.7, rehearsal 2026-10-10 finding 5).
 */
import { describe, expect, test } from "bun:test";
import type { CombatantId, ResolutionAbout, ResolvedStep } from "@lancer-vtt/domain";
import { narrateResolution } from "./narrate";
import { summarizeAttackGlance } from "./glance";
import { REAL_INVADE_ABOUT, REAL_INVADE_STEPS } from "./narrate.fixtures";

const NAMES: Record<string, string> = { atk: "Starfighter", def: "Berserker" };
const names = (cid: CombatantId) => NAMES[cid] ?? cid;

const NEXUS_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 12, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 2, total: 14, vs: "edef", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [2], sides: 6, bonus: 0, preMitigation: 2, ap: false, armor: 0, resisted: false, final: 2, crit: false, target: "def", source: { kind: "weapon", name: "Nexus (Hunter-Killer)", id: "mw_nexus_hunter_killer" } },
  { op: "hp_delta", target: "def", delta: -2 },
];
const NEXUS_ABOUT: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Nexus (Hunter-Killer)", id: "mw_nexus_hunter_killer" }, targets: ["def"] };

describe("a Smart weapon attack narrates as a weapon attack", () => {
  test("the story line fires the weapon, and the TO HIT row still reads vs E-Def", () => {
    const r = narrateResolution({ steps: NEXUS_STEPS, kind: "attack", about: NEXUS_ABOUT, names });
    expect(r.story).toBe("Starfighter fires the Nexus (Hunter-Killer) at Berserker — HIT, 2 damage.");
    expect(r.receipt[0]?.text).toContain("E-Def 8");
  });

  test("the glance names the weapon and carries no tech block", () => {
    const g = summarizeAttackGlance({ steps: NEXUS_STEPS, about: NEXUS_ABOUT, names });
    expect(g?.weapon?.name).toBe("Nexus (Hunter-Killer)");
    expect(g?.tech).toBeUndefined();
  });

  test("a real tech attack (no weapon on `about`) still narrates as one", () => {
    expect(narrateResolution({ steps: REAL_INVADE_STEPS, kind: "attack", about: REAL_INVADE_ABOUT, names }).story).toBe("Starfighter makes a tech attack on Berserker — HIT.");
    expect(summarizeAttackGlance({ steps: REAL_INVADE_STEPS, about: REAL_INVADE_ABOUT, names })?.tech).toBeDefined();
  });
});
