/**
 * {@link forecastMove} (`projects/off-turn-planning.md` 1.3): what a declared move would provoke,
 * read before it commits. Pinned against `gatherMoveCheckpoint` itself: the forecast's reaction
 * entries are the offers the room halts on, in the order it halts on them.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  DISENGAGED_STATUS,
  TRAMPLE_SWEEP_RESOURCE,
  TRAMPLING_STATUS,
  freeActionUseKey,
  planningTurnState,
  type Cell,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { NeedsDecisionSignal } from "./effects/interpret";
import type { LoadedOverlay } from "./effects";
import { gatherMoveCheckpoint } from "./checkpointRegistry";
import { forecastMove, isRefusedForecast, moveForecastText, type MoveForecast, type MoveForecastEntry } from "./moveForecast";
import { couldReachNextTurn, longestReach } from "./nextTurnReach";

const at = (x: number, y: number): Cell => ({ grid: "square", x, y });

function unit(
  id: string,
  opts: { side?: "pc" | "npc"; pos: Cell; statuses?: Combatant["statuses"]; size?: number; weapons?: WeaponProfile[] },
): Combatant {
  return {
    id,
    kind: "mech",
    name: id.toUpperCase(),
    pos: opts.pos,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: opts.size ?? 1,
      attackBonus: 0,
      allegiance: opts.side ?? "pc",
      ...(opts.weapons !== undefined ? { weapons: opts.weapons } : {}),
    },
    current: { hp: 20, heat: 0 },
    statuses: opts.statuses ?? [],
  };
}

/** A weapon with only the reach fields this file reads. */
function weapon(range: WeaponProfile["range"]): WeaponProfile {
  return { id: "w", name: "W", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range, ap: false, overkill: false, reliable: 0 };
}

/** The entries minus `reachable_by`, for the tests about what the move itself provokes. */
function provoked(f: MoveForecast | null): MoveForecastEntry[] | null {
  return f === null ? null : f.entries.filter((e) => e.kind !== "reachable_by");
}

/** Add every combatant, then activate `activeId`. */
function encounterWith(combatants: Combatant[], activeId: string): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: activeId })).state;
}

/** Spend `n` of the acting unit's actions, as the room's economy fold does. */
function spend(state: EncounterState, n: number): EncounterState {
  return unwrap(applyEncounter(state, { type: "spend_action", actorId: "gm", points: n })).state;
}

/** An authored, optional `on_move` reaction on a `Marked` status (the Covering Fire shape). */
const MARK_OVERLAY: LoadedOverlay = {
  Marked: { id: "Marked", effects: [{ kind: "triggered", on: "move", optional: true, name: "covering_fire", effect: [] }] },
};
const MARKED = (caster: string): Combatant["statuses"][number] => ({ name: "Marked", expiry: { kind: "until_removed" }, source: caster });

const FROM = at(5, 5);

