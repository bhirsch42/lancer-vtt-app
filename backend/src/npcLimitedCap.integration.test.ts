/**
 * An NPC feature's `Limited {N}` (`npc-limited-uncapped`; the core book's tag glossary: "LIMITED X: … [rules text omitted]
 * ") — proven through a REAL room and a REAL Ace spawned off
 * the purchased v3 fixture with its optional Bombing Bay (`tg_limited` 3).
 *
 * The ledger's only source is the test's own activations: the room's `spend_action_use` writes
 * each charge, and the 4th activation is refused by the room's pre-dice gate reading that count.
 * A seeded counter could not witness the write (`agents/memories/test-evidence-discipline.md`).
 *
 * The overlay entry is test-local and inert (`effect: []`): no production clause exists for Drop
 * Bomb, and the gate under test is the cap around `resolveActivate`, not the bomb.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, findAffordance, freshActivation, type Combatant } from "@lancer-vtt/domain";
import { featureState, loadOverlay, scriptedDiceSource, SEED_OVERLAY, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  rejections() {
    return this.received.filter((m) => m.type === "encounter_command_rejected") as Extract<EncounterServerMessage, { type: "encounter_command_rejected" }>[];
  }
}

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const BOMBING_BAY = "npcf_bombing_bay_ace";
const DROP_BOMB = `${BOMBING_BAY}:0`;
const OVERLAY = { ...SEED_OVERLAY, ...loadOverlay([{ id: BOMBING_BAY, effects: [{ kind: "action", activation: "free", effect: [] }] }]) };

function spawnAce(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ace");
  if (!npcClass) throw new Error("npcc_ace not in the v3 fixture");
  const r = spawnNpc({ combatantId: "ace", npcClass, tier: 1, compendium: new Compendium([pack]), optionalFeatureIds: [BOMBING_BAY] });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function room() {
  const r = new EncounterRoom({ encounterId: "limited", initial: emptyEncounter("limited", "limited"), dice: scriptedDiceSource([]), overlay: OVERLAY });
  const gm = new FakeSocket();
  const gmId = r.join(gm, "gm");
  r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: spawnAce() } });
  // One Drop Bomb per Ace turn, each turn a fresh NPC-side activation: the cap spend folds only on
  // the actor's own turn, and a free granted action is also once per turn, so a second activation in
  // one turn would be refused by that wall instead of the Limited one.
  const activate = () => {
    r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
    r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "ace" } });
    r.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "ace", action: DROP_BOMB } });
  };
  const read = () => featureState({ combatant: r.state.combatants["ace"]!, state: r.state, key: DROP_BOMB });
  return { room: r, gm, activate, read };
}

describe("NPC Limited cap — a real Ace's Bombing Bay (Limited 3), through a real room", () => {
  test("the freeze stamps Limited 3 on Drop Bomb, pooled on the feature", () => {
    expect(findAffordance(spawnAce().base.affordances, DROP_BOMB)?.limited).toEqual({ max: 3, pool: BOMBING_BAY });
  });

  test("three activations succeed and the 4th is refused", () => {
    const { gm, activate } = room();
    activate();
    activate();
    activate();
    expect(gm.rejections()).toEqual([]);
    activate();
    const rejected = gm.rejections();
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.category).toBe("illegal");
    expect(rejected[0]!.reason).toContain("already spent this action for the encounter");
  });

  test("the command menu reads 3 of 3, then 2 of 3 left after one activation", () => {
    const { activate, read } = room();
    expect(read().uses).toEqual({ left: 3, max: 3, per: "scene" });
    activate();
    expect(read().uses).toEqual({ left: 2, max: 3, per: "scene" });
  });
});
