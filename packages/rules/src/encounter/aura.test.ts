/**
 * Drone auras (`ll1-drones` 3.1–3.2, `decisions/0201` D2/D3): the live-aura query and the three
 * static facets at their read sites, off hand-placed drones carrying an `auraProfile`. The authored
 * drones (Hive, Lotus) are proven off the real overlay in their entry tests.
 *
 * The scene is one row: a pc-side drone `D` at (6,0) with a Burst 2 field covering x 4..8.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  customTerrainCell,
  emptyEncounter,
  hasStatus,
  squareCell,
  type AuraFacet,
  type Cell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { unwrap, type RequestAttack, type RequestHide } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { auraFacetSource, inAura, liveAuras } from "./aura";
import { revealExposedHiddenSteps } from "./hide";
import { diceInputSource, resolve, type Resolved } from "./resolve";
import { refereeSelfAction } from "./referee/refereeSelfAction";
import { SEED_OVERLAY } from "./effects";

const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 20 }] };
const BLADE: WeaponProfile = { id: "w_blade", name: "Blade", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "threat", val: 1 }] };

const ALL_FACETS: AuraFacet[] = ["ally_soft_cover", "deny_invisible", "deny_hide"];

function unit(id: string, opts: { pos: Cell; side: "pc" | "npc"; statuses?: string[]; size?: number }): Combatant {
  return {
    id,
    kind: opts.side === "pc" ? "mech" : "npc",
    name: id,
    pos: opts.pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: opts.size ?? 1, attackBonus: 0, weapons: [RIFLE, BLADE], allegiance: opts.side },
    current: { hp: 20, heat: 0 },
    statuses: (opts.statuses ?? []).map((name) => ({ name, expiry: { kind: "until_removed" } as const })),
  };
}

function drone(opts: { pos?: Cell | null; facets?: AuraFacet[]; destroyed?: boolean } = {}): Combatant {
  return {
    id: "D",
    kind: "drone",
    name: "Hive Drone",
    pos: opts.pos === undefined ? squareCell(6, 0) : opts.pos,
    base: { maxHp: 5, armor: 0, evasion: 10, edef: 10, speed: 0, size: 0.5, allegiance: "pc" },
    current: { hp: 5 },
    statuses: opts.destroyed ? [{ name: "Destroyed", expiry: { kind: "until_removed" } }] : [],
    auraProfile: { radius: 2, facets: opts.facets ?? ALL_FACETS },
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function attack(state: EncounterState, args: { attacker: string; target: string; weapon?: string; tech?: true; dice: number[] }): Resolved {
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: args.attacker,
    target: { kind: "unit", id: args.target },
    accuracy: 0,
    ...(args.tech ? { tech: true } : { weapon: args.weapon ?? "w_rifle" }),
  };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource(args.dice)), actorId: "authority", effects: {} });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const toHit = (r: Resolved): ToHitStep | undefined => r.steps.find((x): x is ToHitStep => x.op === "to_hit");
const cover = (state: EncounterState, args: Parameters<typeof attack>[1]) => toHit(attack(state, args))?.cover;

function hide(state: EncounterState, actor: string) {
  const intent: RequestHide = { type: "request_hide", actor };
  return refereeSelfAction(state, intent, { actorId: "authority" });
}

describe("liveAuras / inAura — the live-aura query (3.1)", () => {
  test("a placed drone with a profile projects; an unplaced or Destroyed one projects nothing", () => {
    expect(liveAuras(arena(drone())).map((a) => a.drone.id)).toEqual(["D"]);
    expect(liveAuras(arena(drone({ pos: null })))).toEqual([]);
    expect(liveAuras(arena(drone({ destroyed: true })))).toEqual([]);
  });

  test("membership is 'at least partially within': a Size 2 footprint touching the edge counts, one cell past it does not", () => {
    // `big` covers x 3..4 (x 4 is the field's edge); `far` covers x 1..2.
    const state = arena(drone(), unit("big", { pos: squareCell(3, 0), side: "pc", size: 2 }), unit("far", { pos: squareCell(1, 0), side: "pc", size: 2 }));
    const [aura] = liveAuras(state);
    expect(inAura(state, aura!, state.combatants.big!)).toBe(true);
    expect(inAura(state, aura!, state.combatants.far!)).toBe(false);
  });

  test("the field moves with the drone: the same character is in after a move and out after another", () => {
    let state = arena(drone(), unit("B", { pos: squareCell(9, 0), side: "pc" }));
    expect(auraFacetSource(state, state.combatants.B!, "ally_soft_cover")).toBeUndefined();
    state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "D", to: squareCell(8, 0) })).state;
    expect(auraFacetSource(state, state.combatants.B!, "ally_soft_cover")?.id).toBe("D");
  });
});

describe("ally_soft_cover — the cover fold floors an allied target to soft (3.2)", () => {
  const scene = (...extra: Combatant[]) =>
    arena(drone({ facets: ["ally_soft_cover"] }), unit("E", { pos: squareCell(0, 0), side: "npc" }), unit("B", { pos: squareCell(7, 0), side: "pc" }), unit("H", { pos: squareCell(5, 0), side: "npc" }), unit("A", { pos: squareCell(0, 2), side: "pc" }), ...extra);

  test("a ranged attack on an ally inside the field is at soft cover (−1); the drone itself too", () => {
    const r = attack(scene(), { attacker: "E", target: "B", dice: [12, 5, 4] });
    expect(toHit(r)).toMatchObject({ cover: "soft", statusAccuracy: { cover: -1 } });
    expect(cover(scene(), { attacker: "E", target: "D", dice: [12, 5, 4] })).toBe("soft");
  });

  test("wrong side: a hostile inside the field gets none", () => {
    expect(cover(scene(), { attacker: "A", target: "H", dice: [12, 4] })).toBeUndefined();
  });

  test("melee and tech attacks are unaffected", () => {
    const adjacent = scene(unit("M", { pos: squareCell(8, 0), side: "npc" }));
    expect(cover(adjacent, { attacker: "M", target: "B", weapon: "w_blade", dice: [12, 4] })).toBeUndefined();
    expect(cover(scene(), { attacker: "E", target: "B", tech: true, dice: [12, 4] })).toBeUndefined();
  });

  test("it never stacks past hard: hard terrain on the line stays −2", () => {
    // N fires from straight below B, across a hard-cover cell adjacent to it.
    const base = scene(unit("N", { pos: squareCell(7, 5), side: "npc" }));
    const state = unwrap(applyEncounter(base, { type: "set_terrain", actorId: "gm", cell: squareCell(7, 1), terrain: customTerrainCell({ cover: "hard" }) })).state;
    const r = attack(state, { attacker: "N", target: "B", dice: [12, 5, 5, 4] });
    expect(toHit(r)).toMatchObject({ cover: "hard", statusAccuracy: { cover: -2 } });
  });

  test("an ally outside the field, and any ally once the drone is Destroyed or unplaced, gets none", () => {
    expect(cover(scene(unit("O", { pos: squareCell(10, 0), side: "pc" })), { attacker: "E", target: "O", dice: [12, 4] })).toBeUndefined();
    for (const d of [drone({ facets: ["ally_soft_cover"], destroyed: true }), drone({ facets: ["ally_soft_cover"], pos: null })]) {
      const state = arena(d, unit("E", { pos: squareCell(0, 0), side: "npc" }), unit("B", { pos: squareCell(7, 0), side: "pc" }));
      expect(cover(state, { attacker: "E", target: "B", dice: [12, 4] })).toBeUndefined();
    }
  });
});

describe("deny_invisible — no coin for a hostile inside the field (3.2)", () => {
  const scene = (target: Combatant) => arena(drone({ facets: ["deny_invisible"] }), unit("A", { pos: squareCell(5, 3), side: "pc" }), target);

  test("an Invisible hostile inside has no coin flip; one outside does", () => {
    const inside = attack(scene(unit("H", { pos: squareCell(5, 0), side: "npc", statuses: ["Invisible"] })), { attacker: "A", target: "H", dice: [12, 4] });
    expect(inside.steps.some((s) => s.op === "miss_chance")).toBe(false);
    expect(toHit(inside)?.d20).toBe(12);
    const outside = attack(scene(unit("H", { pos: squareCell(10, 0), side: "npc", statuses: ["Invisible"] })), { attacker: "A", target: "H", dice: [1] });
    expect(outside.steps).toEqual([{ op: "miss_chance", attacker: "A", target: "H", coin: 1, chance: 0.5 }]);
  });

  test("wrong side: an allied Invisible character inside keeps its coin", () => {
    const state = arena(drone({ facets: ["deny_invisible"] }), unit("E", { pos: squareCell(5, 3), side: "npc" }), unit("B", { pos: squareCell(5, 0), side: "pc", statuses: ["Invisible"] }));
    expect(attack(state, { attacker: "E", target: "B", dice: [1] }).steps).toEqual([{ op: "miss_chance", attacker: "E", target: "B", coin: 1, chance: 0.5 }]);
  });

  test("only Invisible's miss chance goes: another miss-chance source on the same hostile still flips its coin", () => {
    const state = scene(unit("H", { pos: squareCell(5, 0), side: "npc", statuses: ["Invisible", "Blurred"] }));
    const overlay = { ...SEED_OVERLAY, Blurred: { id: "Blurred", effects: [{ kind: "replacement" as const, name: "Blurred", on: "attack_attempt" as const, instead: { op: "miss_chance" as const, chance: 0.25 } }] } };
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "H" }, weapon: "w_rifle", accuracy: 0 };
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([1])), actorId: "authority", effects: { overlay } });
    expect(r.kind === "resolved" && r.steps).toEqual([{ op: "miss_chance", attacker: "A", target: "H", coin: 1, chance: 0.25 }]);
  });
});

describe("deny_hide — the Hide action is refused inside the field (3.2)", () => {
  const scene = (h: Combatant) => arena(drone({ facets: ["deny_hide"] }), unit("A", { pos: squareCell(5, 3), side: "pc" }), h);

  test("an Invisible hostile can Hide outside the field and is refused inside it, ahead of the Invisible bypass", () => {
    const outside = hide(scene(unit("H", { pos: squareCell(10, 0), side: "npc", statuses: ["Invisible"] })), "H");
    expect(outside.rejection).toBeUndefined();
    expect(hasStatus(outside.finalState.combatants.H!.statuses, "Hidden")).toBe(true);
    const inside = hide(scene(unit("H", { pos: squareCell(5, 0), side: "npc", statuses: ["Invisible"] })), "H");
    expect(inside.rejection?.message).toContain("field");
  });

  test("the Prowling waiver doesn't beat it either", () => {
    expect(hide(scene(unit("H", { pos: squareCell(5, 0), side: "npc", statuses: ["Prowling"] })), "H").rejection?.message).toContain("field");
  });

  test("wrong side: an allied Invisible character inside Hides", () => {
    const state = arena(drone({ facets: ["deny_hide"] }), unit("E", { pos: squareCell(5, 3), side: "npc" }), unit("B", { pos: squareCell(5, 0), side: "pc", statuses: ["Invisible"] }));
    expect(hide(state, "B").rejection).toBeUndefined();
  });

  test("the reveal legs don't read it: a Hidden hostile inside the field stays Hidden mid-turn", () => {
    const state = scene(unit("H", { pos: squareCell(5, 0), side: "npc", statuses: ["Invisible", "Hidden"] }));
    expect(revealExposedHiddenSteps(state)).toEqual([]);
  });
});
