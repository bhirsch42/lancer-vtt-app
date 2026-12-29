/**
 * Unit coverage for the hovered-tile pane's fold — `describeCell`, with no DOM anywhere.
 *
 * **Three things are the subject here, and only the third is about strings.**
 *
 * 1. **The authored register reads FLAGS, not the render class.** The defect underneath this whole
 *    project was that `cellTreatment` was mutually exclusive, so 65.6% of difficult terrain was
 *    painted as cover and its move cost was not drawn at all — and the pane answered correctly
 *    anyway, before the renderer was fixed. Those tests were written as a divergence from the real
 *    fold rather than as asserted strings so they would stay honest through Phase 3a; **Phase 3a has
 *    landed and they now assert agreement**, against `cellChannels`. The pane still says strictly
 *    more than the board (which move cost, which hazard type — D10 non-goals for the render), which
 *    is why reading flags is still the right shape here.
 *
 * 2. **The resolved register is `armedCellSightlines`' own numbers, not a second LoS query.** Pinned
 *    by computing the advisory independently and comparing — the pane must not be able to disagree
 *    with the hatch the board is painting under the same cursor.
 *
 * 3. **The wording is RAW.** Cover is DIFFICULTY (Core p.66: soft +1◆, hard +2◆; p.13: each point
 *    subtracts 1d6, keep the highest), never a flat modifier — the copy said "−2 to attacks" through
 *    Phase 1 and is pinned here in both directions so it cannot regress. Dangerous terrain is a DC 10
 *    ENGINEERING check for 5 damage, once per round (Core p.62). A legend or pane that mislabels
 *    these teaches the table wrong rules, which is worse than the illegibility it was built to fix.
 *
 * The SEEKING/ARCING phrasing is pinned here rather than in the panel for the reason the tracker's
 * D4 gives: `41f0c9cc` made an unhatched cell ambiguous between "no cover here" and "cover suppressed
 * by the tag", and the sentence that disambiguates it is behaviour, not decoration.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  customTerrainCell,
  emptyEncounter,
  squareCell,
  type AreaEffect,
  type Cell,
  type TerrainProperties,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { armedCellSightlines } from "../../lib/encounter/combatInspector";
import { cellChannels } from "./combatCells";
import { LEGEND_COPY } from "./terrainLegend";
import { COVER_DETAIL, TERRAIN_CHANNELS, describeCell, type CellDescription, type TerrainChannel } from "./terrainCellDescription";

const GM = "gm";

/** A plain Range-10 rifle — no tags, so line of sight gates it normally and cover bites in full. */
const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** ARCING — lobs over what stands between, and is "still affected by cover" (Core p.104). */
const MORTAR: WeaponProfile = { ...RIFLE, id: "w_mortar", name: "Mortar", tags: [{ id: "tg_arcing" }] };

/** SEEKING — "completely ignore[s] cover and line of sight". */
const SEEKER: WeaponProfile = { ...RIFLE, id: "w_seeker", name: "Seeker", tags: [{ id: "tg_seeking" }] };

