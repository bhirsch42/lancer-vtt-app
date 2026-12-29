/**
 * **An activation's own move runs the move hazards** — dangerous terrain (Core p.63: moving into it
 * for the first time in a round → ENGINEERING check) and the mine proximity trigger (Core p.107: a
 * character entering an adjacent space). Charge, Impale and Avalanche Charge move the NPC with
 * `move_self_toward_target`, a `forced_move` step inside the activation's own resolution;
 * `refereeIntent` reads that walk off `Resolved.movePath` and runs the same
 * `tickDangerousTerrainInto`/`triggerMinesInto` a `request_move` runs, then Trample.
 *
 * A real tier-1 Cataphract from the purchased v3 fixture with the SHIPPED Charge and Trample
 * entries (read from the built sidecar). Every dice script ends in `99`s, a tripwire for a draw
 * nobody planned.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, freshActivation, squareCell, TRAMPLE_SWEEP_RESOURCE, type Cell, type Combatant } from "@lancer-vtt/domain";
import { DANGEROUS_TERRAIN_RESOURCE_KEY, parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, spawnMine, spawnNpc, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const TRAMPLE_ID = "npcf_trample_cataphract";
const CHARGE_ID = "npcf_charge_cataphract";

function shippedEntry(id: string): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay", `${id}.json`);
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")) as unknown);
  if (!gated.success) throw new Error(`shipped sidecar entry "${id}" failed the schema gate: ${gated.error.message}`);
  return gated.data;
}

const OVERLAY = { ...SEED_OVERLAY, [TRAMPLE_ID]: shippedEntry(TRAMPLE_ID), [CHARGE_ID]: shippedEntry(CHARGE_ID) };

function cataphract(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cls) throw new Error("npcc_cataphract not in the v3 fixture");
  const r = spawnNpc({ combatantId: "cat", npcClass: cls, tier: 1, compendium: new Compendium([pack]), optionalFeatureIds: [CHARGE_ID] });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: squareCell(0, 0) };
}

function playerMech(id: string, pos: Cell): Combatant {
  return {
    id, kind: "mech", name: id, pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [] },
    current: { hp: 20, heat: 0 }, statuses: [],
  };
}

function room(args: { dice: number[]; cs: Combatant[]; lava?: Cell }) {
  const r = new EncounterRoom({ encounterId: "self-move-hazards", initial: { ...emptyEncounter("self-move-hazards", "self-move-hazards", "2d-square"), mapRadius: 20 }, dice: scriptedDiceSource(args.dice), overlay: OVERLAY });
  const gm = new FakeSocket();
  const gmId = r.join(gm, "gm");
  const command = (c: Record<string, unknown>) => r.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...c } as never });
  for (const c of args.cs) command({ type: "add_combatant", combatant: c });
  if (args.lava !== undefined) command({ type: "set_terrain", cell: args.lava, terrain: { tile: "custom", properties: { dangerous: true, hazard: "kinetic" } } });
  command({ type: "set_activation", activation: freshActivation("npc") });
  command({ type: "activate_unit", combatantId: "cat" });
  return { room: r, gm, gmId };
}

/** Charge, answering its direction prompt with `toward` (Charge stops on the chosen cell). */
function charge(r: ReturnType<typeof room>, toward: Cell): void {
  r.room.handle(r.gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "cat", action: `${CHARGE_ID}:0` } });
  const prompt = r.gm.last("encounter_prompt")!;
  expect(prompt.prompt.answerKind).toBe("direction");
  const echoed = prompt.prompt.intent;
  if (echoed.type !== "request_activate") throw new Error(`expected request_activate, got ${echoed.type}`);
  r.room.handle(r.gmId, { type: "encounter_intent", intent: { ...echoed, toward } });
}

const logKinds = (r: ReturnType<typeof room>, from: number) => r.room.retainedLog().slice(from).map((e) => e.kind);

describe("an activation's self-move runs the move hazards (refereeIntent, Resolved.movePath)", () => {
  test("Charge into lava: the Cataphract makes the ENGINEERING check, fails it, and takes the hazard damage", () => {
    const LAVA = squareCell(3, 0);
    // Draws: the ENGINEERING d20 (1 fails), then the hazard's damage roll.
    const r = room({ dice: [1, 6, 6, 99, 99], cs: [cataphract()], lava: LAVA });
    const hpBefore = r.room.state.combatants.cat!.current.hp;
    const logBefore = r.room.retainedLog().length;

    charge(r, LAVA);

    const cat = r.room.state.combatants.cat!;
    expect(cat.pos).toEqual(LAVA);
    expect(logKinds(r, logBefore).filter((k) => k === "dangerous_terrain")).toHaveLength(1);
    expect(cat.current.resources?.[DANGEROUS_TERRAIN_RESOURCE_KEY]).toBe(r.room.state.activation.round);
    expect(cat.current.hp).toBeLessThan(hpBefore);
  });

  test("Charge up to a mine: the mine detonates on the Cataphract", () => {
    const mine = { ...unwrap(spawnMine({ combatantId: "mine1", name: "Bouncer", burstRadius: 1, damage: { count: 1, sides: 6 }, damageType: "kinetic", saveAxis: "systems", saveDc: 10 })), pos: squareCell(5, 0) };
    // Draws: the burst's 1d6 (6), the Cataphract's SYSTEMS save (1 fails).
    const r = room({ dice: [6, 1, 99, 99], cs: [cataphract(), mine] });
    const hpBefore = r.room.state.combatants.cat!.current.hp;
    const logBefore = r.room.retainedLog().length;

    charge(r, squareCell(4, 0));

    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(4, 0));
    expect(r.room.state.combatants.mine1).toBeUndefined();
    expect(logKinds(r, logBefore).filter((k) => k === "mine_detonation")).toHaveLength(1);
    expect(r.room.state.combatants.cat!.current.hp).toBeLessThan(hpBefore);
  });

  test("Charge through a mech into lava: Trample still hits once and the terrain check runs once", () => {
    const LAVA = squareCell(4, 0);
    // Draws: the ENGINEERING d20 (20 passes). Trample's hit is flat.
    const r = room({ dice: [20, 99, 99], cs: [cataphract(), playerMech("pc1", squareCell(2, 0))], lava: LAVA });
    const logBefore = r.room.retainedLog().length;

    charge(r, LAVA);

    expect(r.room.state.combatants.cat!.pos).toEqual(LAVA);
    expect(r.room.state.combatants.pc1!.current.hp).toBe(18);
    const kinds = logKinds(r, logBefore);
    expect(kinds.filter((k) => k === "trample_sweep_mark")).toHaveLength(1);
    expect(kinds.filter((k) => k === "trample_trigger")).toHaveLength(1);
    expect(kinds.filter((k) => k === "dangerous_terrain")).toHaveLength(1);
    expect(r.room.state.combatants.cat!.current.resources?.[TRAMPLE_SWEEP_RESOURCE]).toBe(1);
  });

  test("control: a Charge that ends on ordinary ground away from any mine draws nothing and logs no hazard", () => {
    const r = room({ dice: [99], cs: [cataphract()], lava: squareCell(9, 9) });
    const logBefore = r.room.retainedLog().length;

    charge(r, squareCell(4, 0));

    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(4, 0));
    const kinds = logKinds(r, logBefore);
    expect(kinds).not.toContain("dangerous_terrain");
    expect(kinds).not.toContain("mine_detonation");
  });
});
