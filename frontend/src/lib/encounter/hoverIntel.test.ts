/**
 * {@link hoverIntelFor} (`projects/hover-intel.md` 1.1): the zones hovering a unit paints, cut to
 * what the viewer knows. The knowledge gate is the load-bearing part: the wire carries full enemy
 * data, so each masked case is paired with the GM's view of the same fixture, which must draw.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  attackReachCellList,
  attackReachKeys,
  customTerrainCell,
  destroyedItemResourceKey,
  emptyEncounter,
  encodeWeaponModeLatch,
  IMMOBILIZED_STATUS,
  planningTurnState,
  reachableCells,
  squareCell,
  weaponModeLatchKey,
  worldFor,
  type ActorRole,
  type Combatant,
  type DisclosureLevel,
  type EncounterState,
  type WeaponProfile,
  type WeaponRange,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useTargetingWashes } from "../../routes/home/combatApp/useTargetingWashes";
import type { ActionDraft } from "./combatInspector";
import { hoverIntelFor } from "./hoverIntel";

const ALICE = "alice";
const GM = "gm";

function weapon(id: string, range: WeaponRange[], over: Partial<WeaponProfile> = {}): WeaponProfile {
  return { id, name: id, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range, ap: false, overkill: false, reliable: 0, ...over };
}

const RIFLE = weapon("rifle", [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }]);
const CARBINE = weapon("carbine", [{ kind: "range", val: 10 }]);
const FLAMER = weapon("flamer", [{ kind: "cone", val: 3 }]);
const LANCE = weapon("lance", [{ kind: "line", val: 8 }]);
const NOVA = weapon("nova", [{ kind: "burst", val: 2 }]);
const SWORD = weapon("sword", [{ kind: "threat", val: 1 }]);

function unit(id: string, over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, weapons: [SWORD] },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
    ...over,
  };
}

/** `mine` (alice's mech at 5,5), `npc` (a hostile at 14,14 with the whole arsenal), `crate` (an object). */
function arena(opts: { npc?: Partial<Combatant>; disclosure?: DisclosureLevel; showEnemyHp?: boolean } = {}): EncounterState {
  let s = emptyEncounter("enc-1", "Arena", "2d-square");
  const add = (c: Combatant, cell?: [number, number]) => {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
    if (cell) s = unwrap(applyEncounter(s, { type: "place_token", actorId: GM, combatantId: c.id, to: squareCell(cell[0], cell[1]) })).state;
  };
  add(unit("mine", { controllerSlotId: ALICE }), [5, 5]);
  add(
    unit("npc", {
      kind: "npc",
      base: { allegiance: "npc", maxHp: 12, armor: 1, evasion: 8, edef: 8, speed: 5, size: 1, weapons: [RIFLE, CARBINE, FLAMER, LANCE, NOVA, SWORD] },
      current: { hp: 12 },
      ...opts.npc,
    }),
    [14, 14],
  );
  add(unit("crate", { kind: "object", base: { allegiance: "npc", maxHp: 5, armor: 0, evasion: 5, edef: 5, speed: 0, size: 1 } }), [8, 8]);
  add(unit("unplaced", { controllerSlotId: ALICE }));
  if (opts.disclosure) s = unwrap(applyEncounter(s, { type: "set_disclosure", actorId: GM, combatantId: "npc", disclosure: opts.disclosure })).state;
  if (opts.showEnemyHp !== undefined) s = unwrap(applyEncounter(s, { type: "set_hp_disclosure", actorId: GM, showEnemyHp: opts.showEnemyHp })).state;
  return s;
}

const intel = (state: EncounterState, hoveredId: string, role: ActorRole = "player") =>
  hoverIntelFor({ state, hoveredId, viewer: { role, viewerSlot: role === "gm" ? null : ALICE } });
/** The on-board reach wash: what an unwalled ring holds once the sightline pass drops off-board cells. */
const reachOf = (state: EncounterState, id: string, range: WeaponRange[]) =>
  new Set(attackReachCellList(state, state.combatants[id]!, range)!.filter((r) => worldFor(state).inBounds(r.cell)).map((r) => r.key));

