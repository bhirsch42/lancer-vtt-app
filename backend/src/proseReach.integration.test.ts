/**
 * ll1-readiness 1.5 through the real room: the systems whose RAW gives a reach only in prose, and
 * Argonaut Shield's adjacency.
 *
 * Real spawned Everests (`spawnMech` with the overlay, which freezes each entry's authored `reach`
 * onto `actionRanges`) act through `EncounterRoom`, so the refusals come from the gate ladder's
 * activate walls (`checkActivateUnitReach`, `checkActivateSiteRange`) and its status wall, the same
 * path the browser and the CLI take.
 *   - Stasis Generator: "within line of sight and range 5".
 *   - Hunter Lock: "a character within Sensors" (the Everest's Sensors are 10).
 *   - Wandering Nightmare: "within SENSORS and line of sight", and a Full Tech, so Jammed refuses it.
 *   - Argonaut Shield: "a character adjacent to you ... lasts until your target breaks adjacency".
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { customTerrainCell, emptyEncounter, type Cell, type Combatant, type PilotData, type StatusInstance } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnMech, type LoadedOverlay } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage, type RequestActivate } from "@lancer-vtt/shared";
import argonautShield from "../../packs/core-rulebook/entries/systems/argonaut-shield";
import hunterLock from "../../packs/core-rulebook/entries/systems/hunter-lock";
import stasisGenerator from "../../packs/core-rulebook/entries/systems/stasis-generator";
import tearFirmament from "../../packs/core-rulebook/entries/systems/tear-firmament";
import argonautShieldStatus from "../../packs/core-rulebook/entries/statuses/argonaut-shield";
import hunterLockMark from "../../packs/core-rulebook/entries/statuses/hunter-lock-mark";
import stasis from "../../packs/core-rulebook/entries/statuses/stasis";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  rejections(): string[] {
    return (this.received.filter((m) => m.type === "encounter_command_rejected") as Extract<EncounterServerMessage, { type: "encounter_command_rejected" }>[]).map((m) => m.reason);
  }
}

const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  ...Object.fromEntries([argonautShield, hunterLock, stasisGenerator, tearFirmament, argonautShieldStatus, hunterLockMark, stasis].map((e) => [e.id, e])),
};
const compendium = loadCoreCompendium();
const at = (x: number, y = 0): Cell => ({ grid: "square", x, y });

/** A real Everest carrying `system`, spawned with the overlay so its authored reach freezes. */
function everest(id: string, system: string, opts: { pos: Cell; statuses?: StatusInstance[] }): Combatant {
  const pilot = {
    id: `p-${id}`, callsign: id, name: id, level: 2, mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 }, skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {}, owner: "gm",
    mechs: [{ id: "m1", name: id, frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [system] }] }],
  } as PilotData;
  const r = spawnMech({ combatantId: id, pilotData: pilot, mechIdx: 0, compendium, overlay: OVERLAY });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: opts.pos, statuses: [...r.value.statuses, ...(opts.statuses ?? [])] };
}

/** A room with `caster` and the `others`, on the caster's turn; `walls` are sight-blocking cells. */
function room(caster: Combatant, others: Combatant[], walls: Cell[] = []) {
  const r = new EncounterRoom({ encounterId: "reach", initial: emptyEncounter("reach", "reach", "2d-square"), dice: scriptedDiceSource(Array(20).fill(10)), overlay: OVERLAY });
  const gm = new FakeSocket();
  const id = r.join(gm, "gm");
  let seq = 1;
  const command = (c: object) => r.handle(id, { type: "encounter_command", seq: seq++, command: { actorId: id, ...c } as never });
  for (const c of [caster, ...others]) command({ type: "add_combatant", combatant: c });
  for (const cell of walls) command({ type: "set_terrain", cell, terrain: customTerrainCell({ blocksSight: true }) });
  command({ type: "activate_unit", combatantId: caster.id });
  const activate = (intent: Omit<RequestActivate, "type" | "actor">) => {
    const before = gm.rejections().length;
    r.handle(id, { type: "encounter_intent", intent: { type: "request_activate", actor: caster.id, ...intent } });
    return gm.rejections().slice(before);
  };
  return { r, gm, activate, command };
}

const has = (r: EncounterRoom, id: string, status: string) => r.state.combatants[id]!.statuses.some((s) => s.name === status);

