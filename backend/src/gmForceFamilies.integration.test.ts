/**
 * **The GM override across every action family** (`decisions/0209`, `gm-override-mode` Phase 2.1-2.3)
 * through the real room. Each case pairs the gameplay intent the rules refuse with the same intent
 * wrapped in `gm_force`, which resolves: off the actor's turn (spending nothing), out of range, in
 * the open, past a Limited pool. Each forced resolution is logged `forced`.
 *
 * - 2.1, the generic families: a Barrage shot with its second target (`alsoTargets`, the Tiger-Hunter
 *   Combat Sheathe), Stabilize, Overcharge, a Quick Tech Lock On out of Sensors, a Full Tech pick.
 * - 2.2, granted activations: a real Ace's Bombing Bay (Limited 3) past its third charge, the pool
 *   floored at its cap.
 * - 2.3, the bespoke verbs: Hide in the open, Search out of Sensors, the grapple release from the
 *   defender, a drone deployed out of reach, a mine set off by someone who didn't lay it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { activeAttack, emptyEncounter, freshActivation, hasStatus, HIDDEN_STATUS, squareCell, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { featureState, loadOverlay, scriptedDiceSource, SEED_OVERLAY, spawnNpc, GRAPPLED_STATUS, type LoadedOverlay, type NpcClassBlock } from "@lancer-vtt/rules";
import { decode, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
import sheathe from "../../packs/core-rulebook/entries/weapons/xiaoli-combat-sheathe";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  lastRejection() {
    return [...this.received].reverse().find((m) => m.type === "encounter_command_rejected") as Extract<EncounterServerMessage, { type: "encounter_command_rejected" }> | undefined;
  }
}

const SHEATHE: WeaponProfile = {
  id: "mw_xiaoli_combat_sheathe",
  instanceId: "0:0",
  name: "Tiger-Hunter Combat Sheathe",
  damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 1 }],
};

function unit(id: string, at: [number, number], extra: Partial<Combatant> & { allegiance?: "pc" | "npc"; weapons?: WeaponProfile[] } = {}): Combatant {
  const { allegiance = "pc", weapons = [], ...rest } = extra;
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(at[0], at[1]),
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, sensors: 5, systems: 0, agility: 0, hull: 0, saveTarget: 10, maxStructure: 4, maxStress: 4, allegiance, weapons },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    ...rest,
  };
}

function room(args: { units: Combatant[]; dice?: number[]; overlay?: LoadedOverlay }) {
  const r = new EncounterRoom({ encounterId: "fam", initial: emptyEncounter("fam", "fam", "2d-square"), dice: scriptedDiceSource(args.dice ?? []), overlay: args.overlay ?? SEED_OVERLAY });
  const gm = new FakeSocket();
  const gmId = r.join(gm, "gm");
  for (const c of args.units) r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  const send = (intent: EncounterIntent) => r.handle(gmId, { type: "encounter_intent", intent });
  const force = (intent: Exclude<EncounterIntent, { type: "gm_force" }>) => send({ type: "gm_force", intent });
  const resolutions = () => r.retainedLog().filter((e) => e.tier === "resolution");
  /** The PC `pc` takes and holds its turn, so every NPC below acts off its turn. */
  const pcTurn = () => r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "pc" } });
  return { r, gm, gmId, send, force, resolutions, pcTurn };
}

const PC = () => unit("pc", [0, 9]);

