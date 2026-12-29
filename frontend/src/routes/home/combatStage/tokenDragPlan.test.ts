import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { forecastMove, type MoveForecast, type MoveForecastEntry } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { boostRidersHint, calloutContent, dragKindFor, dropOutcome, forecastRows, planningHeading, streamsMovePreview, trailRefused, trampledIds, type DragKind } from "./tokenDragPlan";

const OVERWATCH: MoveForecastEntry = { kind: "reaction", consumerId: "overwatch", unitId: "w", unitName: "Watcher", reactionName: "Overwatch" };
const COVERING: MoveForecastEntry = { kind: "reaction", consumerId: "authored_move_reaction", unitId: "c", unitName: "Caster", reactionName: "covering_fire" };
const ENGAGED: MoveForecastEntry = { kind: "engaged", unitId: "g", unitName: "Grunt" };
const STOPS: MoveForecastEntry = { kind: "stops", unitId: "r", unitName: "Ronin" };
const BOOST: MoveForecastEntry = { kind: "boost", free: false };
const REACH: MoveForecastEntry = { kind: "reachable_by", unitIds: ["r", "a"], unitNames: ["Ronin", "Assault"] };
const forecast = (moveLeftAfter: number, ...entries: MoveForecastEntry[]): MoveForecast => ({ entries, moveLeftAfter });

describe("dragKindFor (off-turn-planning 2.3)", () => {
  test("a unit the viewer may commit a move for opens a commit drag, planning or not", () => {
    expect(dragKindFor({ controls: true, placing: false, canPlayMove: true, planning: false })).toBe("commit");
    expect(dragKindFor({ controls: true, placing: false, canPlayMove: true, planning: true })).toBe("commit");
  });
  test("EDIT placement is a commit drag regardless of turn", () => {
    expect(dragKindFor({ controls: true, placing: true, canPlayMove: false, planning: false })).toBe("commit");
  });
  test("off-turn, a plannable unit opens a planning drag", () => {
    expect(dragKindFor({ controls: true, placing: false, canPlayMove: false, planning: true })).toBe("planning");
  });
  test("no control, or neither committable nor plannable, opens no drag", () => {
    expect(dragKindFor({ controls: false, placing: false, canPlayMove: true, planning: true })).toBeNull();
    expect(dragKindFor({ controls: true, placing: false, canPlayMove: false, planning: false })).toBeNull();
  });
});

describe("dropOutcome: a planning drop never reaches the commit path", () => {
  const cases: { moved: boolean; sameCell: boolean }[] = [
    { moved: true, sameCell: false },
    { moved: true, sameCell: true },
  ];
  test.each(cases)("planning, moved, sameCell=$sameCell → planning", ({ moved, sameCell }) => {
    expect(dropOutcome({ kind: "planning", moved, sameCell })).toBe("planning");
  });
  test("no dropOutcome for a planning drag is ever `commit`", () => {
    for (const moved of [true, false]) for (const sameCell of [true, false]) expect(dropOutcome({ kind: "planning", moved, sameCell })).not.toBe("commit");
  });
  test("a stationary press is a click for either kind", () => {
    for (const kind of ["planning", "commit"] as DragKind[]) expect(dropOutcome({ kind, moved: false, sameCell: true })).toBe("click");
  });
  test("a commit drag commits to a new cell and snaps back on its own cell", () => {
    expect(dropOutcome({ kind: "commit", moved: true, sameCell: false })).toBe("commit");
    expect(dropOutcome({ kind: "commit", moved: true, sameCell: true })).toBe("snap-back");
  });
});

test("only a commit drag streams its move preview", () => {
  expect(streamsMovePreview("commit")).toBe(true);
  expect(streamsMovePreview("planning")).toBe(false);
});

test("planningHeading names the active unit, or says between turns", () => {
  expect(planningHeading("Grunt")).toBe("Grunt's turn — planning only");
  expect(planningHeading(null)).toBe("Between turns — planning only");
});

test("forecastRows: the moves left first, then each entry; reactions flagged; names only, no numbers", () => {
  expect(forecastRows(forecast(2, BOOST, OVERWATCH, COVERING, STOPS, ENGAGED, REACH)).map((r) => r.text)).toEqual([
    "2 moves left",
    "Boost: costs 1 action",
    "⚠ Overwatch — Watcher",
    "⚠ covering_fire — Caster",
    "Stops here: Engaged by Ronin",
    "Engaged — Grunt",
    "Ronin, Assault could reach you here next turn",
  ]);
  expect(forecastRows(forecast(1)).map((r) => r.text)).toEqual(["1 move left"]);
  expect(forecastRows(null)).toEqual([]);
});

test("forecastRows: a refused drop shows only why, with no moves-left line", () => {
  expect(forecastRows(forecast(0, { kind: "boost_refused", blocker: "no_action" }))).toEqual([{ key: "boost_refused", kind: "boost_refused", text: "Can't Boost: no action left" }]);
  expect(calloutContent({ kind: "commit", activeUnitName: null, forecast: forecast(0, { kind: "boost_refused", blocker: "used" }) })?.rows.map((r) => r.text)).toEqual(["Can't Boost: already Boosted this turn"]);
});