describe("forecastMove", () => {
  test("a mover starting inside a hostile's Threat forecasts that hostile's Overwatch", () => {
    const state = encounterWith([unit("mover", { pos: FROM }), unit("watcher", { side: "npc", pos: at(6, 5) })], "mover");
    expect(provoked(forecastMove(state, { moverId: "mover", to: at(3, 5) }))).toEqual([
      { kind: "reaction", consumerId: "overwatch", unitId: "watcher", unitName: "WATCHER", reactionName: "Overwatch" },
    ]);
  });

  test("a spent Overwatch forecasts nothing", () => {
    const s0 = encounterWith([unit("mover", { pos: FROM }), unit("watcher", { side: "npc", pos: at(6, 5) })], "mover");
    const state = { ...s0, activation: { ...s0.activation, reactionUses: { watcher: { overwatch: 1 } } } };
    expect(provoked(forecastMove(state, { moverId: "mover", to: at(3, 5) }))).toEqual([]);
  });

  test("a watcher who declined this mover's Overwatch this turn drops out of the forecast", () => {
    const s0 = encounterWith([unit("mover", { pos: FROM }), unit("watcher", { side: "npc", pos: at(6, 5) })], "mover");
    const state = unwrap(
      applyEncounter(s0, { type: "record_move_reaction_decline", actorId: "gm", watcherId: "watcher", moverId: "mover", consumerId: "overwatch" }),
    ).state;
    expect(provoked(forecastMove(state, { moverId: "mover", to: at(3, 5) }))).toEqual([]);
  });

  test("a Disengaged mover forecasts no reactions", () => {
    const disengaged = unit("mover", {
      pos: FROM,
      statuses: [MARKED("caster"), { name: DISENGAGED_STATUS, expiry: { kind: "turn", edge: "end", who: "target" } }],
    });
    const state = encounterWith([disengaged, unit("watcher", { side: "npc", pos: at(6, 5) }), unit("caster", { pos: at(0, 0) })], "mover");
    expect(provoked(forecastMove(state, { moverId: "mover", to: at(3, 5) }, MARK_OVERLAY))).toEqual([]);
  });

  test("an ally never appears, as a watcher or as an engagement", () => {
    const state = encounterWith([unit("mover", { pos: FROM }), unit("ally", { pos: at(6, 5) })], "mover");
    expect(provoked(forecastMove(state, { moverId: "mover", to: at(6, 6) }))).toEqual([]);
  });

  test("a Size-1 mover ending adjacent to a smaller hostile forecasts engaged, and the move does not stop", () => {
    const state = encounterWith([unit("mover", { pos: FROM }), unit("hostile", { side: "npc", pos: at(9, 5), size: 0.5 })], "mover");
    const f = forecastMove(state, { moverId: "mover", to: at(8, 5) });
    expect(provoked(f)).toEqual([{ kind: "engaged", unitId: "hostile", unitName: "HOSTILE" }]);
    expect(f?.moveLeftAfter).toBe(1);
  });

  test("an authored move reaction is named by its clause", () => {
    const state = encounterWith([unit("mover", { pos: FROM, statuses: [MARKED("caster")] }), unit("caster", { pos: at(0, 0) })], "mover");
    expect(provoked(forecastMove(state, { moverId: "mover", to: at(3, 5) }, MARK_OVERLAY))).toEqual([
      { kind: "reaction", consumerId: "authored_move_reaction", unitId: "caster", unitName: "CASTER", reactionName: "covering_fire" },
    ]);
  });

  test("an out-of-reach destination returns null", () => {
    const state = encounterWith([unit("mover", { pos: FROM })], "mover");
    expect(provoked(forecastMove(state, { moverId: "mover", to: at(15, 5) }))).toBeNull();
  });

  test("off-turn the live state forecasts null; planningTurnState forecasts the fresh turn", () => {
    const state = encounterWith(
      [unit("mover", { pos: FROM }), unit("watcher", { side: "npc", pos: at(6, 5) }), unit("other", { pos: at(0, 0) })],
      "other",
    );
    const to = at(3, 5);
    expect(provoked(forecastMove(state, { moverId: "mover", to }))).toBeNull();
    const planned = provoked(forecastMove(planningTurnState(state, "mover"), { moverId: "mover", to }));
    expect(planned?.map((e) => (e.kind === "reaction" ? e.unitId : e.kind))).toEqual(["watcher"]);
  });

  test("agreement: the reaction entries are the offers gatherMoveCheckpoint halts on, in order", () => {
    const state = encounterWith(
      [
        unit("mover", { pos: FROM, statuses: [MARKED("caster")] }),
        unit("w2", { side: "npc", pos: at(5, 6) }),
        unit("w1", { side: "npc", pos: at(6, 5) }),
        unit("caster", { pos: at(0, 0) }),
      ],
      "mover",
    );
    const to = at(3, 5);
    const forecast = forecastMove(state, { moverId: "mover", to }, MARK_OVERLAY)!;

    const choices: Record<string, string> = {};
    const halts: string[] = [];
    for (;;) {
      try {
        gatherMoveCheckpoint({
          state,
          declaredMove: { moverId: "mover", from: FROM, to },
          choices,
          interactive: true,
          dice: scriptedDiceSource([]),
          overlay: MARK_OVERLAY,
        });
        break;
      } catch (e) {
        if (!(e instanceof NeedsDecisionSignal)) throw e;
        halts.push(String(e.who));
        choices[e.promptId] = "decline";
      }
    }
    expect(halts).toHaveLength(3);
    expect(forecast.entries.filter((e) => e.kind === "reaction").map((e) => e.unitId)).toEqual(halts);
  });

  test("does not mutate its input", () => {
    const state = encounterWith([unit("mover", { pos: FROM }), unit("hostile", { side: "npc", pos: at(9, 5) })], "mover");
    const snapshot = structuredClone(state);
    forecastMove(state, { moverId: "mover", to: at(8, 5) });
    expect(state).toEqual(snapshot);
  });
});