describe("2.1 — the generic families", () => {
  test("a forced Barrage shot off its turn forwards its second target (alsoTargets): both take the Sheathe", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [SHEATHE.id]: sheathe };
    const { r, gm, send, force, resolutions, pcTurn } = room({
      units: [PC(), unit("atk", [0, 0], { allegiance: "npc", weapons: [SHEATHE] }), unit("B", [1, 0]), unit("C", [0, 1])],
      // The shared pool (d3 1 and its crit extension's d3), then a d20 each for B and C.
      dice: [1, 1, 15, 15],
      overlay,
    });
    pcTurn();
    const barrage = { type: "request_barrage" as const, attacker: "atk", weapon: "0:0", mounts: ["mount:0"], target: { kind: "unit" as const, id: "B" }, alsoTargets: ["C"], accuracy: 0, choices: { "brace:B": "decline", "brace:C": "decline" } };
    send(barrage);
    expect(gm.lastRejection()?.reason).toContain("out of turn");
    force(barrage);
    expect(resolutions()).toHaveLength(1);
    expect(resolutions()[0]!.forced).toBe(true);
    expect([r.state.combatants.B!.current.hp, r.state.combatants.C!.current.hp]).toEqual([9, 9]);
    expect(activeAttack(r.state.activation)).toBeNull();
  });

  test("Stabilize and Overcharge forced off-turn resolve; the gameplay ones are refused", () => {
    const hot = unit("npc", [5, 5], { allegiance: "npc", current: { hp: 10, heat: 4, structure: 4, stress: 4 } });
    const { r, gm, send, force, resolutions, pcTurn } = room({ units: [PC(), hot, unit("m", [6, 6], { current: { hp: 10, heat: 0, structure: 4, stress: 4 } })] });
    pcTurn();
    const turnBefore = r.state.activation.turn;
    send({ type: "request_stabilize", actor: "npc", primary: "cool" });
    expect(gm.lastRejection()).toBeDefined();
    force({ type: "request_stabilize", actor: "npc", primary: "cool" });
    expect(r.state.combatants.npc!.current.heat).toBe(0);
    send({ type: "request_overcharge", actor: "m" });
    expect(gm.lastRejection()?.reason).toBeDefined();
    force({ type: "request_overcharge", actor: "m" });
    expect(r.state.combatants.m!.current.heat).toBe(1);
    expect(resolutions().map((e) => e.forced)).toEqual([true, true]);
    expect(r.state.activation.turn).toEqual(turnBefore);
  });

  test("a Quick Tech Lock On out of Sensors is refused; forced, it lands — and so does a forced Full Tech pick", () => {
    const { r, gm, send, force, pcTurn } = room({ units: [PC(), unit("tech", [0, 0], { allegiance: "npc" }), unit("far", [9, 0]), unit("far2", [9, 3])] });
    pcTurn();
    send({ type: "request_activate", actor: "tech", action: "act_lock_on", target: "far" });
    expect(gm.lastRejection()).toBeDefined();
    force({ type: "request_activate", actor: "tech", action: "act_lock_on", target: "far" });
    expect(hasStatus(r.state.combatants.far!.statuses, "Lock On")).toBe(true);
    force({ type: "request_full_tech", actor: "tech", option: "lock_on", target: "far2" });
    expect(hasStatus(r.state.combatants.far2!.statuses, "Lock On")).toBe(true);
    expect(activeAttack(r.state.activation)).toBeNull();
  });

  test("structure stays: a forced Barrage whose second target isn't there resolves nothing", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [SHEATHE.id]: sheathe };
    const { gm, force, resolutions } = room({ units: [PC(), unit("atk", [0, 0], { allegiance: "npc", weapons: [SHEATHE] }), unit("B", [1, 0])], overlay });
    force({ type: "request_barrage", attacker: "atk", weapon: "0:0", mounts: ["mount:0"], target: { kind: "unit", id: "B" }, alsoTargets: ["ghost"], accuracy: 0 });
    expect(gm.lastRejection()?.reason).toContain(`no combatant "ghost"`);
    expect(resolutions()).toHaveLength(0);
  });
});

describe("2.2 — granted activations", () => {
  const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
  const BOMBING_BAY = "npcf_bombing_bay_ace";
  const DROP_BOMB = `${BOMBING_BAY}:0`;
  const OVERLAY = { ...SEED_OVERLAY, ...loadOverlay([{ id: BOMBING_BAY, effects: [{ kind: "action", activation: "free", effect: [{ op: "add_status", status: "Bombed", target: "self", until: { kind: "until_removed" } }] }] }]) };

  function ace(): Combatant {
    const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
    const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ace")!;
    const r = spawnNpc({ combatantId: "ace", npcClass, tier: 1, compendium: new Compendium([pack]), optionalFeatureIds: [BOMBING_BAY] });
    if (!r.ok) throw new Error(r.error);
    return { ...r.value, pos: squareCell(3, 3) };
  }

  test("the Bombing Bay past its third charge: refused by the rules, forced it fires with the pool held at 3 of 3", () => {
    const { r, gm, gmId, send, force, resolutions } = room({ units: [PC(), ace()], overlay: OVERLAY });
    const aceTurn = () => {
      r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
      r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "ace" } });
    };
    for (let i = 0; i < 3; i++) {
      aceTurn();
      send({ type: "request_activate", actor: "ace", action: DROP_BOMB });
    }
    const used = () => featureState({ combatant: r.state.combatants.ace!, state: r.state, key: DROP_BOMB }).uses;
    expect(used()).toEqual({ left: 0, max: 3, per: "scene" });
    aceTurn();
    send({ type: "request_activate", actor: "ace", action: DROP_BOMB });
    expect(gm.lastRejection()?.reason).toContain("already spent this action for the encounter");
    const before = resolutions().length;
    force({ type: "request_activate", actor: "ace", action: DROP_BOMB });
    expect(resolutions()).toHaveLength(before + 1);
    expect(resolutions().at(-1)!.forced).toBe(true);
    expect(used()).toEqual({ left: 0, max: 3, per: "scene" });
  });
});

