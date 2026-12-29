/**
 * `summarizeAttackGlance` (`comms-attack-reaction-cards` 2.1) over the SAME captured records the
 * narrator's golden tests pin (`narrate.fixtures.ts`): a Mortar Blast whose three caught targets
 * came up CRIT / HIT / MISS, a Barrage opener and its Aux rider, a real Invade, the class-tier
 * Bombard record, and the structure/destruction cascades. Each assertion is the whole glance (or
 * the whole target row), so a field that appears or disappears unannounced fails here.
 */
import { describe, expect, test } from "bun:test";
import { redactUndisclosedSteps, undisclosedSourceNames, type CombatantId, type ResolvedStep, type Combatant } from "@lancer-vtt/domain";
import { summarizeAttackGlance } from "./glance";
import {
  REAL_BARRAGE_OPENER_ABOUT,
  REAL_BARRAGE_OPENER_STEPS,
  REAL_BARRAGE_RIDER_ABOUT,
  REAL_BARRAGE_RIDER_STEPS,
  REAL_BOMBARD_ABOUT,
  REAL_BOMBARD_STEPS,
  REAL_DESTRUCTION_STEPS,
  REAL_INVADE_ABOUT,
  REAL_INVADE_STEPS,
  REAL_MORTAR_ABOUT,
  REAL_MORTAR_BLAST_STEPS,
  REAL_SELF_HEAT_STEPS,
  REAL_STRUCTURING_HIT_STEPS,
  REAL_UNARMED_ABOUT,
  REAL_VULTURE_ABOUT,
} from "./narrate.fixtures";

const NAMES: Record<string, string> = { atk: "Gunner", atk2: "Atk2", def: "Defender", bomb: "Bombard", t1: "Target 1", t2: "Target 2", t3: "Target 3" };
const names = (id: CombatantId) => NAMES[id] ?? id;