describe("forecastMove: the move advisory (move-advisory 1.1-1.3)", () => {
  test("a plain move in open ground with no hostile in reach has no entries, only the moves left", () => {
    const state = encounterWith([unit("mover", { pos: FROM }), unit("far", { side: "npc", pos: at(16, 16) })], "mover");
    expect(forecastMove(state, { moverId: "mover", to: at(7, 5) })).toEqual({ entries: [], moveLeftAfter: 2 });
  });

  test("ending beside a same-Size hostile stops the move: a stops entry, no engaged repeat, 0 moves left", () => {
    const state = encounterWith([unit("mover", { pos: FROM }), unit("ronin", { side: "npc", pos: at(9, 5) })], "mover");
    const f = forecastMove(state, { moverId: "mover", to: at(8, 5) })!;
    expect(provoked(f)).toEqual([{ kind: "stops", unitId: "ronin", unitName: "RONIN" }]);
    expect(f.moveLeftAfter).toBe(0);
  });

  test("a larger hostile stops the move too", () => {
    const state = encounterWith([unit("mover", { pos: FROM }), unit("ronin", { side: "npc", pos: at(9, 5), size: 2 })], "mover");
    expect(provoked(forecastMove(state, { moverId: "mover", to: at(8, 5) }))).toEqual([{ kind: "stops", unitId: "ronin", unitName: "RONIN" }]);
  });

  test("a Disengaged mover is Engaged but not stopped", () => {
    const mover = unit("mover", { pos: FROM, statuses: [{ name: DISENGAGED_STATUS, expiry: { kind: "turn", edge: "end", who: "target" } }] });
    const state = encounterWith([mover, unit("ronin", { side: "npc", pos: at(9, 5) })], "mover");
    const f = forecastMove(state, { moverId: "mover", to: at(8, 5) })!;
    expect(provoked(f)).toEqual([{ kind: "engaged", unitId: "ronin", unitName: "RONIN" }]);
    expect(f.moveLeftAfter).toBe(1);
  });

  test("sliding along a hostile the mover is already Engaged with does not stop it again", () => {
    const state = encounterWith([unit("mover", { pos: at(8, 5) }), unit("ronin", { side: "npc", pos: at(9, 5) })], "mover");
    const f = forecastMove(state, { moverId: "mover", to: at(8, 6) })!;
    expect(f.entries.filter((e) => e.kind === "engaged" || e.kind === "stops")).toEqual([{ kind: "engaged", unitId: "ronin", unitName: "RONIN" }]);
    expect(f.moveLeftAfter).toBe(3);
  });

  test("a destination only a Boost reaches leads with a boost entry and counts the Boost's Speed", () => {
    const state = encounterWith([unit("mover", { pos: FROM })], "mover");
    expect(forecastMove(state, { moverId: "mover", to: at(11, 5) })).toEqual({ entries: [{ kind: "boost", free: false }], moveLeftAfter: 2 });
  });

  test("a free-Boost earmark makes the boost entry free", () => {
    const mover = unit("mover", { pos: FROM });
    const state = encounterWith([{ ...mover, current: { ...mover.current, resources: { [freeActionUseKey("boost")]: 1 } } }], "mover");
    expect(forecastMove(state, { moverId: "mover", to: at(11, 5) })?.entries).toEqual([{ kind: "boost", free: true }]);
  });

  test("past the Boost ring there is nothing to forecast", () => {
    const state = encounterWith([unit("mover", { pos: FROM })], "mover");
    expect(forecastMove(state, { moverId: "mover", to: at(14, 5) })).toBeNull();
  });

  test("no boost entry inside the standard move", () => {
    const state = encounterWith([unit("mover", { pos: FROM })], "mover");
    expect(forecastMove(state, { moverId: "mover", to: at(9, 5) })?.entries).toEqual([]);
  });

  test("a mover that may not Boost (Slowed) forecasts the Boost ring as refused, naming why", () => {
    const slowed = unit("mover", { pos: FROM, statuses: [{ name: "Slowed", expiry: { kind: "until_removed" } }] });
    const state = encounterWith([slowed], "mover");
    const f = forecastMove(state, { moverId: "mover", to: at(11, 5) })!;
    expect(f.entries).toEqual([{ kind: "boost_refused", blocker: "slowed" }]);
    expect(isRefusedForecast(f)).toBe(true);
    expect(moveForecastText(f.entries[0]!)).toBe("Can't Boost: Slowed, Prone or Grappled");
  });

  test("a mover with no action left forecasts the Boost ring as refused", () => {
    const state = spend(encounterWith([unit("mover", { pos: FROM })], "mover"), 2);
    expect(forecastMove(state, { moverId: "mover", to: at(11, 5) })?.entries).toEqual([{ kind: "boost_refused", blocker: "no_action" }]);
    // The standard move is still a plain legal drop.
    expect(forecastMove(state, { moverId: "mover", to: at(9, 5) })?.entries).toEqual([]);
  });

  test("a mover that already Boosted forecasts the next ring as refused", () => {
    const boosted = unwrap(applyEncounter(encounterWith([unit("mover", { pos: FROM })], "mover"), { type: "boost", actorId: "gm", combatantId: "mover" })).state;
    // Speed 4 + the Boost's 4 = 8 of move; a cell 10 away needs a second Boost.
    expect(forecastMove(boosted, { moverId: "mover", to: at(15, 5) })?.entries).toEqual([{ kind: "boost_refused", blocker: "used" }]);
  });

  test("reachable_by names the hostiles that could attack the destination next turn", () => {
    const state = encounterWith(
      [
        unit("mover", { pos: FROM }),
        unit("assault", { side: "npc", pos: at(16, 5), weapons: [weapon([{ kind: "range", val: 5 }])] }),
        unit("ronin", { side: "npc", pos: at(5, 13) }),
        unit("far", { side: "npc", pos: at(16, 16) }),
      ],
      "mover",
    );
    const f = forecastMove(state, { moverId: "mover", to: at(8, 8) })!;
    expect(f.entries.filter((e) => e.kind === "reachable_by")).toEqual([
      { kind: "reachable_by", unitIds: ["assault", "ronin"], unitNames: ["ASSAULT", "RONIN"] },
    ]);
  });
});