describe("2.3 — the bespoke verbs", () => {
  test("Hide in the open: refused by the cover rule; forced off-turn it lands and spends nothing", () => {
    const { r, gm, send, force, resolutions, pcTurn } = room({ units: [PC(), unit("hider", [3, 3], { allegiance: "npc" }), unit("watcher", [6, 3])] });
    pcTurn();
    const turnBefore = r.state.activation.turn;
    send({ type: "request_hide", actor: "hider" });
    expect(gm.lastRejection()).toBeDefined();
    force({ type: "request_hide", actor: "hider" });
    expect(hasStatus(r.state.combatants.hider!.statuses, HIDDEN_STATUS)).toBe(true);
    expect(resolutions().at(-1)!.forced).toBe(true);
    expect(r.state.activation.turn).toEqual(turnBefore);
  });

  test("Search out of Sensors: refused; forced, the contest runs and a win reveals the target", () => {
    const hidden = unit("sneak", [9, 9], { statuses: [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }] });
    // searcher d20 15, defender d20 2.
    const { r, gm, send, force, pcTurn } = room({ units: [PC(), unit("searcher", [0, 0], { allegiance: "npc" }), hidden], dice: [15, 2] });
    pcTurn();
    send({ type: "request_search", actor: "searcher", target: "sneak" });
    expect(gm.lastRejection()).toBeDefined();
    force({ type: "request_search", actor: "searcher", target: "sneak" });
    expect(hasStatus(r.state.combatants.sneak!.statuses, HIDDEN_STATUS)).toBe(false);
  });

  test("the grapple's DEFENDER can't release it under the rules; forced, the grapple ends for both", () => {
    const grappled = (id: string, partner: string) => ({ statuses: [{ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" as const }, partner, source: "atk" }] });
    const { r, gm, send, force } = room({ units: [PC(), unit("atk", [0, 0], grappled("atk", "def")), unit("def", [1, 0], grappled("def", "atk"))] });
    send({ type: "request_grapple_release", actor: "def" });
    expect(gm.lastRejection()).toBeDefined();
    force({ type: "request_grapple_release", actor: "def" });
    expect([hasStatus(r.state.combatants.atk!.statuses, GRAPPLED_STATUS), hasStatus(r.state.combatants.def!.statuses, GRAPPLED_STATUS)]).toEqual([false, false]);
  });

  test("a mine set off by someone who didn't lay it: refused by the rules; forced, it detonates and is spent", () => {
    const { r, gm, send, force } = room({ units: [PC(), unit("layer", [0, 0], { allegiance: "npc" }), unit("other", [9, 0], { allegiance: "npc" })] });
    // Laid by `layer` (forced: no turn needed) in an empty corner, so its Burst 1 catches no one.
    force({ type: "request_deploy_mine", actor: "layer", mintedId: "mine1", name: "Mine", at: squareCell(4, 9), burstRadius: 1, damage: 2, damageType: "kinetic" });
    expect(r.state.combatants.mine1?.mineProfile).toBeDefined();
    send({ type: "request_detonate_mine", actor: "other", target: "mine1" });
    expect(gm.lastRejection()).toBeDefined();
    force({ type: "request_detonate_mine", actor: "other", target: "mine1" });
    expect(r.state.combatants.mine1).toBeUndefined();
  });

  test("a drone deployed out of reach: refused by the adjacency rule; forced it lands on the free cell, and an occupied cell stays refused", () => {
    const { r, gm, send, force, pcTurn } = room({ units: [PC(), unit("dep", [0, 0], { allegiance: "npc" }), unit("block", [5, 5])] });
    pcTurn();
    const drone = { type: "request_deploy_drone" as const, actor: "dep", mintedId: "d1", name: "Drone", at: squareCell(4, 0) };
    send(drone);
    expect(gm.lastRejection()).toBeDefined();
    force(drone);
    expect(r.state.combatants.d1?.pos).toEqual(squareCell(4, 0));
    force({ ...drone, mintedId: "d2", at: squareCell(5, 5) });
    expect(gm.lastRejection()?.reason).toContain("no free space");
    expect(r.state.combatants.d2).toBeUndefined();
  });
});