function mech(id: string, pos: Cell | null, weapons: WeaponProfile[] = []): Combatant {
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

/** A placed object — the third obstacle carrier. `profile` is its whole spatial contribution. */
function object(id: string, pos: Cell | null, profile: Combatant["base"]["objectProfile"]): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    pos,
    base: { maxHp: 20, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, objectProfile: profile, allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A board with whatever layers the case needs; everything omitted stays genuinely empty. */
function board(layers: {
  terrain?: Record<string, TerrainProperties>;
  combatants?: Combatant[];
  areaEffects?: Record<string, AreaEffect>;
}): EncounterState {
  const s = emptyEncounter("enc", "Tile", "2d-square");
  return {
    ...s,
    // Each fixture cell is a custom cell carrying the flags under test (`decisions/0185`).
    terrain: Object.fromEntries(Object.entries(layers.terrain ?? {}).map(([k, f]) => [k, customTerrainCell(f)])),
    combatants: Object.fromEntries((layers.combatants ?? []).map((c) => [c.id, c])),
    order: (layers.combatants ?? []).map((c) => c.id),
    areaEffects: layers.areaEffects ?? {},
  };
}

/** One cell's terrain, on an otherwise empty board. */
function cellWith(flags: TerrainProperties): CellDescription {
  return describeCell({ state: board({ terrain: { "0,0": flags } }), cell: squareCell(0, 0) });
}

/** The named channel's line — every description carries all four, so this never misses. */
function channel(d: CellDescription, name: TerrainChannel) {
  const line = d.channels.find((c) => c.channel === name);
  if (!line) throw new Error(`no ${name} channel — the fixed-shape claim is broken`);
  return line;
}

describe("the authored register — a fixed shape, always four channels", () => {
  test("an untouched cell on an empty board still answers all four questions, in pane order", () => {
    const d = describeCell({ state: board({}), cell: squareCell(5, 5) });
    expect(d.channels.map((c) => c.channel)).toEqual([...TERRAIN_CHANNELS]);
    // Every one at its default — "Cover: None" is a real answer, not a missing row. That is the whole
    // point of a fixed shape: the reader learns the four positions once and never hunts for a row.
    expect(d.channels.every((c) => c.plain)).toBe(true);
    expect(d.carriers).toEqual([]);
    expect(d.resolved).toBeNull();
  });

  test("the shape does not depend on what is authored — a maximally-loaded cell has the same four", () => {
    const d = cellWith({ cover: "hard", moveCost: 2, blocksSight: true, dangerous: true, hazard: "burn" });
    expect(d.channels.map((c) => c.channel)).toEqual([...TERRAIN_CHANNELS]);
    expect(d.channels.some((c) => c.plain)).toBe(false);
  });

  test("the key is the encounter's own cell key, so the pane keys the same way every other cell read does", () => {
    expect(describeCell({ state: board({}), cell: squareCell(3, 7) }).key).toBe("3,7");
  });
});

describe("the floor channel — can I stand there, and what does it cost", () => {
  test("open ground costs 1", () => {
    const floor = channel(cellWith({}), "floor");
    expect(floor.value).toBe("Open");
    expect(floor.plain).toBe(true);
  });

  test("difficult terrain names the magnitude the board deliberately does not draw (D10)", () => {
    // Every moveCost renders pixel-identically, and D10 settles that the board keeps it that way.
    // The pane is exactly where a distinction the tiles don't carry belongs, so the number is spelled out.
    expect(channel(cellWith({ moveCost: 2 }), "floor").value).toBe("Difficult (costs 2)");
    expect(channel(cellWith({ moveCost: 3 }), "floor").value).toBe("Difficult (costs 3)");
  });

  test("a pit is impassable on the ground but crossable by a flyer; a solid block stops the flyer too", () => {
    // The pit-vs-block split is `flight-relevant-terrain` Phase 2.2's, and RAW p.63 is why full height
    // is its own answer: flight ignores obstructions, and full-height terrain is the printed exception.
    expect(channel(cellWith({ blocksMovement: true }), "floor").value).toBe("Impassable");
    expect(channel(cellWith({ blocksMovement: true, blocksFlight: true }), "floor").value).toBe("Solid, full height");
  });
});

describe("the authored register and the BOARD now agree — the pane was right first, and Phase 3a caught it up", () => {
  test("a soft-cover difficult cell: the pane reports both facts, and the board now draws both", () => {
    const flags: TerrainProperties = { cover: "soft", moveCost: 2 };

    // **This test's intended lifecycle, completed.** It was written as a DIVERGENCE test: the board's
    // side was `expect(cellTreatment(flags)).toBe("soft")` — mutually exclusive, so the move cost was
    // not drawn at all — and the comment said Phase 3a would turn it into a statement of agreement.
    // It is read from the real fold rather than asserted as a string for exactly that reason.
    expect(cellChannels(flags)).toMatchObject({ floor: "difficult", cover: "soft" });

    // The pane's side, unchanged: it reads flags, so both facts always survived here.
    const d = cellWith(flags);
    expect(channel(d, "cover").value).toBe("Soft");
    expect(channel(d, "floor").value).toBe("Difficult (costs 2)");
  });

  test("the same holds for hard cover — the 58.8% of cover cells that silently cost 2 to enter", () => {
    const flags: TerrainProperties = { cover: "hard", moveCost: 2 };
    const d = cellWith(flags);
    expect(channel(d, "cover").value).toBe("Hard");
    expect(channel(d, "floor").value).toBe("Difficult (costs 2)");
    expect(cellChannels(flags)).toMatchObject({ floor: "difficult", cover: "hard" });
  });

  test("the pane still says MORE than the board, and that is by design — magnitude and hazard type are D10 non-goals for the render", () => {
    // The channels are the same four questions; what differs is resolution. The board draws one
    // stipple for every move cost and one amber rim for every damage type, so the pane is where a GM
    // learns which. A future agent reading the agreement above should not "simplify" the pane into
    // the fold — these two lines are why it cannot.
    expect(channel(cellWith({ moveCost: 3 }), "floor").value).toBe("Difficult (costs 3)");
    expect(cellChannels({ moveCost: 3 }).floor).toBe(cellChannels({ moveCost: 2 }).floor);
  });

  test("sight and cover are separate questions — a sight blocker that grants no cover says exactly that", () => {
    const d = cellWith({ blocksSight: true });
    expect(channel(d, "sight").value).toBe("Blocked");
    expect(channel(d, "cover").value).toBe("None");
    expect(channel(d, "cover").plain).toBe(true);
  });
});

describe("the hazard channel — the pane names the stored type, whatever it is", () => {
  test("all five hazard types produce distinct answers, including the one the board has no glyph for", () => {
    // The board marks the book's four (Core p.62) and draws a bare rim for anything else. The pane
    // reports the STORED type either way — that is what makes an unmarked rim readable rather than a
    // mystery, and it is the reason removing `heat` from the authoring palette was safe.
    const values = (["kinetic", "energy", "explosive", "burn", "heat"] as const).map(
      (hazard) => channel(cellWith({ dangerous: true, hazard }), "hazard").value,
    );
    expect(new Set(values).size).toBe(5);
    expect(values[0]).toBe("Dangerous (kinetic)");
  });

  test("a dangerous cell with no type named still answers, rather than rendering a blank", () => {
    expect(channel(cellWith({ dangerous: true }), "hazard").value).toMatch(/^Dangerous \(/);
  });

  test("RAW: target number 10, 5 damage, once per round — and a 10 PASSES, so never 'beats 10'", () => {
    // Core p.62, and our own resolver agrees exactly (`DANGEROUS_TERRAIN_DC = 10` with `total >= DC`,
    // `DANGEROUS_TERRAIN_DAMAGE = 5`, a once-per-round resource key). "Beats 10" would teach 11+.
    // "Target number" is Core p.13's own term for what the engine calls `DC` internally.
    const detail = channel(cellWith({ dangerous: true, hazard: "kinetic" }), "hazard").detail ?? "";
    expect(detail).toContain("target number 10");
    expect(detail).toContain("5 kinetic damage");
    expect(detail).toContain("first time in a round");
    expect(detail).not.toContain("beats 10");
    expect(detail).not.toContain("DC 10");
  });

  // Core p.67: AP weapons and burn damage ignore ARMOR outright, and heat "ignores ARMOR" too — so
  // "mitigated by armor as usual" is false for 2 of the 5 interpolated types. `resolveDangerousTerrain
  // .test.ts`'s "hazard type is read from the cell — burn ignores armor, kinetic doesn't" pins the
  // same split on the resolver side; this asserts the copy agrees with it, per type, in both directions.
  test.each([
    ["kinetic", "mitigated by armor"],
    ["energy", "mitigated by armor"],
    ["explosive", "mitigated by armor"],
  ] as const)("%s damage: copy says armor applies", (hazard, phrase) => {
    const detail = channel(cellWith({ dangerous: true, hazard }), "hazard").detail ?? "";
    expect(detail).toContain(phrase);
    expect(detail).not.toContain("ignoring armor");
  });

  test.each([
    ["burn", "ignoring armor"],
    ["heat", "ignoring armor"],
  ] as const)("%s damage: copy says armor is ignored, not 'mitigated ... as usual'", (hazard, phrase) => {
    const detail = channel(cellWith({ dangerous: true, hazard }), "hazard").detail ?? "";
    expect(detail).toContain(phrase);
    expect(detail).not.toContain("mitigated by armor");
  });
});

describe("cover is DIFFICULTY — the RAW pin, in both directions", () => {
  // Core p.66: soft cover adds +1◆ to ranged attacks, hard cover +2◆. Core p.13: each point of
  // Difficulty subtracts 1d6, keep the highest. So hard cover costs the highest of 2d6 — about −4.5
  // on average — and writing it "−2" is wrong on both the mechanic and the magnitude. Our own attack
  // result card already reads "+2 Diff (hard cover)", so a flat-modifier phrasing here would also put
  // the pane at odds with the card the same GM reads seconds later.
  test.each([
    ["hard", "+2 Difficulty"],
    ["soft", "+1 Difficulty"],
  ] as const)("%s cover is stated as %s", (grade, phrase) => {
    const detail = channel(cellWith({ cover: grade }), "cover").detail ?? "";
    expect(detail).toContain(phrase);
  });

  test("no cover copy anywhere states a flat modifier", () => {
    // The regression this pins is specific and it already happened once: Phase 1 shipped
    // "−2 to attacks against a target sheltering here". Sweep the copy the pane can emit for a cover
    // grade, including the two other carriers that repeat the fragment.
    const wall = { blocksMovement: true, cover: "hard" } as const;
    const surfaces = [
      channel(cellWith({ cover: "hard" }), "cover").detail ?? "",
      channel(cellWith({ cover: "soft" }), "cover").detail ?? "",
      COVER_DETAIL.hard,
      COVER_DETAIL.soft,
      describeCell({
        state: {
          ...board({}),
          edges: { "0,0|1,0": wall },
        },
        cell: squareCell(0, 0),
      }).carriers.map((c) => c.detail).join(" "),
      describeCell({
        state: board({ combatants: [object("crate", squareCell(0, 0), { cover: "soft" })] }),
        cell: squareCell(0, 0),
      }).carriers.map((c) => c.detail).join(" "),
    ];
    for (const text of surfaces) {
      expect(text).not.toMatch(/[−-][12] to /);
    }
    // …and the sweep is only meaningful if those surfaces actually said something about cover.
    expect(surfaces.every((t) => t.includes("Difficulty"))).toBe(true);
  });

  test("the pane's cover line is the one cover copy, not a second wording", () => {
    expect(channel(cellWith({ cover: "hard" }), "cover").detail).toBe(COVER_DETAIL.hard);
    expect(channel(cellWith({ cover: "soft" }), "cover").detail).toBe(COVER_DETAIL.soft);
  });
});

describe("the other three carriers — presence-driven, and absence is the answer", () => {
  test("an edge wall is reported on the boundary it stands on, and the other three earn nothing", () => {
    const state: EncounterState = { ...board({}), edges: { "0,0|1,0": { blocksSight: true, blocksMovement: true } } };
    const notes = describeCell({ state, cell: squareCell(0, 0) }).carriers;
    expect(notes.map((n) => n.id)).toEqual(["edge:East"]);
    expect(notes[0]?.detail).toContain("blocks sight");
  });

  test("the wall is reported from BOTH cells it separates — an edge belongs to two tiles", () => {
    const state: EncounterState = { ...board({}), edges: { "0,0|1,0": { blocksMovement: true } } };
    expect(describeCell({ state, cell: squareCell(0, 0) }).carriers.map((n) => n.id)).toEqual(["edge:East"]);
    expect(describeCell({ state, cell: squareCell(1, 0) }).carriers.map((n) => n.id)).toEqual(["edge:West"]);
  });

  test("a low wall's cover grade is stated in words, closing a gap the board draws pixel-identically", () => {
    // `CAPABILITIES.md` names soft-vs-hard on a low wall as a shipped visual gap. Phase 3b closes it in
    // pixels; the pane closes it in words now, which is D11's whole argument for this ordering.
    const soft: EncounterState = { ...board({}), edges: { "0,0|1,0": { blocksMovement: true, cover: "soft" } } };
    const hard: EncounterState = { ...board({}), edges: { "0,0|1,0": { blocksMovement: true, cover: "hard" } } };
    const detailOf = (s: EncounterState) => describeCell({ state: s, cell: squareCell(0, 0) }).carriers[0]?.detail ?? "";
    expect(detailOf(soft)).not.toBe(detailOf(hard));
    expect(detailOf(soft)).toContain("+1 Difficulty");
    expect(detailOf(hard)).toContain("+2 Difficulty");
  });

  test("an object standing on the cell is reported; a mech standing there is not (it is a token, not terrain)", () => {
    const state = board({
      combatants: [object("crate", squareCell(0, 0), { cover: "hard", blocksMovement: true }), mech("kodiak", squareCell(0, 0))],
    });
    const notes = describeCell({ state, cell: squareCell(0, 0) }).carriers;
    expect(notes.map((n) => n.id)).toEqual(["object:crate"]);
  });

  test("a full-height object says a flyer is stopped too; an ordinary blocking object says it is flyable (flight-relevant-terrain Phase 4)", () => {
    const detailOf = (profile: Combatant["base"]["objectProfile"]) =>
      describeCell({ state: board({ combatants: [object("wall", squareCell(0, 0), profile)] }), cell: squareCell(0, 0) }).carriers[0]?.detail ?? "";
    expect(detailOf({ blocksMovement: true, blocksSight: true, blocksFlight: true })).toContain("Blocks movement, a flyer included");
    expect(detailOf({ blocksMovement: true, cover: "soft" })).toContain("Blocks ground movement (flyable)");
  });

  test("an unplaced object reaches no cell at all", () => {
    const state = board({ combatants: [object("crate", null, { cover: "hard" })] });
    expect(describeCell({ state, cell: squareCell(0, 0) }).carriers).toEqual([]);
  });

  test("a destroyed object is still reported, and says why it stopped mattering", () => {
    // "Why doesn't this block any more?" is exactly the question a GM has about a wreck, so the note
    // earns its row by answering it rather than by vanishing and leaving the tile looking empty.
    const wreck = object("crate", squareCell(0, 0), { cover: "hard", blocksMovement: true });
    const state = board({ combatants: [{ ...wreck, statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] }] });
    const notes = describeCell({ state, cell: squareCell(0, 0) }).carriers;
    expect(notes).toHaveLength(1);
    expect(notes[0]?.detail).toContain("no longer blocks");
  });

  test("a standing cloud is reported on every cell of its disk, and on none outside it", () => {
    const cloud: AreaEffect = {
      id: "a1",
      origin: squareCell(0, 0),
      shape: "disk",
      size: 1,
      grants: "soft_cover",
      source: "kodiak",
      expiry: { kind: "turn", edge: "end", who: "source" },
      appliedTurn: 1,
    };
    const state = board({ areaEffects: { a1: cloud } });
    expect(describeCell({ state, cell: squareCell(0, 0) }).carriers.map((n) => n.carrier)).toEqual(["area"]);
    // The key and the pane describe a cloud in one vocabulary (D7).
    expect(describeCell({ state, cell: squareCell(0, 0) }).carriers[0]?.detail).toBe(LEGEND_COPY.area.detail);
    expect(describeCell({ state, cell: squareCell(9, 9) }).carriers).toEqual([]);
  });

  test("a shield dome is described by what it does, not as a smoke cloud", () => {
    const dome: AreaEffect = { id: "d1", origin: squareCell(0, 0), shape: "disk", size: 3, grants: "outside_attack_difficulty", source: "soil", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 1 };
    const detail = describeCell({ state: board({ areaEffects: { d1: dome } }), cell: squareCell(1, 0) }).carriers[0]?.detail;
    expect(detail).toContain("+1 Difficulty");
    expect(detail).not.toContain("soft cover");
  });

  test("a no-reactions zone and a marked space are described by what they do, not as smoke clouds", () => {
    const area = (grants: AreaEffect["grants"]): AreaEffect => ({ id: "z1", origin: squareCell(0, 0), shape: "disk", size: 0, grants, source: "soil", expiry: { kind: "scene" }, appliedTurn: 1 });
    const detailOf = (grants: AreaEffect["grants"]) => describeCell({ state: board({ areaEffects: { z1: area(grants) } }), cell: squareCell(0, 0) }).carriers[0]?.detail;
    expect(detailOf("no_reactions")).toContain("can't take reactions");
    expect(detailOf("none")).toContain("A marked space");
    expect(detailOf("none")).not.toContain("soft cover");
  });
});

/**
 * The attacker `a` at (0,0) behind a hard-cover sight-blocking wall filling the column x=2, so every
 * cell past it is fully sight-blocked — the shape that makes the tag cases more than a tautology.
 */
function walledArena(): EncounterState {
  let s = emptyEncounter("e", "E", "2d-square");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: mech("a", squareCell(0, 0), [RIFLE, MORTAR, SEEKER]) })).state;
  for (let y = 0; y < 6; y++) {
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: squareCell(2, y), terrain: customTerrainCell({ blocksSight: true, cover: "hard" }) })).state;
  }
  return s;
}