describe("hoverIntelFor — what the viewer knows", () => {
  test("a class-tier hostile: the player gets no move zone and no rings; the GM, both", () => {
    const s = arena({ disclosure: "class" });
    expect(intel(s, "npc")).toEqual({ move: null, rings: [], cover: new Map(), passMs: 0 });
    const gm = intel(s, "npc", "gm")!;
    expect(gm.move?.size ?? 0).toBeGreaterThan(1);
    expect(gm.rings.length).toBeGreaterThan(0);
  });

  test("a hostile never disclosed reads as class tier (the RAW default)", () => {
    expect(intel(arena(), "npc")).toEqual({ move: null, rings: [], cover: new Map(), passMs: 0 });
  });

  test("a loadout-tier hostile: rings from its known weapons, still no move zone (Speed is stat block, F1)", () => {
    const s = arena({ disclosure: "loadout" });
    const seen = intel(s, "npc")!;
    expect(seen.move).toBeNull();
    expect(seen.rings.map((r) => r.reach)).toEqual([10, 8, 3, 2, 1]);
  });

  test("a full-tier hostile draws everything, with live HP hidden by policy or not", () => {
    for (const showEnemyHp of [true, false]) {
      const s = arena({ disclosure: "full", showEnemyHp });
      const seen = intel(s, "npc")!;
      expect(seen.move).toEqual(reachableCells(planningTurnState(s, "npc"), s.combatants.npc!));
      expect(seen.rings.map((r) => r.reach)).toEqual([10, 8, 3, 2, 1]);
    }
  });

  test("the player's own unit is never masked", () => {
    const seen = intel(arena(), "mine")!;
    expect(seen.move?.size ?? 0).toBeGreaterThan(1);
    expect(seen.rings.map((r) => r.reach)).toEqual([1]);
  });

  test("a non-character or an unplaced unit gets no intel at all", () => {
    const s = arena();
    expect(intel(s, "crate", "gm")).toBeNull();
    expect(intel(s, "unplaced", "gm")).toBeNull();
    expect(intel(s, "nobody", "gm")).toBeNull();
  });
});

describe("hoverIntelFor — rings", () => {
  test("each ring is the armed wash of its reach, measured from where the unit stands (F2)", () => {
    const s = arena();
    const rings = intel(s, "npc", "gm")!.rings;
    // Range 10 + Blast 1 aims out to 10; a bare Cone 3 / Line 8 reaches its length; Burst 2 its radius; melee its Threat.
    expect(rings.map((r) => [r.reach, r.weapons])).toEqual([
      [10, ["rifle", "carbine"]],
      [8, ["lance"]],
      [3, ["flamer"]],
      [2, ["nova"]],
      [1, ["sword"]],
    ]);
    for (const r of rings) expect(r.keys).toEqual(reachOf(s, "npc", [{ kind: "range", val: r.reach }])!);
  });

  test("a drag's drop cell re-centres every ring there and carries no move zone of its own (intel-follows-selection)", () => {
    const s = arena();
    const at = squareCell(3, 3);
    const moved = { ...s, combatants: { ...s.combatants, npc: { ...s.combatants.npc!, pos: at } } };
    const seen = hoverIntelFor({ state: s, hoveredId: "npc", viewer: { role: "gm", viewerSlot: null }, at })!;
    expect(seen.move).toBeNull();
    expect(seen.rings.map((r) => r.reach)).toEqual([10, 8, 3, 2, 1]);
    for (const r of seen.rings) expect(r.keys).toEqual(reachOf(moved, "npc", [{ kind: "range", val: r.reach }])!);
    // The disclosure gate still holds at the drop cell.
    expect(hoverIntelFor({ state: s, hoveredId: "npc", viewer: { role: "player", viewerSlot: ALICE }, at })!.rings).toEqual([]);
  });

  test("a destroyed weapon draws no ring for a viewer who sees the unit's state", () => {
    const resources = { [destroyedItemResourceKey("lance")]: 1 };
    const s = arena({ npc: { current: { hp: 12, resources } }, disclosure: "loadout" });
    expect(intel(s, "npc", "gm")!.rings.map((r) => r.reach)).toEqual([10, 3, 2, 1]);
    // A loadout-tier player sees the loadout, not its damage state.
    expect(intel(s, "npc")!.rings.map((r) => r.reach)).toEqual([10, 8, 3, 2, 1]);
  });

  test("a ranged-or-melee weapon latched to melee this turn keeps only its Threat ring", () => {
    const ram = weapon("ram", [{ kind: "range", val: 5 }, { kind: "threat", val: 2 }], { eitherMode: true });
    const unlatched = arena({ npc: { base: { allegiance: "npc", maxHp: 12, armor: 1, evasion: 8, edef: 8, speed: 5, size: 1, weapons: [ram] } } });
    expect(intel(unlatched, "npc", "gm")!.rings.map((r) => r.reach)).toEqual([5]);
    const ordinal = unlatched.activation.turnOrdinal;
    const latched = arena({
      npc: { base: unlatched.combatants.npc!.base, current: { hp: 12, resources: { [weaponModeLatchKey("ram")]: encodeWeaponModeLatch(ordinal, "melee") } } },
    });
    expect(intel(latched, "npc", "gm")!.rings.map((r) => r.reach)).toEqual([2]);
  });
});