describe("prose reaches are frozen at spawn and gated in the room", () => {
  test("the spawn freezes each authored reach (Sensors 10 for an Everest)", () => {
    expect(everest("a", "ms_stasis_generator", { pos: at(0) }).base.actionRanges?.["ms_stasis_generator:0"]).toEqual([{ kind: "range", val: 5 }]);
    expect(everest("a", "ms_hunter_lock", { pos: at(0) }).base.actionRanges?.["ms_hunter_lock:0"]).toEqual([{ kind: "range", val: 10 }]);
    expect(everest("a", "ms_tear_firmament", { pos: at(0) }).base.actionRanges?.["ms_tear_firmament:0"]).toEqual([{ kind: "range", val: 10 }]);
  });

  test("Stasis Generator: a target at range 6 is refused; at range 5 it lands", () => {
    const far = room(everest("a", "ms_stasis_generator", { pos: at(0) }), [everest("t", "ms_hunter_lock", { pos: at(6) })]);
    expect(far.activate({ action: "ms_stasis_generator:0", target: "t" }).join()).toContain("outside a's reach (Range 5)");
    expect(far.r.state.combatants.a!.current.resources?.["consume_cap:scene:stasis_generator@t"]).toBeUndefined();
    const near = room(everest("a", "ms_stasis_generator", { pos: at(0) }), [everest("t", "ms_hunter_lock", { pos: at(5) })]);
    expect(near.activate({ action: "ms_stasis_generator:0", target: "t" })).toEqual([]);
    expect(near.r.state.combatants.a!.current.resources?.["consume_cap:scene:stasis_generator@t"]).toBe(1);
  });

  test("Stasis Generator: a target behind a sight-blocking wall is refused", () => {
    const walled = room(everest("a", "ms_stasis_generator", { pos: at(0) }), [everest("t", "ms_hunter_lock", { pos: at(3) })], [at(1, -1), at(1), at(1, 1), at(2, -1), at(2), at(2, 1)]);
    expect(walled.activate({ action: "ms_stasis_generator:0", target: "t" }).join()).toContain("line of sight");
  });

  test("Hunter Lock: a target beyond Sensors is refused; within it the mark lands", () => {
    const far = room(everest("a", "ms_hunter_lock", { pos: at(0) }), [everest("t", "ms_stasis_generator", { pos: at(11) })]);
    expect(far.activate({ action: "ms_hunter_lock:0", target: "t" }).join()).toContain("outside a's reach (Range 10)");
    const near = room(everest("a", "ms_hunter_lock", { pos: at(0) }), [everest("t", "ms_stasis_generator", { pos: at(10) })]);
    expect(near.activate({ action: "ms_hunter_lock:0", target: "t" })).toEqual([]);
    expect(has(near.r, "t", "Hunter Lock Mark")).toBe(true);
  });

  test("Wandering Nightmare: a site beyond Sensors, or out of sight, is refused; a clear one opens the zone", () => {
    const far = room(everest("a", "ms_tear_firmament", { pos: at(0) }), []);
    expect(far.activate({ action: "ms_tear_firmament:0", site: at(11) }).join()).toContain("outside a's reach (Range 10)");
    const walled = room(everest("a", "ms_tear_firmament", { pos: at(0) }), [], [at(2, -1), at(2), at(2, 1)]);
    expect(walled.activate({ action: "ms_tear_firmament:0", site: at(5) }).join()).toContain("no line of sight to the target cell");
    const clear = room(everest("a", "ms_tear_firmament", { pos: at(0) }), []);
    expect(clear.activate({ action: "ms_tear_firmament:0", site: at(5) })).toEqual([]);
    expect(Object.keys(clear.r.state.areaEffects ?? {})).toHaveLength(1);
  });

  test("Wandering Nightmare: a Jammed caster is refused (it is a Full Tech)", () => {
    const jammed = room(everest("a", "ms_tear_firmament", { pos: at(0), statuses: [{ name: "Jammed", expiry: { kind: "until_removed" } }] }), []);
    expect(jammed.activate({ action: "ms_tear_firmament:0", site: at(5) }).join()).toContain("Jammed — can't take tech actions");
    expect(Object.keys(jammed.r.state.areaEffects ?? {})).toHaveLength(0);
  });
});

describe("Argonaut Shield: adjacency to plant it, and it ends when adjacency breaks", () => {
  test("a non-adjacent target is refused", () => {
    const apart = room(everest("d", "ms_argonaut_shield", { pos: at(0) }), [everest("t", "ms_hunter_lock", { pos: at(2) })]);
    expect(apart.activate({ action: "ms_argonaut_shield:0", target: "t" }).join()).toContain("adjacent");
    expect(has(apart.r, "t", "Argonaut Shield")).toBe(false);
  });

  test("an adjacent target is shielded, and the shield drops when the Drake moves away", () => {
    const pair = room(everest("d", "ms_argonaut_shield", { pos: at(0) }), [everest("t", "ms_hunter_lock", { pos: at(1) })]);
    expect(pair.activate({ action: "ms_argonaut_shield:0", target: "t" })).toEqual([]);
    expect(has(pair.r, "t", "Argonaut Shield")).toBe(true);
    pair.command({ type: "move_token", combatantId: "d", to: at(0, 3) });
    expect(pair.r.state.combatants.d!.pos).toEqual(at(0, 3));
    expect(has(pair.r, "t", "Argonaut Shield")).toBe(false);
  });
});
