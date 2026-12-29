/**
 * Unit tests for {@link tokenChromeFor}, the board's per-token turn state + vitals. The
 * load-bearing cases: a non-actor never carries a turn state, and a hostile whose HP the viewer may
 * not see carries `hp: null` (no bar), never a number.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { OVERSHIELD_RESOURCE, applyEncounter, emptyEncounter, perUnitState, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { STATUS_GLYPH, tokenChromeFor, tokenChromeKey, type TokenChromeViewer } from "./tokenChrome";

const GM: TokenChromeViewer = { viewerSlot: "gm", role: "gm" };
const PLAYER: TokenChromeViewer = { viewerSlot: "p1", role: "player" };

function combatant(id: string, kind: Combatant["kind"]): Combatant {
  const pc = kind === "mech" || kind === "pilot";
  return {
    id,
    kind,
    name: id,
    base: {
      maxHp: 10,
      armor: 0,
      evasion: 5,
      edef: 8,
      speed: 4,
      size: 1,
      ...(kind === "mech" ? { maxHeat: 6, maxStructure: 4, maxStress: 4 } : {}),
      allegiance: pc ? "pc" : "npc",
    },
    current: { hp: 10, ...(kind === "mech" ? { heat: 0, structure: 4, stress: 4 } : {}) },
    statuses: [],
    pos: squareCell(0, 0),
    controllerSlotId: pc ? "p1" : null,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const chromeOf = (s: EncounterState, viewer: TokenChromeViewer = GM) => tokenChromeFor(s, perUnitState(s), viewer);

describe("tokenChromeFor — turn state", () => {
  test("actors carry their perUnitState value; non-actors carry null", () => {
    const s = arena(combatant("M", "mech"), combatant("N", "npc"), combatant("D", "drone"), combatant("W", "object"));
    const chrome = chromeOf(s);
    const states = perUnitState(s);
    expect(chrome.M!.state).toBe(states.M!);
    expect(chrome.N!.state).toBe(states.N!);
    expect(chrome.D!.state).toBeNull();
    expect(chrome.W!.state).toBeNull();
  });

  test("an actor with no perUnitState entry reads on_deck", () => {
    const s = arena(combatant("M", "mech"));
    expect(tokenChromeFor(s, {}, GM).M!.state).toBe("on_deck");
  });

  test("the badge appears only for a multi-activation unit and reads activationsUsed", () => {
    const elite = combatant("E", "npc");
    elite.base.extraActivations = 1;
    let s = arena(combatant("N", "npc"), elite);
    expect(chromeOf(s).N!.activations).toBeNull();
    expect(chromeOf(s).E!.activations).toEqual({ used: 0, max: 2 });
    s = { ...s, activation: { ...s.activation, activationsUsed: { E: 1 } } };
    expect(chromeOf(s).E!.activations).toEqual({ used: 1, max: 2 });
  });
});

describe("tokenChromeFor — vitals", () => {
  test("a GM sees a hostile's HP; a player sees a default-masked hostile's as null, with no max", () => {
    const n = combatant("N", "npc");
    n.current.hp = 4;
    const s = arena(n);
    expect(chromeOf(s, GM).N).toMatchObject({ hp: 4, maxHp: 10 });
    expect(chromeOf(s, PLAYER).N).toMatchObject({ hp: null, maxHp: null, heat: null, structure: null });
  });

  test("a fully disclosed hostile with showEnemyHp off: hp null, max kept", () => {
    const n = combatant("N", "npc");
    n.disclosure = "full";
    const s = arena(n);
    expect(chromeOf(s, PLAYER).N).toMatchObject({ hp: null, maxHp: 10 });
  });

  test("a player sees their own mech's vitals in full", () => {
    const m = combatant("M", "mech");
    m.current.hp = 3;
    m.current.heat = 2;
    m.current.structure = 3;
    m.current.resources = { [OVERSHIELD_RESOURCE]: 2 };
    const s = arena(m);
    expect(chromeOf(s, PLAYER).M).toMatchObject({ hp: 3, maxHp: 10, heat: { cur: 2, max: 6 }, structure: { cur: 3, max: 4 }, overshield: 2 });
  });

  test("no heat track, or a single structure point, draws no heat bar or pips", () => {
    const n = combatant("N", "npc");
    n.base.maxStructure = 1;
    n.current.structure = 1;
    const s = arena(n, combatant("W", "object"));
    expect(chromeOf(s).N).toMatchObject({ heat: null, structure: null, overshield: 0 });
    expect(chromeOf(s).W).toMatchObject({ state: null, hp: 10, heat: null });
  });
});

describe("tokenChromeFor — statuses", () => {
  test("statuses map to the table's letters in order; Hidden and unlisted names are skipped", () => {
    const m = combatant("M", "mech");
    m.statuses = ["Impaired", "Hidden", "Biological", "Slowed", "Lock On"].map((name) => ({ name, expiry: { kind: "until_removed" } }));
    const s = arena(m);
    expect(chromeOf(s).M!.statuses).toEqual(["I", "S", "L"]);
  });

  test("the table holds one distinct letter per status", () => {
    const letters = Object.values(STATUS_GLYPH);
    expect(new Set(letters).size).toBe(letters.length);
  });
});

describe("tokenChromeKey", () => {
  test("changes when the state or a vital changes, not otherwise", () => {
    const m = combatant("M", "mech");
    const s = arena(m);
    const a = tokenChromeKey(chromeOf(s).M);
    expect(tokenChromeKey(chromeOf(s).M)).toBe(a);
    const hurt = { ...s, combatants: { ...s.combatants, M: { ...m, current: { ...m.current, hp: 5 } } } };
    expect(tokenChromeKey(chromeOf(hurt).M)).not.toBe(a);
    expect(tokenChromeKey({ ...chromeOf(s).M!, state: "activated" })).not.toBe(a);
  });
});