describe("hoverIntelFor — move", () => {
  test("off-turn, a hostile's zone is a fresh turn's reach where it stands; the live state would paint nothing", () => {
    const s = unwrap(applyEncounter(arena({ disclosure: "full" }), { type: "activate_unit", actorId: GM, combatantId: "mine" })).state;
    expect(reachableCells(s, s.combatants.npc!)).toBeNull();
    const move = intel(s, "npc")!.move;
    expect(move?.size ?? 0).toBeGreaterThan(1);
    expect(s.activation.turn).toMatchObject({ phase: "acting", actor: "mine" }); // input untouched.
  });

  test("the acting unit shows its remaining move off the live state", () => {
    let s = unwrap(applyEncounter(arena(), { type: "activate_unit", actorId: GM, combatantId: "mine" })).state;
    const full = intel(s, "mine")!.move!;
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: ALICE, combatantId: "mine", to: squareCell(7, 5) })).state;
    const left = intel(s, "mine")!.move!;
    expect(left).toEqual(reachableCells(s, s.combatants.mine!)!);
    expect(left.size).toBeLessThan(full.size);
  });

  test("Immobilized empties the move zone but keeps the rings", () => {
    const s = arena({ npc: { statuses: [{ name: IMMOBILIZED_STATUS, expiry: { kind: "until_removed" } }] } });
    const seen = intel(s, "npc", "gm")!;
    expect(seen.move?.size ?? 0).toBe(0);
    expect(seen.rings.length).toBe(5);
  });
});

