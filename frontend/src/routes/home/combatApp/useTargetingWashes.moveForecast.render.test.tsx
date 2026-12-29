/**
 * The drag callout's move forecast as each viewer reads it (`useTargetingWashes`' `moveForecast`):
 * the "could reach you here next turn" row must not name a hostile whose Speed and reach are masked
 * for this viewer (`decisions/0081`), or dragging a ghost across the map maps that hostile's Speed
 * plus longest Range cell by cell. The GM keeps the full row.
 *
 * Scene: the player's mech at (5,5) with Speed 4, one hostile at (16,5) with Speed 4, the drop at
 * (7,5). A Range 5 weapon reaches the drop next turn (4 + 5 = 9 cells); a Range 3 weapon does not.
 *
 * happy-dom discipline per the worktree `CLAUDE.md`: register before any hoisted react import,
 * unregister in a matched pair.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type DisclosureLevel, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { MoveForecast } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useTargetingWashes } = await import("./useTargetingWashes");

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

const PLAYER = "p1";

function unit(id: string, side: "pc" | "npc", opts: { x: number; over?: Partial<Combatant>; weapons?: WeaponProfile[] }): Combatant {
  const { x, over = {}, weapons } = opts;
  return {
    id, kind: "mech", name: id.toUpperCase(), pos: squareCell(x, 5),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: side, ...(weapons ? { weapons } : {}) },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: side === "pc" ? PLAYER : null,
    ...over,
  };
}
const gun = (val: number): WeaponProfile => ({ id: "w", name: "W", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val }], ap: false, overkill: false, reliable: 0 });

function scene(range: number, disclosure?: DisclosureLevel): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  const foe = unit("sniper", "npc", { x: 16, over: disclosure ? { disclosure } : {}, weapons: [gun(range)] });
  for (const c of [unit("mover", "pc", { x: 5 }), foe]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "mover" })).state;
}

/** Mount the hook once and return its `moveForecast` for the drop at (7,5). */
function forecastFor(state: EncounterState, viewer: { actorId: string; isGm: boolean }): MoveForecast | null {
  let out: MoveForecast | null = null;
  function Probe() {
    const w = useTargetingWashes({ state, aim: null, selectedId: null, viewMode: "play", directionPromptActive: false, prompt: null, actorId: viewer.actorId, isGm: viewer.isGm });
    out = w.moveForecast("mover", squareCell(7, 5));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Probe)));
  act(() => root.unmount());
  return out;
}

const reachRow = (f: MoveForecast | null) => f?.entries.filter((e) => e.kind === "reachable_by") ?? [];
const PLAYER_VIEW = { actorId: PLAYER, isGm: false };
const GM_VIEW = { actorId: "gm", isGm: true };

describe("moveForecast's 'could reach you next turn' row respects disclosure", () => {
  test("the scene is sound: a fully disclosed Range 5 sniper is named, a Range 3 one is not", () => {
    expect(reachRow(forecastFor(scene(5, "full"), PLAYER_VIEW))).toEqual([{ kind: "reachable_by", unitIds: ["sniper"], unitNames: ["SNIPER"] }]);
    expect(reachRow(forecastFor(scene(3, "full"), PLAYER_VIEW))).toEqual([]);
  });

  for (const tier of ["class", "loadout"] as const) {
    test(`a ${tier}-tier sniper: the player's row is the same whether its weapon is Range 5 or Range 3`, () => {
      expect(reachRow(forecastFor(scene(5, tier), PLAYER_VIEW))).toEqual(reachRow(forecastFor(scene(3, tier), PLAYER_VIEW)));
      expect(reachRow(forecastFor(scene(5, tier), PLAYER_VIEW))).toEqual([]);
    });
  }

  test("a never-disclosed sniper reads as class tier (the RAW default) and is not named", () => {
    expect(reachRow(forecastFor(scene(5), PLAYER_VIEW))).toEqual([]);
  });

  test("the GM still sees the masked sniper named", () => {
    expect(reachRow(forecastFor(scene(5, "class"), GM_VIEW))).toEqual([{ kind: "reachable_by", unitIds: ["sniper"], unitNames: ["SNIPER"] }]);
  });
});