/** The resolved register for the cell behind the wall, for one of `a`'s weapons. */
function behindTheWall(weapon: WeaponProfile | null) {
  const state = walledArena();
  const attacker = state.combatants["a"]!;
  const cell = squareCell(4, 0);
  const d = describeCell({ state, cell, armed: { attacker, weapon } });
  if (!d.resolved) throw new Error("no resolved register");
  return { state, attacker, cell, resolved: d.resolved };
}

describe("the resolved register — present only when armed, and always relative to something named", () => {
  test("with no attack armed there is no resolved register at all (D6)", () => {
    // There is no attacker to be relative to, and picking one would be a lie.
    expect(cellWith({ cover: "hard" }).resolved).toBeNull();
  });

  test("an unplaced attacker resolves to nothing — no footprint to shoot from, nothing honest to report", () => {
    const state = board({ combatants: [mech("ghost", null, [RIFLE])] });
    const attacker = state.combatants["ghost"]!;
    expect(describeCell({ state, cell: squareCell(0, 0), armed: { attacker, weapon: RIFLE } }).resolved).toBeNull();
  });

  test("it names the attacker AND the armed weapon (D5) — a bare degree with no referent is the failure mode", () => {
    expect(behindTheWall(RIFLE).resolved.against).toBe("Against a, firing Rifle");
  });

  test("an aim that resolves to no weapon profile still names the attacker", () => {
    expect(behindTheWall(null).resolved.against).toBe("Against a");
  });

  test("the numbers ARE the advisory's own — the pane cannot disagree with the hatch under the cursor", () => {
    // Not a second LoS query written here: `describeCell` calls `armedCellSightlines` with this one
    // cell as its reach list. Recompute the advisory independently and require agreement, so a future
    // refactor that "simplifies" the pane into its own fold fails here.
    for (const weapon of [RIFLE, MORTAR, SEEKER]) {
      const { state, attacker, cell, resolved } = behindTheWall(weapon);
      const [advisory] = armedCellSightlines({ state, attacker, reachCells: [{ key: "4,0", cell }], weapon });
      expect(resolved.visible).toBe(advisory?.visible ?? false);
      expect(resolved.cover).toBe(advisory?.cover ?? "none");
    }
  });
});