describe("useTargetingWashes — the intel mode", () => {
  /** The real hook, run once through `react-dom/server`, as `targetsInReach.test.ts` reads it. */
  function washes(state: EncounterState, args: { hoverUnitId: string | null; selectedId?: string; aim?: ActionDraft; isGm?: boolean; intelOff?: boolean }) {
    let out: ReturnType<typeof useTargetingWashes> | null = null;
    function Probe() {
      out = useTargetingWashes({
        state,
        aim: args.aim ?? null,
        selectedId: args.selectedId ?? "mine",
        viewMode: "play",
        directionPromptActive: false,
        prompt: null,
        actorId: args.isGm ? GM : ALICE,
        isGm: args.isGm ?? false,
        hoverUnitId: args.hoverUnitId,
        intelOff: args.intelOff ?? false,
      });
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    return out!;
  }

  test("hovering a unit paints its move zone in the move wash and its rings beside it, in place of the selection's", () => {
    const s = arena({ disclosure: "full" });
    const w = washes(s, { hoverUnitId: "npc" });
    expect(w.overlayMode).toBe("intel");
    expect(w.reachable).toEqual(intel(s, "npc")!.move);
    expect(w.threatRings?.map((r) => r.reach)).toEqual([10, 8, 3, 2, 1]);
    expect(w.boostRange).toBeNull();
  });

  test("a class-tier hostile paints nothing, even for the selection underneath", () => {
    const w = washes(arena(), { hoverUnitId: "npc" });
    expect(w.overlayMode).toBe("intel");
    expect(w.reachable).toBeNull();
    expect(w.threatRings).toEqual([]);
  });

  test("an armed aim wins: no intel zones stack on its wash", () => {
    const aim: ActionDraft = { attackerId: "mine", mode: "skirmish", weaponId: "sword", profileId: "", accuracy: 0 };
    const w = washes(arena({ disclosure: "full" }), { hoverUnitId: "npc", aim });
    expect(w.overlayMode).toBe("attack");
    expect(w.threatRings).toBeNull();
    expect(w.reachable).toBeNull();
  });

  test("a non-character keeps the selection's movement wash and rings", () => {
    const s = arena();
    const w = washes(s, { hoverUnitId: "crate" });
    expect(w.overlayMode).toBe("movement");
    expect(w.threatRings).toEqual(intel(s, "mine")!.rings);
  });
});

describe("useTargetingWashes — the zones follow the selection and the drag (intel-follows-selection)", () => {
  function washes(state: EncounterState, args: { hoverUnitId?: string | null; selectedId: string; aim?: ActionDraft; isGm?: boolean; intelOff?: boolean }) {
    let out: ReturnType<typeof useTargetingWashes> | null = null;
    function Probe() {
      out = useTargetingWashes({
        state,
        aim: args.aim ?? null,
        selectedId: args.selectedId,
        viewMode: "play",
        directionPromptActive: false,
        prompt: null,
        actorId: args.isGm ? GM : ALICE,
        isGm: args.isGm ?? false,
        hoverUnitId: args.hoverUnitId ?? null,
        intelOff: args.intelOff ?? false,
      });
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    return out!;
  }

  test("selected, nothing hovered: the selection keeps its rings beside its own movement wash", () => {
    const s = arena();
    const w = washes(s, { selectedId: "mine" });
    expect(w.overlayMode).toBe("movement");
    expect(w.threatRings).toEqual(intel(s, "mine")!.rings);
    expect(w.reachable?.size ?? 0).toBeGreaterThan(0);
  });

  test("hovering another unit previews its zones; the selection's come back when the hover leaves", () => {
    const s = arena({ disclosure: "full" });
    expect(washes(s, { selectedId: "mine", hoverUnitId: "npc" }).threatRings).toEqual(intel(s, "npc")!.rings);
    expect(washes(s, { selectedId: "mine", hoverUnitId: null }).threatRings).toEqual(intel(s, "mine")!.rings);
  });

  test("a selected hostile shows the player only what the hover would: nothing at class tier, everything at full", () => {
    const masked = washes(arena(), { selectedId: "npc" });
    expect(masked.threatRings).toEqual([]);
    expect(masked.reachable).toBeNull();
    const full = arena({ disclosure: "full" });
    const seen = washes(full, { selectedId: "npc" });
    expect(seen.threatRings).toEqual(intel(full, "npc")!.rings);
    expect(seen.reachable).toEqual(intel(full, "npc")!.move);
  });

  test("an armed aim or intel switched off (touch, a hovered menu row) drops the selection's rings", () => {
    const aim: ActionDraft = { attackerId: "mine", mode: "skirmish", weaponId: "sword", profileId: "", accuracy: 0 };
    expect(washes(arena(), { selectedId: "mine", aim }).threatRings).toBeNull();
    const off = washes(arena(), { selectedId: "mine", intelOff: true });
    expect(off.threatRings).toBeNull();
    expect(off.reachable?.size ?? 0).toBeGreaterThan(0);
  });

  test("a drag's rings measure from the drop cell, and are off wherever the selection's are", () => {
    const s = arena();
    const at = squareCell(9, 2);
    const moved = { ...s, combatants: { ...s.combatants, mine: { ...s.combatants.mine!, pos: at } } };
    expect(washes(s, { selectedId: "mine" }).threatRingsAt("mine", at)).toEqual({ rings: [reachOf(moved, "mine", [{ kind: "threat", val: 1 }])!], cover: new Map(), settled: true });
    // A player dragging nothing they can see still gets nothing past the gate.
    expect(washes(s, { selectedId: "mine" }).threatRingsAt("npc", at)).toEqual({ rings: [], cover: new Map(), settled: true });
    const aim: ActionDraft = { attackerId: "mine", mode: "skirmish", weaponId: "sword", profileId: "", accuracy: 0 };
    expect(washes(s, { selectedId: "mine", aim }).threatRingsAt("mine", at)).toBeNull();
    expect(washes(s, { selectedId: "mine", intelOff: true }).threatRingsAt("mine", at)).toBeNull();
  });
});

describe("hoverIntelFor — rings respect cover (range-preview-cover)", () => {
  const ARCING = weapon("mortar", [{ kind: "range", val: 6 }], { tags: [{ id: "tg_arcing" }] });
  const SEEKING = weapon("seeker", [{ kind: "range", val: 6 }], { tags: [{ id: "tg_seeking" }] });
  const RANGED = weapon("gun", [{ kind: "range", val: 6 }]);
  const MELEE = weapon("whip", [{ kind: "threat", val: 3 }]);
  const BLAST = weapon("launcher", [{ kind: "range", val: 6 }, { kind: "blast", val: 1 }]);

  /**
   * `mine` at (5,5) carrying `weapons`, a sight-blocking wall at (7,4)-(7,6) that shadows (9,5),
   * and soft scrub at (3,5), two cells the other way: a cell in the open beside it is hatched only
   * by the occupancy floor of the scrub itself.
   */
  function walled(weapons: WeaponProfile[]): EncounterState {
    let s = arena({ disclosure: "full" });
    s = { ...s, combatants: { ...s.combatants, mine: { ...s.combatants.mine!, base: { ...s.combatants.mine!.base, weapons } } } };
    for (const y of [4, 5, 6]) s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: squareCell(7, y), terrain: customTerrainCell({ blocksSight: true }) })).state;
    return unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: squareCell(3, 5), terrain: customTerrainCell({ cover: "soft" }) })).state;
  }
  const ringOf = (s: EncounterState) => intel(s, "mine", "gm")!;

  test("a ranged ring drops the wall's shadow and hatches the covered cell", () => {
    const seen = ringOf(walled([RANGED]));
    expect(seen.rings[0]!.keys.has("9,5")).toBe(false);
    expect(seen.rings[0]!.keys.has("5,9")).toBe(true);
    expect(seen.cover.get("3,5")).toBe("soft");
    expect(seen.passMs).toBeGreaterThan(0);
  });

  test("Arcing keeps the shadow and still hatches; Seeking keeps it and never hatches", () => {
    const arcing = ringOf(walled([ARCING]));
    expect(arcing.rings[0]!.keys.has("9,5")).toBe(true);
    expect(arcing.cover.get("3,5")).toBe("soft");
    const seeking = ringOf(walled([SEEKING]));
    expect(seeking.rings[0]!.keys.has("9,5")).toBe(true);
    expect(seeking.cover.size).toBe(0);
  });

  test("melee and Blast rings clip but never hatch", () => {
    for (const w of [MELEE, BLAST]) {
      const seen = ringOf(walled([w]));
      expect(seen.rings[0]!.keys.has("8,5")).toBe(false);
      expect(seen.rings[0]!.keys.has("5,8")).toBe(true);
      expect(seen.cover.size).toBe(0);
    }
  });

  test("a cell stays in a shared ring when any weapon at that reach can target it, and hatches by the ones that fold cover", () => {
    const seen = ringOf(walled([BLAST, ARCING]));
    expect(seen.rings).toHaveLength(1);
    expect(seen.rings[0]!.keys.has("9,5")).toBe(true);
    expect(seen.cover.get("3,5")).toBe("soft");
  });

  test("a class-tier hostile still gets no rings and no hatch", () => {
    const s = walled([RANGED]);
    const masked = { ...s, combatants: { ...s.combatants, npc: { ...s.combatants.npc!, disclosure: undefined } } };
    expect(intel(masked, "npc")).toEqual({ move: null, rings: [], cover: new Map(), passMs: 0 });
  });

  test("plain rings skip the pass: the geometric disks, no hatch", () => {
    const s = walled([RANGED]);
    const plain = hoverIntelFor({ state: s, hoveredId: "mine", viewer: { role: "gm", viewerSlot: null }, plain: true })!;
    expect(plain.rings[0]!.keys).toEqual(attackReachKeys(s, s.combatants.mine!, RANGED.range!)!);
    expect(plain.cover.size).toBe(0);
    expect(plain.passMs).toBe(0);
  });

  test("the pass is memoized per state, unit and origin", () => {
    const s = walled([RANGED]);
    const first = ringOf(s);
    expect(ringOf(s).passMs).toBe(first.passMs);
  });
});

