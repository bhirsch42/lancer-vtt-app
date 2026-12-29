/**
 * **Parity: the reach wash's per-cell targetability agrees with the server's cell-LoS wall.**
 *
 * `armedCellSightlines` (the COMBAT.app reach-wash advisory) decides which cells get a red pip —
 * `pixiCombatBoard.ts`'s `setTargeting` skips any cell whose `visible` is false. The authority on
 * whether a cell may legally be *named* as an attack target is `checkAttackCellLoS`
 * (`@lancer-vtt/rules`). The two must agree cell-for-cell, or the overlay hides squares the server
 * would happily accept.
 *
 * The RAW cases that make this more than a tautology (Core p.65, "Valid targets" sidebar +
 * the ARCING/SEEKING tag text, p.104):
 *
 *  - **ARCING** — "[rules text omitted]
 * ." LoS does not gate legal targeting; cover still bites the attack ROLL.
 *  - **SEEKING** — "[rules text omitted]
 *  the target." Neither gates anything.
 *  - A plain weapon — LoS gates targeting normally, so a sight-blocked cell must stay pip-less.
 *
 * The assertions sweep EVERY cell of the reach wash and compare the advisory's `visible` against the
 * gate's verdict, so a fix that special-cases the one cell the test names can't pass. The cover half
 * is checked against the resolver's own fold rule (`attackModifiers.ts`): arcing keeps its cover
 * degree, seeking reports none.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  attackReachCellList,
  emptyEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
  customTerrainCell,
  worldFor,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { checkAttackCellLoS } from "@lancer-vtt/rules";
import { armedCellSightlines } from "./combatInspector";

const GM = "gm";

/** A plain Range-10 rifle — no tags, so line of sight gates its targeting normally. */
const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** A Range-10 ARCING mortar — lobs over obstacles, so LoS never gates it; cover still applies. */
const MORTAR: WeaponProfile = { ...RIFLE, id: "w_mortar", name: "Mortar", tags: [{ id: "tg_arcing" }] };

/** A Range-10 SEEKING launcher — ignores cover AND line of sight outright. */
const SEEKER: WeaponProfile = { ...RIFLE, id: "w_seeker", name: "Seeker", tags: [{ id: "tg_seeking" }] };

function mech(id: string, pos: Cell, weapons: WeaponProfile[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/**
 * The attacker `a` at (0,0) carrying all three weapons, behind a **hard-cover sight-blocking wall**
 * running the whole column x=2. Every cell at x > 2 is therefore fully sight-blocked from `a` and
 * legally targetable only by ARCING/SEEKING — the exact shape the developer hit at the table.
 */
function walledArena(): EncounterState {
  let s = emptyEncounter("e", "E", "2d-square");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: mech("a", squareCell(0, 0), [RIFLE, MORTAR, SEEKER]) })).state;
  for (let y = 0; y < 6; y++) {
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: squareCell(2, y), terrain: customTerrainCell({ blocksSight: true, cover: "hard" }) })).state;
  }
  return s;
}

/** The reach wash + advisory for one of `a`'s weapons — the exact pair the overlay paints from. */
function advisory(s: EncounterState, weapon: WeaponProfile) {
  const a = s.combatants["a"]!;
  const reach = attackReachCellList(s, a, weapon.range!);
  if (reach === null) throw new Error("no reach wash");
  return { reach, sightlines: armedCellSightlines({ state: s, attacker: a, reachCells: reach, weapon }) };
}

describe("armedCellSightlines vs checkAttackCellLoS — the pip and the wall agree, tag for tag", () => {
  for (const weapon of [RIFLE, MORTAR, SEEKER]) {
    test(`${weapon.name}: every reach cell's pip matches the server's cell-LoS verdict`, () => {
      const s = walledArena();
      const { reach, sightlines } = advisory(s, weapon);
      const byKey = new Map(sightlines.map((sl) => [sl.key, sl]));
      let blockedForRifle = 0;
      const world = worldFor(s);
      for (const { key, cell } of reach.filter((r) => world.inBounds(r.cell))) {
        const gate = checkAttackCellLoS({ state: s, attacker: "a", cell, weapon: weapon.id });
        expect(byKey.get(key)?.visible).toBe(gate.ok);
        if (!gate.ok) blockedForRifle++;
      }
      // The wall has to actually block something, or the sweep above proves nothing.
      if (weapon === RIFLE) expect(blockedForRifle).toBeGreaterThan(0);
      else expect(blockedForRifle).toBe(0);
    });
  }

  test("a plain weapon still loses its pips behind the wall — the LoS wall is not disarmed for everyone", () => {
    const { sightlines } = advisory(walledArena(), RIFLE);
    expect(sightlines.find((sl) => sl.key === "4,0")?.visible).toBe(false);
  });

  test("ARCING lights the cells behind the wall — RAW: no line of sight required", () => {
    const { sightlines } = advisory(walledArena(), MORTAR);
    expect(sightlines.find((sl) => sl.key === "4,0")?.visible).toBe(true);
  });

  test("SEEKING lights them too — RAW: ignores cover and line of sight", () => {
    const { sightlines } = advisory(walledArena(), SEEKER);
    expect(sightlines.find((sl) => sl.key === "4,0")?.visible).toBe(true);
  });
});

describe("cover is where ARCING and SEEKING part ways", () => {
  /** One soft-cover cell at (1,0), nothing sight-blocking — so the line to (2,0) survives and is covered. */
  function softArena(): EncounterState {
    let s = emptyEncounter("e", "E", "2d-square");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: mech("a", squareCell(0, 0), [RIFLE, MORTAR, SEEKER]) })).state;
    return unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: squareCell(1, 0), terrain: customTerrainCell({ cover: "soft" }) })).state;
  }

  test("ARCING still reports cover — RAW: 'they are still affected by cover'", () => {
    const { sightlines } = advisory(softArena(), MORTAR);
    expect(sightlines.find((sl) => sl.key === "2,0")?.cover).toBe("soft");
  });

  test("SEEKING reports none — RAW: 'completely ignore cover', matching the resolver's skipped cover fold", () => {
    const { sightlines } = advisory(softArena(), SEEKER);
    expect(sightlines.find((sl) => sl.key === "2,0")?.cover).toBe("none");
  });

  test("a plain weapon reports the cover, unchanged by any of this", () => {
    const { sightlines } = advisory(softArena(), RIFLE);
    expect(sightlines.find((sl) => sl.key === "2,0")?.cover).toBe("soft");
  });
});