describe("the tag wording — the sentences that disambiguate a suppressed hatch", () => {
  test("a plain weapon behind the wall reports no line of sight, and says the shot cannot be taken", () => {
    const { resolved } = behindTheWall(RIFLE);
    expect(resolved.exemption).toBeNull();
    expect(resolved.visible).toBe(false);
    expect(resolved.lines[0]).toContain("No line of sight");
  });

  test("SEEKING says cover is SUPPRESSED, never a bare 'none'", () => {
    // This is the sentence the register exists for. `41f0c9cc` made the board suppress the hatch for a
    // Seeking shot, so an unhatched cell means either "no cover here" or "cover suppressed by the tag"
    // and nothing on screen tells them apart. Reporting a bare "No cover" here would repeat that exact
    // ambiguity in words, which is why the negative half of this assertion is the load-bearing half.
    const { resolved } = behindTheWall(SEEKER);
    expect(resolved.exemption).toBe("seeking");
    const coverLine = resolved.lines.find((l) => l.includes("SEEKING") && l.toLowerCase().includes("cover"));
    expect(coverLine).toBeDefined();
    expect(coverLine).toContain("suppressed");
    expect(resolved.lines.some((l) => l.startsWith("No cover against"))).toBe(false);
  });

  test("SEEKING also explains the line of sight it stood down, rather than reporting a bare 'visible'", () => {
    const { resolved } = behindTheWall(SEEKER);
    expect(resolved.lines[0]).toContain("SEEKING");
    expect(resolved.lines[0]).toContain("line of sight");
  });

  test("ARCING sets aside line of sight and NOTHING else — the cover degree still applies", () => {
    // RAW p.104: ARCING "[rules text omitted]
    // ." The exemption applies to the advisory, not the geometry, so the degree the
    // pane reports here is the number the to-hit fold will actually use. Left unsaid, a GM reading
    // "ARCING ignores line of sight" would reasonably assume the tag covered both.
    const { resolved } = behindTheWall(MORTAR);
    expect(resolved.exemption).toBe("arcing");
    expect(resolved.visible).toBe(true);
    const coverLine = resolved.lines.find((l) => l.includes("ARCING") && l.includes("not cover"));
    expect(coverLine).toBeDefined();
    expect(resolved.lines.some((l) => l.includes("suppressed"))).toBe(false);
  });

  test("SEEKING outranks ARCING when a weapon somehow carries both — the strictly stronger exemption", () => {
    const both: WeaponProfile = { ...RIFLE, tags: [{ id: "tg_arcing" }, { id: "tg_seeking" }] };
    // Nothing is lost by reporting the stronger one: seeking's exemption is a superset of arcing's.
    expect(behindTheWall(both).resolved.exemption).toBe("seeking");
  });
});