/**
 * `decisions/0186` item 3, the rule this advisory exists for: no row states a fact true of every
 * move. Driven through the real `forecastMove` for a fresh-turn mech carrying an Ordnance weapon (so
 * both the Protocol and the Ordnance windows are open, and moving would close both) on a plain move
 * in open ground: the callout holds the moves-left line and nothing else.
 */
test("no row for a fact true of every move: a plain move shows only the moves left", () => {
  const ordnance: WeaponProfile = { id: "w_ord", name: "Siege Cannon", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 5 }], ap: false, overkill: false, reliable: 0, ordnance: true };
  const mover: Combatant = {
    id: "mover",
    kind: "mech",
    name: "Mover",
    pos: squareCell(2, 2),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [ordnance] },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
  let state: EncounterState = emptyEncounter("enc", "Arena", "2d-square");
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: mover })).state;
  state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "mover" })).state;
  const rows = forecastRows(forecastMove(state, { moverId: "mover", to: squareCell(4, 2) }));
  expect(rows.map((r) => r.text)).toEqual(["2 moves left"]);
  for (const r of rows) expect(r.text).not.toMatch(/protocol|ordnance|costs? movement/i);
});

describe("calloutContent (2.4/3.2, move-advisory 2.1)", () => {
  test("a planning drag always shows its heading, with the forecast beneath", () => {
    expect(calloutContent({ kind: "planning", activeUnitName: "Grunt", forecast: forecast(4) })).toEqual({
      heading: "Grunt's turn — planning only",
      rows: [{ key: "moves-left", kind: "moves_left", text: "4 moves left" }],
    });
    expect(calloutContent({ kind: "planning", activeUnitName: null, forecast: null })).toEqual({ heading: "Between turns — planning only", rows: [] });
    expect(calloutContent({ kind: "planning", activeUnitName: "Grunt", forecast: forecast(1, OVERWATCH) })?.rows.map((r) => r.text)).toEqual(["1 move left", "⚠ Overwatch — Watcher"]);
  });
  test("a real drag shows whenever the drop is legal, never a heading; an illegal drop hides it", () => {
    expect(calloutContent({ kind: "commit", activeUnitName: "Mover", forecast: null })).toBeNull();
    expect(calloutContent({ kind: "commit", activeUnitName: "Mover", forecast: forecast(0, STOPS) })).toEqual({
      heading: null,
      rows: [
        { key: "moves-left", kind: "moves_left", text: "0 moves left" },
        { key: "stops:r", kind: "stops", text: "Stops here: Engaged by Ronin" },
      ],
    });
  });
});

describe("a Trampler's drag (landing-zone-full-automation Q3)", () => {
  const TRAMPLE: MoveForecastEntry = { kind: "trample", unitIds: ["armiger"], unitNames: ["Armiger"] };
  test("the trail's trample entry is a chip row and the outlined ids", () => {
    expect(forecastRows(forecast(1, TRAMPLE))).toContainEqual({ key: "trample", kind: "trample", text: "TRAMPLE: Armiger" });
    expect(trampledIds(forecast(1, TRAMPLE))).toEqual(["armiger"]);
    expect(trampledIds(forecast(1))).toEqual([]);
  });
  test("a trail with no forecast (over the move left) or a refused one drops nothing", () => {
    expect(trailRefused(null)).toBe(true);
    expect(trailRefused(forecast(0, { kind: "boost_refused", blocker: "used" }))).toBe(true);
    expect(trailRefused(forecast(1, TRAMPLE))).toBe(false);
  });
});

describe("the dragged Boost's opt-in hint (move-family-opt-in-surface 1.3)", () => {
  test("a drop whose folded Boost carries riders adds the hint row after the forecast's", () => {
    const rows = calloutContent({ kind: "commit", activeUnitName: "Mover", forecast: forecast(2), boostRiders: [{ label: "Afterburners" }] })?.rows;
    expect(rows?.map((r) => r.text)).toEqual(["2 moves left", "BOOST · AFTERBURNERS available"]);
    expect(rows?.at(-1)?.kind).toBe("boost_riders");
  });

  test("no riders, no hint", () => {
    expect(calloutContent({ kind: "commit", activeUnitName: "Mover", forecast: forecast(2), boostRiders: null })?.rows.map((r) => r.text)).toEqual(["2 moves left"]);
    expect(calloutContent({ kind: "commit", activeUnitName: "Mover", forecast: forecast(2), boostRiders: [] })?.rows.map((r) => r.text)).toEqual(["2 moves left"]);
  });

  test("several riders share one line", () => {
    expect(boostRidersHint([{ label: "Afterburners" }, { label: "Rapid Burst Jump Jet Fly" }])).toBe("BOOST · AFTERBURNERS, RAPID BURST JUMP JET FLY available");
  });
});