describe("couldReachNextTurn (move-advisory 1.2)", () => {
  const rifle = weapon([{ kind: "range", val: 5 }]);

  test("Speed plus the longest Range: in at exactly Speed + Range, out one past it", () => {
    const state = encounterWith([unit("mover", { pos: FROM }), unit("gun", { side: "npc", pos: at(16, 5), weapons: [rifle] })], "mover");
    expect(couldReachNextTurn(state, at(7, 5), "mover")).toEqual(["gun"]);
    expect(couldReachNextTurn(state, at(6, 5), "mover")).toEqual([]);
  });

  test("an ally, a destroyed hostile and a zero-HP hostile never reach", () => {
    const destroyed = unit("wreck", { side: "npc", pos: at(8, 5), statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] });
    const dead: Combatant = { ...unit("dead", { side: "npc", pos: at(8, 6) }), current: { hp: 0, heat: 0 } };
    const state = encounterWith([unit("mover", { pos: FROM }), unit("ally", { pos: at(8, 4) }), destroyed, dead], "mover");
    expect(couldReachNextTurn(state, at(7, 5), "mover")).toEqual([]);
  });

  test("an Immobilized hostile reaches only from where it stands", () => {
    const pinned = unit("pinned", { side: "npc", pos: at(12, 5), statuses: [{ name: "Immobilized", expiry: { kind: "until_removed" } }] });
    const state = encounterWith([unit("mover", { pos: FROM }), pinned], "mover");
    expect(couldReachNextTurn(state, at(10, 5), "mover")).toEqual([]);
    expect(couldReachNextTurn(state, at(11, 5), "mover")).toEqual(["pinned"]);
  });

  test("longestReach: the larger of Range and Threat over every weapon, never under 1", () => {
    expect(longestReach(unit("x", { pos: FROM }))).toBe(1);
    expect(longestReach(unit("x", { pos: FROM, weapons: [weapon([{ kind: "threat", val: 3 }]), rifle] }))).toBe(5);
    expect(longestReach(unit("x", { pos: FROM, weapons: [weapon([{ kind: "threat", val: 2 }])] }))).toBe(2);
  });
});