describe("summarizeAttackGlance — per-target headline rows off the record", () => {
  test("a REAL Mortar Blast: one row per caught target, CRIT / HIT / MISS, each with only its own damage", () => {
    expect(summarizeAttackGlance({ steps: REAL_MORTAR_BLAST_STEPS, about: REAL_MORTAR_ABOUT, names })).toEqual({
      actor: { id: "atk", name: "Gunner" },
      weapon: { name: "Mortar", area: "Blast 1" },
      targets: [
        { target: { id: "t1", name: "Target 1" }, outcome: "CRIT", damage: [{ total: 7, dtype: "explosive" }], toHit: { total: 23, verdict: "beats", vs: "EVA", def: 8 }, chips: [] },
        { target: { id: "t2", name: "Target 2" }, outcome: "HIT", damage: [{ total: 5, dtype: "explosive" }], toHit: { total: 15, verdict: "beats", vs: "EVA", def: 8 }, chips: [] },
        { target: { id: "t3", name: "Target 3" }, outcome: "MISS", damage: [], toHit: { total: 6, verdict: "short of", vs: "EVA", def: 8 }, chips: [] },
      ],
      self: [],
    });
  });

  test("a REAL Barrage opener and its Aux rider: post-armor damage, the shot key and noBonus passed through", () => {
    const opener = summarizeAttackGlance({ steps: REAL_BARRAGE_OPENER_STEPS, about: { ...REAL_BARRAGE_OPENER_ABOUT, shot: { action: "barrage", index: 1 } }, names });
    expect(opener).toEqual({
      actor: { id: "atk2", name: "Atk2" },
      weapon: { name: "Assault Rifle" },
      shot: { action: "barrage", index: 1 },
      // 5 rolled, armor 1: the glance's number is what the target took, 4.
      targets: [{ target: { id: "t1", name: "Target 1" }, outcome: "HIT", damage: [{ total: 4, dtype: "kinetic" }], toHit: { total: 18, verdict: "beats", vs: "EVA", def: 8 }, chips: [] }],
      self: [],
    });
    const rider = summarizeAttackGlance({ steps: REAL_BARRAGE_RIDER_STEPS, about: { ...REAL_BARRAGE_RIDER_ABOUT, shot: { action: "barrage", index: 3 } }, names });
    expect(rider?.shot).toEqual({ action: "barrage", index: 3 });
    expect(rider?.noBonus).toBe(true);
    expect(rider?.targets).toEqual([{ target: { id: "t3", name: "Target 3" }, outcome: "HIT", damage: [{ total: 2, dtype: "kinetic" }], toHit: { total: 18, verdict: "beats", vs: "EVA", def: 8 }, chips: [] }]);
  });

  test("a melee weapon carries melee through to the weapon line", () => {
    const glance = summarizeAttackGlance({ steps: REAL_STRUCTURING_HIT_STEPS, about: { ...REAL_UNARMED_ABOUT, weapon: { ...REAL_UNARMED_ABOUT.weapon!, melee: true } }, names });
    expect(glance?.weapon).toEqual({ name: "Unarmed strike", melee: true });
  });

  test("a REAL Invade: a tech row vs E-DEF, no damage, the landed statuses and heat as chips, the recorded option on the tech line", () => {
    const about = { ...REAL_INVADE_ABOUT, techOption: { id: "fragment_signal", name: "Fragment Signal", action: "Invade" } };
    expect(summarizeAttackGlance({ steps: REAL_INVADE_STEPS, about, names })).toEqual({
      actor: { id: "atk", name: "Gunner" },
      tech: { action: "Invade", option: "Fragment Signal" },
      targets: [
        {
          target: { id: "def", name: "Defender" },
          outcome: "HIT",
          damage: [],
          toHit: { total: 12, verdict: "beats", vs: "E-DEF", def: 8 },
          chips: [
            { kind: "status_gained", text: "+IMPAIRED" },
            { kind: "status_gained", text: "+SLOWED" },
            { kind: "heat", text: "+2 HEAT" },
          ],
        },
      ],
      self: [],
    });
    // The captured pre-1.3 record carries no option: the tech line is present and empty, never guessed.
    expect(summarizeAttackGlance({ steps: REAL_INVADE_STEPS, about: REAL_INVADE_ABOUT, names })?.tech).toEqual({});
  });

  test("the class-tier Bombard record, run through the shipped redaction walk: no weapon line, the numbers intact, no hidden name anywhere", () => {
    const bombard: Combatant = {
      id: "bomb",
      kind: "npc",
      name: "Bombard",
      base: {
        maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "npc",
        weapons: [{ id: "npcf_bombard_cannon_bombard", name: "Bombard Cannon", damage: { count: 0, sides: 6, bonus: 5, type: "explosive" }, ap: false, overkill: false, reliable: 0 }],
      },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    const steps: ResolvedStep[] = redactUndisclosedSteps(REAL_BOMBARD_STEPS, (id) => (id === "bomb" ? undisclosedSourceNames(bombard) : undefined), "bomb");
    const glance = summarizeAttackGlance({ steps, about: REAL_BOMBARD_ABOUT, names });
    expect(glance).toEqual({
      actor: { id: "bomb", name: "Bombard" },
      targets: [{ target: { id: "t1", name: "Target 1" }, outcome: "HIT", damage: [{ total: 5, dtype: "explosive" }], toHit: { total: 13, verdict: "beats", vs: "EVA", def: 8 }, chips: [] }],
      self: [],
    });
    expect(JSON.stringify(glance).includes("Bombard Cannon")).toBe(false);
    // A class-tier hostile's Invade: the sentinel option reads through as recorded.
    const redactedInvade = summarizeAttackGlance({ steps: REAL_INVADE_STEPS, about: { ...REAL_INVADE_ABOUT, techOption: { name: "undisclosed feature", action: "Invade" } }, names });
    expect(redactedInvade?.tech).toEqual({ action: "Invade", option: "undisclosed feature" });
  });
});

describe("summarizeAttackGlance — chips name events, never remainders (settled item 3)", () => {
  test("a REAL structuring hit reads −1 STRUCTURE and the table's status, never the structure left", () => {
    const glance = summarizeAttackGlance({ steps: REAL_STRUCTURING_HIT_STEPS, about: REAL_UNARMED_ABOUT, names });
    expect(glance?.targets).toEqual([
      {
        target: { id: "def", name: "Defender" },
        outcome: "HIT",
        damage: [{ total: 4, dtype: "kinetic" }],
        toHit: { total: 16, verdict: "beats", vs: "EVA", def: 8 },
        chips: [
          { kind: "status_gained", text: "+IMPAIRED" },
          { kind: "structure", text: "−1 STRUCTURE" },
        ],
      },
    ]);
    // The record carries `track: 3` (the structure left) on its table_check; the glance never says it.
    expect(JSON.stringify(glance)).not.toMatch(/left|\b3 STRUCTURE/);
  });

  test("a REAL destruction reads −1 STRUCTURE and DESTROYED", () => {
    const chips = summarizeAttackGlance({ steps: REAL_DESTRUCTION_STEPS, about: REAL_UNARMED_ABOUT, names })?.targets[0]?.chips;
    expect(chips).toEqual([
      { kind: "structure", text: "−1 STRUCTURE" },
      { kind: "destroyed", text: "DESTROYED" },
    ]);
  });

  test("a REAL tg_heat_self shot puts the wielder's heat on the self chips, not on the target", () => {
    const glance = summarizeAttackGlance({ steps: REAL_SELF_HEAT_STEPS, about: REAL_VULTURE_ABOUT, names });
    expect(glance?.targets[0]?.chips).toEqual([]);
    expect(glance?.self).toEqual([{ kind: "heat", text: "+1 HEAT" }]);
  });

  test("heat-typed DAMAGE is a damage entry, and its heat_delta twin does not repeat as a chip", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 8, result: "hit" },
      { op: "damage", dtype: "heat", dice: [2], sides: 6, bonus: 0, preMitigation: 2, ap: false, armor: 0, resisted: false, final: 2, crit: false, target: "def", source: { kind: "weapon", name: "Plasma Torch" } },
      { op: "heat_delta", target: "def", delta: 2 },
    ];
    expect(summarizeAttackGlance({ steps, names })?.targets[0]).toEqual({
      target: { id: "def", name: "Defender" },
      outcome: "HIT",
      damage: [{ total: 2, dtype: "heat" }],
      toHit: { total: 14, verdict: "beats", vs: "EVA", def: 8 },
      chips: [],
    });
  });

  test("an Invisible target's pre-roll miss is a MISS row with its chance and no to-hit line", () => {
    const steps: ResolvedStep[] = [{ op: "miss_chance", attacker: "atk", target: "def", coin: 1, chance: 0.5 }, { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 }];
    expect(summarizeAttackGlance({ steps, names })?.targets).toEqual([{ target: { id: "def", name: "Defender" }, outcome: "MISS", damage: [], missChance: 0.5, chips: [] }]);
  });

  test("a resolution with no attack in it has no glance", () => {
    expect(summarizeAttackGlance({ steps: [{ op: "hp_delta", target: "def", delta: -3 }], names })).toBeUndefined();
  });
});