describe("the tile reading leads the pane (terrain-tile-types Phase 5)", () => {
  /** A board whose (0,0) holds a stored cell exactly as given — a tile reference or a custom cell. */
  const tiled = (entry: EncounterState["terrain"][string], combatants: Combatant[] = []): EncounterState => ({
    ...board({ combatants }),
    terrain: { "0,0": entry },
  });

  test("a tiled cell leads with the tile's name, then one plain sentence per property", () => {
    const d = describeCell({ state: tiled({ tile: "thick-brush" }), cell: squareCell(0, 0) });
    expect(d.tile).toEqual({
      name: "Thick brush",
      custom: false,
      properties: [
        { id: "difficult", chip: "difficult", line: "Difficult terrain: costs 2 spaces of movement to enter." },
        { id: "soft-cover", chip: "soft cover", line: "Soft cover: +1 Difficulty on ranged attacks against a target in it or behind it." },
      ],
    });
    // The four channels still answer below it, and agree.
    expect(channel(d, "floor").value).toBe("Difficult (costs 2)");
    expect(channel(d, "cover").value).toBe("Soft");
  });

  test("a hazard tile names its damage type and the target number, never 'beats 10'", () => {
    const d = describeCell({ state: tiled({ tile: "lava-field" }), cell: squareCell(0, 0) });
    expect(d.tile?.name).toBe("Lava field");
    expect(d.tile?.properties.map((p) => p.line)).toEqual([
      "Difficult terrain: costs 2 spaces of movement to enter.",
      "Dangerous terrain (burn): entering it for the first time in a round, or ending a turn in it, forces an ENGINEERING check (target number 10) — 5 burn damage on a failure.",
    ]);
  });

  test("a custom cell reads 'Custom terrain' and lists its own properties", () => {
    const d = describeCell({ state: tiled(customTerrainCell({ cover: "hard" })), cell: squareCell(0, 0) });
    expect(d.tile?.name).toBe("Custom terrain");
    expect(d.tile?.custom).toBe(true);
    expect(d.tile?.properties.map((p) => p.id)).toEqual(["hard-cover"]);
  });

  test("open ground has no tile reading and keeps today's four plain channels", () => {
    const d = describeCell({ state: board({}), cell: squareCell(0, 0) });
    expect(d.tile).toBeNull();
    expect(d.channels.map((c) => [c.value, c.plain])).toEqual([
      ["Open", true],
      ["None", true],
      ["Passes", true],
      ["None", true],
    ]);
  });

  test("the sightline-aware cover lines stay on a tiled cell", () => {
    // A shooter two cells off a boulders cell: the tile reading names the authored hard cover, and the
    // resolved register still says what that cover is to THIS shot (the occupancy floor, Core p.66).
    const shooter = mech("shooter", squareCell(0, 3), [RIFLE]);
    const d = describeCell({ state: tiled({ tile: "boulders" }, [shooter]), cell: squareCell(0, 0), armed: { attacker: shooter, weapon: RIFLE } });
    expect(d.tile?.name).toBe("Boulders");
    expect(d.resolved?.lines).toContain("A target standing in hard cover gets soft cover from it, never hard — hard cover has to be between the shot and the target (Core p.66).");
  });
});