describe("useTargetingWashes — a slow unit's drag falls back to plain rings until the pointer rests", () => {
  test("over the drag budget: plain and unsettled; asked again at rest: cover-aware", () => {
    // A Size-4 unit with a long gun is the shape that blows the budget on a real board; here a fake
    // clock makes every pass read 20 ms, so the selection's own pass marks the unit slow.
    let s = arena({ disclosure: "full" });
    const gun = weapon("gun", [{ kind: "range", val: 6 }]);
    s = { ...s, combatants: { ...s.combatants, mine: { ...s.combatants.mine!, base: { ...s.combatants.mine!.base, weapons: [gun] } } } };
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: squareCell(7, 2), terrain: customTerrainCell({ blocksSight: true }) })).state;
    const realNow = performance.now.bind(performance);
    let clock = 0;
    // Every pass reads 20 ms: each clock read is 20 ms after the last.
    performance.now = () => (clock += 20);
    try {
      let out: ReturnType<typeof useTargetingWashes> | null = null;
      function Probe() {
        out = useTargetingWashes({ state: s, aim: null, selectedId: "mine", viewMode: "play", directionPromptActive: false, prompt: null, actorId: ALICE, isGm: false, hoverUnitId: null, intelOff: false });
        return null;
      }
      renderToStaticMarkup(createElement(Probe));
      const w = out!;
      const at = squareCell(5, 2);
      const moving = w.threatRingsAt("mine", at)!;
      expect(moving.settled).toBe(false);
      const moved = { ...s, combatants: { ...s.combatants, mine: { ...s.combatants.mine!, pos: at } } };
      expect(moving.rings[0]).toEqual(attackReachKeys(moved, moved.combatants.mine!, gun.range!)!);
      const rested = w.threatRingsAt("mine", at, true)!;
      expect(rested.settled).toBe(true);
      expect(rested.rings[0]!.has("9,2")).toBe(false);
    } finally {
      performance.now = realNow;
    }
  });
});