describe("a dragged Trampler's chosen path (landing-zone-full-automation Q3)", () => {
  const trampling: Combatant["statuses"] = [{ name: TRAMPLING_STATUS, expiry: { kind: "until_removed" } }];
  const row = (...xs: number[]) => xs.map((x) => at(x, 0));

  test("a path across a character names it in a trample entry", () => {
    const s = encounterWith([unit("prince", { pos: at(0, 0), statuses: trampling }), unit("armiger", { pos: at(1, 0) })], "prince");
    const f = forecastMove(s, { moverId: "prince", to: at(2, 0), path: row(0, 1, 2) });
    expect(f?.entries.find((e) => e.kind === "trample")).toEqual({ kind: "trample", unitIds: ["armiger"], unitNames: ["ARMIGER"] });
    expect(moveForecastText({ kind: "trample", unitIds: ["armiger"], unitNames: ["ARMIGER"] })).toBe("TRAMPLE: ARMIGER");
    expect(f?.moveLeftAfter).toBe(2);
  });

  test("no trample entry once this turn's sweep is spent", () => {
    const swept = unit("prince", { pos: at(0, 0), statuses: trampling });
    swept.current.resources = { [TRAMPLE_SWEEP_RESOURCE]: 1 };
    const spent = encounterWith([swept, unit("armiger", { pos: at(1, 0) })], "prince");
    expect(forecastMove(spent, { moverId: "prince", to: at(2, 0), path: row(0, 1, 2) })?.entries.some((e) => e.kind === "trample")).toBe(false);
  });

  test("a path over the move left, even after a Boost, forecasts nothing: the drop is refused", () => {
    const s = encounterWith([unit("prince", { pos: at(0, 0), statuses: trampling })], "prince");
    const long = [...row(0, 1, 2, 3, 4, 5), ...[1, 2, 3].map((y) => at(5, y)), at(4, 3)];
    expect(forecastMove(s, { moverId: "prince", to: at(4, 3), path: long })).toBeNull();
  });
});

describe("forecastMove: what the move does to a grapple (grapple-move-feel Defect 4)", () => {
  const until = { kind: "until_removed" } as const;
  const grappled = (partner: string, extra: Combatant["statuses"] = []): Combatant["statuses"] => [{ name: "Grappled", expiry: until, source: "big", partner }, ...extra];

  test("a dominant mover drags its partner, and the partner is not also listed as engaged", () => {
    const state = encounterWith(
      [unit("big", { pos: at(4, 4), size: 2, statuses: grappled("ast") }), unit("ast", { side: "npc", pos: at(6, 4), statuses: grappled("big") })],
      "big",
    );
    const f = forecastMove(state, { moverId: "big", to: at(4, 6) });
    expect(provoked(f)).toEqual([{ kind: "drags", unitId: "ast", unitName: "AST" }]);
    expect(moveForecastText(f!.entries[0]!)).toBe("Drags AST along");
  });

  test("walking an uncontested same-Size grapple apart ends it (the game-night case)", () => {
    const state = encounterWith(
      [unit("ber", { pos: at(4, 12), statuses: [{ name: "Grappled", expiry: until, source: "ber", partner: "lrb" }] }), unit("lrb", { side: "npc", pos: at(3, 12), statuses: [{ name: "Grappled", expiry: until, source: "ber", partner: "ber" }] })],
      "ber",
    );
    const f = forecastMove(state, { moverId: "ber", to: at(7, 12) });
    expect(provoked(f)).toEqual([{ kind: "ends_grapple", unitId: "lrb", unitName: "LRB" }]);
    expect(moveForecastText(f!.entries[0]!)).toBe("Ends the grapple with LRB");
    // Staying adjacent keeps it, and says nothing about the grapple.
    expect(provoked(forecastMove(state, { moverId: "ber", to: at(4, 13) }))?.some((e) => e.kind === "ends_grapple" || e.kind === "drags")).toBe(false);
  });
});
