/**
 * `miniForecast` (`projects/target-mini-forecasts.md` 1.1): the badge a legal target carries while
 * an attack is armed. And the full card's headline, roll line and Armor line
 * (`projects/forecast-card-headline.md` 1.1). The forecast literal is the shape `forecastAttack` returns; it goes through
 * the real `maskAttackForecast` and `attackForecastRows`, so a masked and an unmasked viewer are
 * the same two paths the board takes.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, maskAttackForecast, type AttackForecast, type AttackForecastDamage, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { attackForecastRows, miniForecast } from "./attackForecastView";

function pc(): Combatant {
  return {
    id: "P",
    kind: "mech",
    name: "P",
    controllerSlotId: "p1",
    base: { maxHp: 10, maxHeat: 6, armor: 1, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc", weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A hostile never disclosed to the player: its Evasion is hidden from them. */
function hostile(): Combatant {
  return {
    id: "H",
    kind: "npc",
    name: "H",
    base: { maxHp: 12, armor: 2, evasion: 10, edef: 8, speed: 4, size: 1, allegiance: "npc", weapons: [] },
    current: { hp: 12, heat: 0 },
    statuses: [],
  };
}

function scene(): EncounterState {
  return { ...emptyEncounter("enc", "Arena"), combatants: { P: pc(), H: hostile() } };
}

function forecast(net: number): AttackForecast {
  return {
    attackerId: "P",
    targetId: "H",
    weaponId: "w",
    techAttack: false,
    contributions: [],
    net,
    bonus: 1,
    cover: "none",
    defence: { vs: "evasion", value: 10 },
    damage: null,
    riders: { advantage: false, consumeOnHit: [] },
    warnings: [],
    hitChance: { hit: 0.62, crit: 0.05 },
  };
}

const GM = { viewerSlot: null, role: "gm" as const };
const PLAYER = { viewerSlot: "p1", role: "player" as const };

function mini(net: number, viewer: typeof GM | typeof PLAYER) {
  const state = scene();
  return miniForecast(attackForecastRows(state, maskAttackForecast(forecast(net), { state, ...viewer })));
}

describe("miniForecast", () => {
  test("unmasked: the net roll and the hit chance", () => {
    expect(mini(1, GM)).toEqual({ net: "+1 ACC", hit: "62%" });
    expect(mini(-2, GM)).toEqual({ net: "−2 DIFF", hit: "62%" });
  });

  test("a net of zero reads STRAIGHT, the badge's short form of STRAIGHT ROLL", () => {
    expect(mini(0, GM)).toEqual({ net: "STRAIGHT", hit: "62%" });
  });

  test("masked: the net roll stays known, the hit chance is ??", () => {
    expect(mini(-1, PLAYER)).toEqual({ net: "−1 DIFF", hit: "??" });
    expect(mini(0, PLAYER)).toEqual({ net: "STRAIGHT", hit: "??" });
  });
});

function rows(f: AttackForecast, viewer: typeof GM | typeof PLAYER = GM) {
  const state = scene();
  return attackForecastRows(state, maskAttackForecast(f, { state, ...viewer }));
}

function withDamage(damage: Partial<AttackForecastDamage>, types: { type: "kinetic" | "burn" | "heat"; armor: number }[] = [{ type: "kinetic", armor: 2 }]): AttackForecast {
  const perType = types.map((t, instance) => ({ instance, ...t, resistant: false, immune: false, doubled: false }));
  return { ...forecast(0), damage: { ap: false, armor: 2, armorIgnored: false, perType, doubled: false, substituteStructure: false, overshield: 0, ...damage } };
}

describe("the card's headline", () => {
  test("the hit chance leads, with the net as its tag", () => {
    expect(rows(forecast(-2)).headline).toEqual({ text: "62% HIT", tag: "−2 DIFF" });
    expect(rows(forecast(0)).headline).toEqual({ text: "62% HIT", tag: "STRAIGHT ROLL" });
  });

  test("masked: no hit chance, so the net leads alone", () => {
    expect(rows(forecast(1), PLAYER).headline).toEqual({ text: "+1 ACC" });
  });
});

describe("the roll line: the dice as they run (Core p.13, the highest d6 applies)", () => {
  test("difficulty subtracts the best of the pool; one die is just 1d6", () => {
    expect(rows(forecast(-2)).rollText).toBe("1d20 +1 −best of 2d6");
    expect(rows(forecast(-1)).rollText).toBe("1d20 +1 −1d6");
    expect(rows(forecast(3)).rollText).toBe("1d20 +1 +best of 3d6");
  });

  test("a net of zero rolls no d6, and a zero bonus prints nothing", () => {
    expect(rows(forecast(0)).rollText).toBe("1d20 +1");
    expect(rows({ ...forecast(1), bonus: 0 }).rollText).toBe("1d20 +1d6");
  });
});

describe("the Armor line: what Armor does to this hit's damage", () => {
  test("Armor subtracts its rating", () => {
    expect(rows(withDamage({})).damage).toEqual(["ARMOR 2: −2 damage"]);
  });

  test("an AP weapon ignores it", () => {
    expect(rows(withDamage({ ap: true }, [{ type: "kinetic", armor: 0 }])).damage).toEqual(["AP: ignores ARMOR 2"]);
  });

  test("no Armor, no line", () => {
    expect(rows(withDamage({ armor: 0 }, [{ type: "kinetic", armor: 0 }])).damage).toEqual([]);
    expect(rows(withDamage({ armor: 0, ap: true }, [{ type: "kinetic", armor: 0 }])).damage).toEqual([]);
  });

  test("burn and heat skip Armor, so the line names the types it does reduce", () => {
    expect(rows(withDamage({}, [{ type: "kinetic", armor: 2 }, { type: "burn", armor: 0 }])).damage).toEqual(["ARMOR 2: −2 kinetic damage"]);
    expect(rows(withDamage({}, [{ type: "burn", armor: 0 }])).damage).toEqual(["ARMOR 2: no effect on burn"]);
  });

  test("Shredded ignores it", () => {
    expect(rows(withDamage({ armor: 0, armorIgnored: true }, [{ type: "kinetic", armor: 0 }])).damage).toEqual(["SHREDDED: ignores ARMOR"]);
  });

  test("masked: the rating is ??, and an AP weapon still says it ignores it", () => {
    expect(rows(withDamage({}), PLAYER).damage).toEqual(["ARMOR ??", "RESIST ??  IMMUNE ??", "OVERSHIELD ??"]);
    expect(rows(withDamage({ ap: true }), PLAYER).damage![0]).toBe("AP: ignores ARMOR");
  });
});
