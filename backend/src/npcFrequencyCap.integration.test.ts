/**
 * An NPC action's RAW `1/round` (`npc-frequency-caps` Phase 1) — proven through a REAL room and a REAL
 * Elite Ace spawned off the purchased v3 fixture with its optional Strafe (Quick, 1/round, Core p.295).
 *
 * The witness needs a multi-activation NPC: a one-activation Ace's second Strafe in a round is
 * already refused by the once-per-turn walls, so the round cap would go unobserved. `npct_elite`
 * gives the Ace a second turn in the same round, which only the frozen round cap refuses.
 *
 * The ledger's only source is the test's own activations (`agents/memories/test-evidence-discipline.md`),
 * and Strafe runs its shipped sidecar entry, not an inert stand-in.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, findAffordance, freshActivation, squareCell, type Combatant, type EncounterCommand } from "@lancer-vtt/domain";
import { featureState, loadOverlay, scriptedDiceSource, SEED_OVERLAY, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import strafe from "../../packs/core-rulebook/entries/npcs/strafe-ace";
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
const STRAFE_FEATURE = "npcf_strafe_ace";
const STRAFE = `${STRAFE_FEATURE}:0`;
const OVERLAY = { ...SEED_OVERLAY, [STRAFE_FEATURE]: strafe };

function spawnEliteAce(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ace");
  if (!npcClass) throw new Error("npcc_ace not in the v3 fixture");
  const r = spawnNpc({ combatantId: "ace", npcClass, tier: 1, compendium: new Compendium([pack]), templateIds: ["npct_elite"], optionalFeatureIds: [STRAFE_FEATURE] });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function room() {
  const r = new EncounterRoom({ encounterId: "freq", initial: emptyEncounter("freq", "freq"), dice: scriptedDiceSource([]), overlay: OVERLAY });
  const gm = new FakeSocket();
  const gmId = r.join(gm, "gm");
  const cmd = (command: EncounterCommand) => r.handle(gmId, { type: "encounter_command", seq: 1, command });
  const { pos: _pos, ...unplaced } = spawnEliteAce();
  cmd({ type: "add_combatant", actorId: gmId, combatant: unplaced });
  cmd({ type: "place_token", actorId: gmId, combatantId: "ace", to: squareCell(0, 0) });
  cmd({ type: "set_activation", actorId: gmId, activation: freshActivation("npc") });
  // Each turn hands the npc side a fresh activation without resetting the round's ledger, as the
  // Elite's second turn does in play.
  const takeTurn = () => {
    cmd({ type: "set_activation", actorId: gmId, activation: { ...r.state.activation, activeSide: "npc", turn: { phase: "idle" } } });
    cmd({ type: "activate_unit", actorId: gmId, combatantId: "ace" });
  };
  const endTurn = () => cmd({ type: "end_turn", actorId: gmId, combatantId: "ace" });
  const endRound = () => cmd({ type: "end_round", actorId: gmId });
  // Fly a short hop with nobody nearby: no target to pick, so the activation resolves in one go.
  const strafeOnce = () => r.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "ace", action: STRAFE, toward: squareCell(0, 20) } });
  const read = () => featureState({ combatant: r.state.combatants["ace"]!, state: r.state, key: STRAFE });
  return { room: r, gm, takeTurn, endTurn, endRound, strafeOnce, read };
}

describe("NPC 1/round cap — a real Elite Ace's Strafe, through a real room", () => {
  test("premise: the Elite Ace takes two turns a round and carries Strafe", () => {
    const ace = spawnEliteAce();
    expect(ace.base.extraActivations).toBe(1);
    expect(findAffordance(ace.base.affordances, STRAFE)).toBeDefined();
  });

  test("the freeze stamps 1/round on Strafe, unpooled", () => {
    expect(findAffordance(spawnEliteAce().base.affordances, STRAFE)?.cap).toEqual({ grain: "round", max: 1 });
  });

  test("Strafe on the first turn is accepted, refused on the second turn of the same round, and accepted again next round", () => {
    const { room: r, gm, takeTurn, endTurn, endRound, strafeOnce, read } = room();
    takeTurn();
    strafeOnce();
    expect(gm.rejections()).toEqual([]);
    expect(read().usedThisRound).toBe(true);
    endTurn();

    takeTurn();
    const before = r.state.combatants["ace"]!;
    strafeOnce();
    const rejected = gm.rejections();
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.category).toBe("illegal");
    expect(rejected[0]!.reason).toContain("already used this action this round");
    expect(r.state.combatants["ace"]!.pos).toEqual(before.pos);
    endTurn();

    endRound();
    takeTurn();
    strafeOnce();
    expect(gm.rejections()).toHaveLength(1);
  });
});

// Bombing Bay is `tg_limited 3` and its Drop Bomb is `1/round`: the record carries both facts
// (`decisions/0202`). The overlay entry is test-local and inert, as in `npcLimitedCap.integration.test.ts`:
// no production clause exists for Drop Bomb, and the gates under test sit around `resolveActivate`.
const BOMBING_BAY = "npcf_bombing_bay_ace";
const DROP_BOMB = `${BOMBING_BAY}:0`;
const BOMB_OVERLAY = { ...SEED_OVERLAY, ...loadOverlay([{ id: BOMBING_BAY, effects: [{ kind: "action", activation: "free", effect: [] }] }]) };

function spawnEliteBomber(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ace");
  if (!npcClass) throw new Error("npcc_ace not in the v3 fixture");
  const r = spawnNpc({ combatantId: "ace", npcClass, tier: 1, compendium: new Compendium([pack]), templateIds: ["npct_elite"], optionalFeatureIds: [BOMBING_BAY] });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function bomberRoom() {
  const r = new EncounterRoom({ encounterId: "bomb", initial: emptyEncounter("bomb", "bomb"), dice: scriptedDiceSource([]), overlay: BOMB_OVERLAY });
  const gm = new FakeSocket();
  const gmId = r.join(gm, "gm");
  const cmd = (command: EncounterCommand) => r.handle(gmId, { type: "encounter_command", seq: 1, command });
  cmd({ type: "add_combatant", actorId: gmId, combatant: spawnEliteBomber() });
  cmd({ type: "set_activation", actorId: gmId, activation: freshActivation("npc") });
  const takeTurn = () => {
    cmd({ type: "set_activation", actorId: gmId, activation: { ...r.state.activation, activeSide: "npc", turn: { phase: "idle" } } });
    cmd({ type: "activate_unit", actorId: gmId, combatantId: "ace" });
  };
  const endTurn = () => cmd({ type: "end_turn", actorId: gmId, combatantId: "ace" });
  const endRound = () => cmd({ type: "end_round", actorId: gmId });
  const bomb = () => r.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "ace", action: DROP_BOMB } });
  const read = () => featureState({ combatant: r.state.combatants["ace"]!, state: r.state, key: DROP_BOMB });
  return { room: r, gm, takeTurn, endTurn, endRound, bomb, read };
}

describe("NPC 1/round plus Limited 3 — a real Elite Ace's Drop Bomb honours both", () => {
  test("the freeze stamps the rate and the pool as two fields", () => {
    const bomb = findAffordance(spawnEliteBomber().base.affordances, DROP_BOMB);
    expect(bomb?.cap).toEqual({ grain: "round", max: 1 });
    expect(bomb?.limited).toEqual({ max: 3, pool: BOMBING_BAY });
  });

  test("one bomb a round, refused on the rate on the second turn, and refused on the pool in round 4", () => {
    const { gm, takeTurn, endTurn, endRound, bomb, read } = bomberRoom();
    takeTurn();
    bomb();
    expect(gm.rejections()).toEqual([]);
    expect(read().usedThisRound).toBe(true);
    expect(read().uses).toMatchObject({ left: 2, max: 3 });
    endTurn();

    takeTurn();
    bomb();
    expect(gm.rejections()).toHaveLength(1);
    expect(gm.rejections()[0]!.reason).toContain("already used this action this round");
    expect(read().uses).toMatchObject({ left: 2, max: 3 });
    endTurn();

    // Rounds 2 and 3: one bomb on the first turn; the Elite's second turn passes, so the round can end.
    for (const left of [1, 0]) {
      endRound();
      takeTurn();
      bomb();
      expect(gm.rejections()).toHaveLength(1);
      expect(read().uses).toMatchObject({ left, max: 3 });
      endTurn();
      takeTurn();
      endTurn();
    }

    endRound();
    takeTurn();
    bomb();
    const rejected = gm.rejections();
    expect(rejected).toHaveLength(2);
    expect(rejected[1]!.category).toBe("illegal");
    expect(rejected[1]!.reason).toContain("already spent this action for the encounter");
    expect(read().usedThisRound).toBeUndefined();
  });
});
